<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Carbon\Carbon;

class DoctorApiController extends Controller
{
    /**
     * Lọc chỉ giữ các cột thực tế tồn tại trong bảng MySQL
     */
    private function filterValidColumns(string $table, array $data): array
    {
        try {
            $columns = Schema::getColumnListing($table);
            if (empty($columns)) return $data;
            $colMap = array_flip(array_map('strtolower', $columns));
            $filtered = [];
            foreach ($data as $key => $val) {
                if (isset($colMap[strtolower($key)])) {
                    $filtered[$key] = $val;
                }
            }
            return $filtered;
        } catch (\Throwable $e) {
            return $data;
        }
    }

    /**
     * Tự động sinh mã khóa chính Chữ + Số tiếp theo (CDCLS006, DT006, CTDT007, HD006...)
     */
    private function generateNextCode(string $table, string $pkCol, string $prefix, int $padLength = 3): string
    {
        $rows = DB::table($table)->pluck($pkCol);
        $maxNum = 0;
        foreach ($rows as $code) {
            if (preg_match('/(\d+)$/', (string) $code, $matches)) {
                $num = (int) $matches[1];
                if ($num > $maxNum) {
                    $maxNum = $num;
                }
            }
        }
        return $prefix . str_pad((string) ($maxNum + 1), $padLength, '0', STR_PAD_LEFT);
    }

    /**
     * Tìm mã nhân viên Bác sĩ (VD: NV26112003) từ ma_nhan_vien hoặc ma_nguoi_dung
     */
    private function resolveMaNhanVien($idOrUserId, $default = 'NV26112003')
    {
        if (!$idOrUserId) {
            return DB::table('NHAN_VIEN')->where('chuc_vu', 'BacSi')->value('ma_nhan_vien') ?: $default;
        }
        $val = trim((string) $idOrUserId);
        $byNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', $val)->value('ma_nhan_vien');
        if ($byNv) return $byNv;

        $byNd = DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $val)->value('ma_nhan_vien');
        if ($byNd) return $byNd;

        return DB::table('NHAN_VIEN')->where('chuc_vu', 'BacSi')->value('ma_nhan_vien') ?: $default;
    }

    /**
     * Nhận diện hồ sơ được đánh dấu ƯU TIÊN KHÁM TRƯỚC (hẹn lại từ phòng Đo sinh hiệu)
     */
    private function isPriorityText(?string $text): bool
    {
        $s = mb_strtolower(trim((string) $text), 'UTF-8');
        return str_contains($s, '[ưu tiên') || str_contains($s, 'ưu tiên khám trước');
    }

    /**
     * Chuẩn hóa mã ca trực (Sang / Chieu / Dem)
     */
    private function normalizeShiftCode(?string $caTruc): string
    {
        $ca = trim((string) $caTruc);
        if ($ca === 'Toi') return 'Chieu';
        return in_array($ca, ['Sang', 'Chieu', 'Dem'], true) ? $ca : 'Sang';
    }

    /**
     * Xác định ngày và ca trực hiện tại theo giờ thực tế Việt Nam
     */
    private function getCurrentActiveShiftInfo(): array
    {
        $now = Carbon::now('Asia/Ho_Chi_Minh');
        $hm  = $now->format('H:i');

        if ($hm >= '07:00' && $hm < '11:30') {
            return ['ngay_lam_viec' => $now->format('Y-m-d'), 'ca_truc' => 'Sang', 'ten_ca_truc' => 'Ca Sáng (07:00 - 11:30)'];
        }
        if ($hm >= '11:30' && $hm < '16:30') {
            return ['ngay_lam_viec' => $now->format('Y-m-d'), 'ca_truc' => 'Chieu', 'ten_ca_truc' => 'Ca Chiều (13:00 - 16:30)'];
        }
        $shiftDate = ($hm < '07:00') ? $now->copy()->subDay()->format('Y-m-d') : $now->format('Y-m-d');
        return ['ngay_lam_viec' => $shiftDate, 'ca_truc' => 'Dem', 'ten_ca_truc' => 'Ca Đêm (16:30 - 07:00)'];
    }

    /**
     * Khoảng thời gian (bắt đầu - kết thúc) tương ứng với 1 ca trực
     */
    private function getShiftDateTimeWindow(string $ngayLamViec, string $caTruc): array
    {
        $dateYmd = substr($ngayLamViec, 0, 10);
        $code = $this->normalizeShiftCode($caTruc);

        if ($code === 'Sang') {
            return ["{$dateYmd} 07:00:00", "{$dateYmd} 11:29:59"];
        }
        if ($code === 'Chieu') {
            return ["{$dateYmd} 11:30:00", "{$dateYmd} 16:29:59"];
        }
        $nextDay = Carbon::parse($dateYmd)->addDay()->format('Y-m-d');
        return ["{$dateYmd} 16:30:00", "{$nextDay} 06:59:59"];
    }

    /**
     * Đếm tổng lượt bệnh nhân đã chiếm chỗ trong 1 ca trực (lịch hẹn chưa hủy + khách trực tiếp)
     */
    private function calculateShiftUsage(string $maLichLam, string $maNhanVien, string $ngayLamViec, string $caTruc): array
    {
        $soLichHen = DB::table('LICH_HEN_KHAM')
            ->where('ma_lich_lam', $maLichLam)
            ->where('trang_thai_hen', '!=', 'DaHuy')
            ->count();

        [$startDt, $endDt] = $this->getShiftDateTimeWindow($ngayLamViec, $caTruc);

        $soKhachTrucTiep = DB::table('HO_SO_KHAM_BENH')
            ->where('ma_nhan_vien', $maNhanVien)
            ->whereNull('ma_lich_hen')
            ->whereBetween('thoi_gian_tiep_nhan', [$startDt, $endDt])
            ->count();

        return [
            'so_lich_hen'        => $soLichHen,
            'so_khach_truc_tiep' => $soKhachTrucTiep,
            'so_da_nhan'         => $soLichHen + $soKhachTrucTiep,
        ];
    }

    /**
     * 1. LẤY DỮ LIỆU PHÒNG KHÁM BÁC SĨ TỪ MYSQL (PHÂN QUYỀN CLS, THUỐC, ĐỊNH MỨC CA & ƯU TIÊN KHÁM TRƯỚC)
     */
    public function getDashboardData(Request $request)
    {
        try {
            $maPhong = $request->query('ma_phong');
            $maBacSiParam = trim((string) $request->query('ma_bac_si', ''));

            $maBacSiNv = null;
            $doctorMaKhoa = null;
            $doctorTenKhoa = null;

            if ($maBacSiParam !== '') {
                $maBacSiNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', $maBacSiParam)->value('ma_nhan_vien')
                    ?: DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $maBacSiParam)->value('ma_nhan_vien');

                if ($maBacSiNv) {
                    $docRow = DB::table('NHAN_VIEN as nv')
                        ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                        ->where('nv.ma_nhan_vien', $maBacSiNv)
                        ->select('nv.ma_khoa', 'k.ten_khoa')
                        ->first();
                    if ($docRow) {
                        $doctorMaKhoa = $docRow->ma_khoa;
                        $doctorTenKhoa = $docRow->ten_khoa;
                    }
                }
            }

            $examRooms = DB::table('PHONG as p')
                ->leftJoin('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->where('p.loai_phong', 'PhongKhamBS')
                ->orderBy('p.so_phong', 'asc')
                ->select('p.*', 'k.ten_khoa', 'k.gia_kham')
                ->get();

            $query = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->leftJoin('NHAN_VIEN as nv_bs', 'hs.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_bs', 'nv_bs.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv_bs.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('PHONG as p', function ($join) {
                    $join->on('k.ma_khoa', '=', 'p.ma_khoa')->where('p.loai_phong', '=', 'PhongKhamBS');
                })
                ->leftJoin('CHI_SO_SINH_HIEU as sh', 'hs.ma_ho_so_kham', '=', 'sh.ma_ho_so_kham');

            if ($maBacSiNv) {
                $query->where('hs.ma_nhan_vien', $maBacSiNv);
            }

            if ($maPhong && $maPhong !== 'ALL') {
                $query->where('p.ma_phong', trim((string) $maPhong));
            }

            $queueRecords = $query
                ->orderByRaw("FIELD(hs.trang_thai_hang_doi, 'ChoBSDocCLS', 'ChoKhamBS', 'ChoBSKham', 'ChoLamCLS', 'ChoThuTienCLS', 'ChoSinhHieu', 'HoanTat')")
                ->orderByRaw("CASE WHEN hs.trieu_chung_lam_sang LIKE '%[ƯU TIÊN%' THEN 0 ELSE 1 END ASC")
                ->orderBy('hs.so_thu_tu_kham', 'asc')
                ->orderByDesc('hs.ma_ho_so_kham')
                ->select(
                    'hs.*',
                    'p.ma_phong',
                    'p.so_phong',
                    'p.ten_phong',
                    'k.ma_khoa',
                    'k.ten_khoa',
                    'k.gia_kham',
                    'nv_bs.ma_nguoi_dung as ma_nguoi_dung_bs',
                    'nd_bs.ho_ten as ten_bac_si',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten as ten_benh_nhan',
                    'nd_bn.so_dien_thoai',
                    'bn.ngay_sinh',
                    'bn.gioi_tinh',
                    'bn.dia_chi',
                    'bn.so_the_bhyt',
                    'bn.han_the_bhyt',
                    'bn.noi_dang_ky_bhyt',
                    'bn.tien_su_di_ung_benh_nen',
                    'bn.stk_ngan_hang',
                    'sh.mach',
                    'sh.nhiet_do',
                    'sh.huyet_ap',
                    'sh.nhip_tho',
                    'sh.can_nang',
                    'sh.chieu_cao',
                    'sh.thoi_gian_do'
                )
                ->get();

            foreach ($queueRecords as $rec) {
                $rec->uu_tien = $this->isPriorityText($rec->trieu_chung_lam_sang);

                $rec->cls_orders = DB::table('CHI_DINH_CAN_LAM_SANG as cd')
                    ->leftJoin('DANH_MUC_CAN_LAM_SANG as dm', 'cd.ma_dich_vu_cls', '=', 'dm.ma_dich_vu_cls')
                    ->leftJoin('PHONG as pcls', 'dm.ma_phong', '=', 'pcls.ma_phong')
                    ->where('cd.ma_ho_so_kham', $rec->ma_ho_so_kham)
                    ->select('cd.*', 'dm.ten_dich_vu_cls', 'dm.don_gia_cls', 'pcls.so_phong as phong_cls')
                    ->get();

                $pendingClsCount = 0;
                $unpaidClsCount = 0;

                foreach ($rec->cls_orders as $cls) {
                    $cls->images = DB::table('ANH_KET_QUA_CLS')
                        ->where('ma_chi_dinh_cls', $cls->ma_chi_dinh_cls)
                        ->get();

                    if ($cls->trang_thai_nop_tien !== 'DaNop') {
                        $unpaidClsCount++;
                    }
                    if ($cls->trang_thai_thuc_hien !== 'DaCoKetQua' || trim((string) ($cls->ket_qua_cls ?? '')) === '') {
                        $pendingClsCount++;
                    }
                }

                $rec->pending_cls_count = $pendingClsCount;
                $rec->unpaid_cls_count = $unpaidClsCount;

                if ($pendingClsCount > 0 && $rec->trang_thai_hang_doi !== 'HoanTat') {
                    $correctStatus = ($unpaidClsCount > 0) ? 'ChoThuTienCLS' : 'ChoLamCLS';
                    if ($rec->trang_thai_hang_doi !== $correctStatus) {
                        $rec->trang_thai_hang_doi = $correctStatus;
                        DB::table('HO_SO_KHAM_BENH')
                            ->where('ma_ho_so_kham', $rec->ma_ho_so_kham)
                            ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                                'trang_thai_hang_doi' => $correctStatus
                            ]));
                    }
                }

                $donThuoc = DB::table('DON_THUOC')->where('ma_ho_so_kham', $rec->ma_ho_so_kham)->first();
                if ($donThuoc) {
                    $rec->prescription = $donThuoc;
                    $rec->prescription_items = DB::table('CHI_TIET_DON_THUOC as ct')
                        ->leftJoin('DANH_MUC_THUOC as t', 'ct.ma_thuoc', '=', 't.ma_thuoc')
                        ->where('ct.ma_don_thuoc', $donThuoc->ma_don_thuoc)
                        ->select('ct.*', 't.ten_thuoc', 't.hoat_chat', 't.don_vi_tinh', 't.so_luong_ton_kho')
                        ->get();
                } else {
                    $rec->prescription = null;
                    $rec->prescription_items = [];
                }
            }

            $clsCatalog = DB::table('DANH_MUC_CAN_LAM_SANG as dm')
                ->leftJoin('PHONG as p', 'dm.ma_phong', '=', 'p.ma_phong')
                ->orderBy('dm.ma_dich_vu_cls', 'asc')
                ->select('dm.*', 'p.so_phong', 'p.ten_phong')
                ->get();

            $hasKhoaClsMapping = false;
            $khoaClsMap = [];
            if (Schema::hasTable('KHOA_DICH_VU_CLS')) {
                $mappingRows = DB::table('KHOA_DICH_VU_CLS')->get();
                foreach ($mappingRows as $mr) {
                    $khoaClsMap[$mr->ma_dich_vu_cls][] = $mr->ma_khoa;
                }
                $hasKhoaClsMapping = $mappingRows->isNotEmpty();
            }

            foreach ($clsCatalog as $dv) {
                $dv->ma_khoa_ap_dung = $khoaClsMap[$dv->ma_dich_vu_cls] ?? [];
            }

            $medicineCatalog = DB::table('DANH_MUC_THUOC')->orderBy('ten_thuoc', 'asc')->get();

            $hasKhoaThuocMapping = false;
            $khoaThuocMap = [];
            if (Schema::hasTable('KHOA_THUOC')) {
                $ktRows = DB::table('KHOA_THUOC')->get();
                foreach ($ktRows as $kr) {
                    $khoaThuocMap[$kr->ma_thuoc][] = $kr->ma_khoa;
                }
                $hasKhoaThuocMapping = $ktRows->isNotEmpty();
            }

            foreach ($medicineCatalog as $med) {
                $med->ma_khoa_ap_dung = $khoaThuocMap[$med->ma_thuoc] ?? [];
            }

            // Danh sách ca trực của Bác sĩ (kèm định mức tối đa & số bệnh nhân đã nhận)
            $activeShiftInfo = $this->getCurrentActiveShiftInfo();
            $myShifts = [];
            if ($maBacSiNv) {
                $minDate = $activeShiftInfo['ngay_lam_viec'];
                $rawShifts = DB::table('LICH_LAM_VIEC as llv')
                    ->leftJoin('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
                    ->leftJoin('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                    ->where('llv.ma_nhan_vien', $maBacSiNv)
                    ->whereDate('llv.ngay_lam_viec', '>=', $minDate)
                    ->orderBy('llv.ngay_lam_viec', 'asc')
                    ->orderByRaw("FIELD(llv.ca_truc, 'Sang', 'Chieu', 'Toi', 'Dem')")
                    ->select('llv.*', 'p.so_phong', 'p.ten_phong', 'k.ten_khoa')
                    ->limit(30)
                    ->get();

                foreach ($rawShifts as $sh) {
                    $caNorm = $this->normalizeShiftCode($sh->ca_truc);
                    $dateYmd = substr((string) $sh->ngay_lam_viec, 0, 10);
                    $maxSlots = max(1, (int) ($sh->so_luong_bn_toi_da ?: 30));
                    $usage = $this->calculateShiftUsage($sh->ma_lich_lam, $maBacSiNv, $dateYmd, $caNorm);

                    $sh->ca_truc = $caNorm;
                    $sh->ngay_lam_viec = $dateYmd;
                    $sh->so_luong_bn_toi_da = $maxSlots;
                    $sh->so_lich_hen = $usage['so_lich_hen'];
                    $sh->so_khach_truc_tiep = $usage['so_khach_truc_tiep'];
                    $sh->so_da_nhan = $usage['so_da_nhan'];
                    $sh->so_con_lai = max(0, $maxSlots - $usage['so_da_nhan']);
                    $sh->da_kin_lich = ($usage['so_da_nhan'] >= $maxSlots);
                    $sh->is_active_now = ($dateYmd === $activeShiftInfo['ngay_lam_viec'] && $caNorm === $activeShiftInfo['ca_truc']);

                    $myShifts[] = $sh;
                }
            }

            return response()->json([
                'status'                 => 'success',
                'ma_bac_si_loc'          => $maBacSiNv,
                'doctor_ma_khoa'         => $doctorMaKhoa,
                'doctor_ten_khoa'        => $doctorTenKhoa,
                'ca_truc_hien_tai'       => $activeShiftInfo,
                'my_shifts'              => $myShifts,
                'has_khoa_cls_mapping'   => $hasKhoaClsMapping,
                'has_khoa_thuoc_mapping' => $hasKhoaThuocMapping,
                'exam_rooms'             => $examRooms,
                'queue_records'          => $queueRecords,
                'cls_catalog'            => $clsCatalog,
                'medicine_catalog'       => $medicineCatalog
            ], 200);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * 1b. BÁC SĨ CẬP NHẬT GIỚI HẠN SỐ LƯỢNG BỆNH NHÂN TỐI ĐA TRONG 1 CA TRỰC
     */
    public function updateShiftCapacity(Request $request)
    {
        $maLichLam = trim((string) $request->input('ma_lich_lam', ''));
        $maxSlots  = (int) $request->input('so_luong_bn_toi_da', 0);
        $maBacSiNv = $this->resolveMaNhanVien($request->input('ma_bac_si'), '');

        if ($maLichLam === '') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Vui lòng chọn ca trực cần thiết lập giới hạn bệnh nhân!'
            ], 400);
        }

        if ($maxSlots < 1 || $maxSlots > 200) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Số lượng bệnh nhân tối đa trong 1 ca phải nằm trong khoảng từ 1 đến 200 người!'
            ], 400);
        }

        $shift = DB::table('LICH_LAM_VIEC')->where('ma_lich_lam', $maLichLam)->first();
        if (!$shift) {
            return response()->json([
                'status'  => 'error',
                'message' => "Không tìm thấy lịch làm việc #{$maLichLam} trong hệ thống!"
            ], 404);
        }

        if ($maBacSiNv !== '' && (string) $shift->ma_nhan_vien !== (string) $maBacSiNv) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Bạn chỉ được phép chỉnh sửa giới hạn bệnh nhân cho ca trực của chính mình!'
            ], 403);
        }

        $caNorm = $this->normalizeShiftCode($shift->ca_truc);
        $dateYmd = substr((string) $shift->ngay_lam_viec, 0, 10);
        $usage = $this->calculateShiftUsage($shift->ma_lich_lam, $shift->ma_nhan_vien, $dateYmd, $caNorm);

        if ($maxSlots < $usage['so_da_nhan']) {
            return response()->json([
                'status'  => 'error',
                'message' => "Không thể đặt tối đa {$maxSlots} bệnh nhân vì ca này hiện đã có {$usage['so_da_nhan']} bệnh nhân đăng ký/tiếp nhận (Gồm {$usage['so_lich_hen']} lịch hẹn + {$usage['so_khach_truc_tiep']} khách trực tiếp)!"
            ], 400);
        }

        DB::table('LICH_LAM_VIEC')
            ->where('ma_lich_lam', $maLichLam)
            ->update($this->filterValidColumns('LICH_LAM_VIEC', [
                'so_luong_bn_toi_da' => $maxSlots
            ]));

        $daKinLich = ($usage['so_da_nhan'] >= $maxSlots);

        return response()->json([
            'status'             => 'success',
            'ma_lich_lam'        => $maLichLam,
            'so_luong_bn_toi_da' => $maxSlots,
            'so_da_nhan'         => $usage['so_da_nhan'],
            'so_con_lai'         => max(0, $maxSlots - $usage['so_da_nhan']),
            'da_kin_lich'        => $daKinLich,
            'message'            => $daKinLich
                ? "Đã cập nhật giới hạn ca #{$maLichLam} thành tối đa {$maxSlots} bệnh nhân. Hiện ca này đã đạt mức kín lịch ({$usage['so_da_nhan']}/{$maxSlots})!"
                : "Đã cập nhật giới hạn ca #{$maLichLam} thành tối đa {$maxSlots} bệnh nhân (Hiện đã nhận {$usage['so_da_nhan']}/{$maxSlots})!"
        ]);
    }

    /**
     * 2. BÁC SĨ CHỈ ĐỊNH DỊCH VỤ CẬN LÂM SÀNG (CHẶN CHỈ ĐỊNH KHI HỒ SƠ ĐÃ HOÀN TẤT)
     */
    public function orderClsServices(Request $request)
    {
        $maHoSo = trim((string) $request->ma_ho_so_kham);
        $clsIds = $request->cls_service_ids;
        $maBacSiNv = $this->resolveMaNhanVien($request->ma_bac_si, 'NV26112003');

        if ($maHoSo === '' || !is_array($clsIds) || empty($clsIds)) {
            return response()->json(['status' => 'error', 'message' => 'Vui lòng chọn ít nhất 1 dịch vụ CLS!'], 400);
        }

        $hoSoCheck = DB::table('HO_SO_KHAM_BENH')->where('ma_ho_so_kham', $maHoSo)->first();
        if (!$hoSoCheck) {
            return response()->json(['status' => 'error', 'message' => 'Không tìm thấy hồ sơ khám bệnh!'], 404);
        }
        if ($hoSoCheck->trang_thai_hang_doi === 'HoanTat') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Hồ sơ này đã hoàn tất khám, chỉ được phép xem và không thể chỉ định thêm Cận lâm sàng!'
            ], 400);
        }

        $cleanClsIds = array_values(array_unique(array_filter(array_map(
            fn($id) => trim((string) $id),
            $clsIds
        ))));

        if (empty($cleanClsIds)) {
            return response()->json(['status' => 'error', 'message' => 'Vui lòng chọn ít nhất 1 dịch vụ CLS hợp lệ!'], 400);
        }

        if (Schema::hasTable('KHOA_DICH_VU_CLS') && DB::table('KHOA_DICH_VU_CLS')->exists()) {
            $docRow = DB::table('NHAN_VIEN as nv')
                ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                ->where('nv.ma_nhan_vien', $maBacSiNv)
                ->select('nv.ma_khoa', 'k.ten_khoa')
                ->first();

            $maKhoaBs = $docRow->ma_khoa ?? null;
            $tenKhoaBs = $docRow->ten_khoa ?? $maKhoaBs;

            if (!$maKhoaBs) {
                $hsDocRow = DB::table('HO_SO_KHAM_BENH as hs')
                    ->join('NHAN_VIEN as nv', 'hs.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
                    ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                    ->where('hs.ma_ho_so_kham', $maHoSo)
                    ->select('nv.ma_khoa', 'k.ten_khoa')
                    ->first();
                $maKhoaBs = $hsDocRow->ma_khoa ?? null;
                $tenKhoaBs = $hsDocRow->ten_khoa ?? $maKhoaBs;
            }

            if ($maKhoaBs) {
                $allowedIds = DB::table('KHOA_DICH_VU_CLS')
                    ->where('ma_khoa', $maKhoaBs)
                    ->pluck('ma_dich_vu_cls')
                    ->all();

                $invalidIds = array_diff($cleanClsIds, $allowedIds);
                if (!empty($invalidIds)) {
                    $invalidNames = DB::table('DANH_MUC_CAN_LAM_SANG')
                        ->whereIn('ma_dich_vu_cls', $invalidIds)
                        ->pluck('ten_dich_vu_cls')
                        ->implode(', ');

                    return response()->json([
                        'status'  => 'error',
                        'message' => "Không thể chỉ định dịch vụ ngoài chuyên khoa ({$tenKhoaBs}): {$invalidNames}."
                    ], 400);
                }
            }
        }

        DB::beginTransaction();
        try {
            $addedCount = 0;
            foreach ($cleanClsIds as $maDichVu) {
                $exists = DB::table('CHI_DINH_CAN_LAM_SANG')
                    ->where('ma_ho_so_kham', $maHoSo)
                    ->where('ma_dich_vu_cls', $maDichVu)
                    ->exists();

                if (!$exists) {
                    $maChiDinh = $this->generateNextCode('CHI_DINH_CAN_LAM_SANG', 'ma_chi_dinh_cls', 'CDCLS', 3);
                    DB::table('CHI_DINH_CAN_LAM_SANG')->insert($this->filterValidColumns('CHI_DINH_CAN_LAM_SANG', [
                        'ma_chi_dinh_cls'      => $maChiDinh,
                        'ma_ho_so_kham'        => $maHoSo,
                        'ma_dich_vu_cls'       => $maDichVu,
                        'ma_nhan_vien'         => null,
                        'trang_thai_nop_tien'  => 'ChuaNop',
                        'trang_thai_thuc_hien' => 'ChoLamCLS'
                    ]));
                    $addedCount++;
                }
            }

            DB::table('HO_SO_KHAM_BENH')
                ->where('ma_ho_so_kham', $maHoSo)
                ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                    'ma_nhan_vien'         => $maBacSiNv,
                    'trieu_chung_lam_sang' => trim((string) ($request->trieu_chung_lam_sang ?: 'Khám lâm sàng')),
                    'trang_thai_hang_doi'  => 'ChoThuTienCLS'
                ]));

            DB::commit();

            return response()->json([
                'status'  => 'success',
                'message' => "Đã lập chỉ định {$addedCount} dịch vụ Cận lâm sàng và chuyển sang Quầy Kế toán (P104) thu phí!"
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi chỉ định CLS: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 3. BÁC SĨ KẾT LUẬN CHẨN ĐOÁN & KÊ ĐƠN THUỐC ĐIỆN TỬ
     * - Thuốc đã hết kho (so_luong_ton_kho <= 0) vẫn được thêm vào đơn, nhưng ghi nhận don_gia_luc_ke = 0đ,
     *   không cộng vào hóa đơn viện phí và tự động gắn nhắc "Thuốc hết kho - Cần mua ngoài".
     */
    public function completeExamination(Request $request)
    {
        $maHoSo = trim((string) $request->ma_ho_so_kham);
        $maBacSiNv = $this->resolveMaNhanVien($request->ma_bac_si, 'NV26112003');
        $medicines = $request->medicines ?? [];

        DB::beginTransaction();
        try {
            $hoSo = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NHAN_VIEN as nv', 'hs.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
                ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                ->where('hs.ma_ho_so_kham', $maHoSo)
                ->select('hs.*', 'bn.so_the_bhyt', 'nv.ma_khoa as hs_ma_khoa', 'k.ten_khoa', 'k.gia_kham')
                ->first();

            if (!$hoSo) {
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy hồ sơ khám bệnh!'], 404);
            }

            if ($hoSo->trang_thai_hang_doi === 'HoanTat') {
                DB::rollBack();
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Hồ sơ này đã hoàn tất khám, chỉ được phép xem và không thể chỉnh sửa lại!'
                ], 400);
            }

            $pendingClsCount = DB::table('CHI_DINH_CAN_LAM_SANG')
                ->where('ma_ho_so_kham', $maHoSo)
                ->where(function ($q) {
                    $q->where('trang_thai_thuc_hien', '!=', 'DaCoKetQua')
                      ->orWhereNull('ket_qua_cls')
                      ->orWhereRaw("TRIM(ket_qua_cls) = ''");
                })
                ->count();

            if ($pendingClsCount > 0) {
                DB::rollBack();
                return response()->json([
                    'status'  => 'error',
                    'message' => "Không thể hoàn tất khám! Hồ sơ #{$maHoSo} vẫn còn {$pendingClsCount} dịch vụ Cận lâm sàng chưa cập nhật kết quả từ Phòng Cận lâm sàng."
                ], 400);
            }

            if (is_array($medicines) && count($medicines) > 0 && Schema::hasTable('KHOA_THUOC') && DB::table('KHOA_THUOC')->exists()) {
                $docKhoaRow = DB::table('NHAN_VIEN as nv')
                    ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                    ->where('nv.ma_nhan_vien', $maBacSiNv)
                    ->select('nv.ma_khoa', 'k.ten_khoa')
                    ->first();

                $maKhoaBs = $docKhoaRow->ma_khoa ?? ($hoSo->hs_ma_khoa ?? null);
                $tenKhoaBs = $docKhoaRow->ten_khoa ?? ($hoSo->ten_khoa ?? $maKhoaBs);

                if ($maKhoaBs) {
                    $allowedMedIds = DB::table('KHOA_THUOC')
                        ->where('ma_khoa', $maKhoaBs)
                        ->pluck('ma_thuoc')
                        ->all();

                    $requestedMedIds = array_values(array_unique(array_filter(array_map(
                        fn($m) => trim((string) ($m['ma_thuoc'] ?? '')),
                        $medicines
                    ))));

                    $invalidMedIds = array_diff($requestedMedIds, $allowedMedIds);
                    if (!empty($invalidMedIds)) {
                        DB::rollBack();
                        $invalidMedNames = DB::table('DANH_MUC_THUOC')
                            ->whereIn('ma_thuoc', $invalidMedIds)
                            ->pluck('ten_thuoc')
                            ->implode(', ');

                        return response()->json([
                            'status'  => 'error',
                            'message' => "Không thể kê thuốc ngoài danh mục chuyên khoa ({$tenKhoaBs}): {$invalidMedNames}."
                        ], 400);
                    }
                }
            }

            $loiDanBacSi = trim((string) ($request->loi_dan_bac_si ?: 'Uống thuốc đúng chỉ dẫn sau ăn.'));
            $tongTienThuoc = 0;
            $outOfStockNames = [];
            $maDonThuoc = null;

            if (is_array($medicines) && count($medicines) > 0) {
                $existingDon = DB::table('DON_THUOC')->where('ma_ho_so_kham', $maHoSo)->first();
                if ($existingDon) {
                    $maDonThuoc = $existingDon->ma_don_thuoc;
                    DB::table('CHI_TIET_DON_THUOC')->where('ma_don_thuoc', $maDonThuoc)->delete();
                } else {
                    $maDonThuoc = $this->generateNextCode('DON_THUOC', 'ma_don_thuoc', 'DT', 3);
                    DB::table('DON_THUOC')->insert($this->filterValidColumns('DON_THUOC', [
                        'ma_don_thuoc'          => $maDonThuoc,
                        'ma_ho_so_kham'         => $maHoSo,
                        'ma_nhan_vien'          => null,
                        'trang_thai_thanh_toan' => 'ChuaThu',
                        'trang_thai_cap_thuoc'  => 'ChoCapThuoc',
                        'ghi_chu_don_thuoc'     => $loiDanBacSi,
                        'thoi_gian_ke_don'      => Carbon::now('Asia/Ho_Chi_Minh')
                    ]));
                }

                $ctdtCols = Schema::getColumnListing('CHI_TIET_DON_THUOC');
                $ctdtPk = in_array('ma_chi_tiet_don', $ctdtCols)
                    ? 'ma_chi_tiet_don'
                    : (in_array('ma_ct_don_thuoc', $ctdtCols) ? 'ma_ct_don_thuoc' : null);

                foreach ($medicines as $medItem) {
                    $maThuoc = trim((string) ($medItem['ma_thuoc'] ?? ''));
                    if ($maThuoc === '') continue;

                    $thuocDb = DB::table('DANH_MUC_THUOC')->where('ma_thuoc', $maThuoc)->first();
                    if (!$thuocDb) continue;

                    $soLuong = max(1, (int) ($medItem['so_luong'] ?? 1));
                    $tonKhoHienTai = (int) ($thuocDb->so_luong_ton_kho ?? 0);
                    $isOutOfStock = ($tonKhoHienTai <= 0);
                    $lieuDung = trim((string) ($medItem['lieu_dung_huong_dan'] ?? 'Ngày uống 2 lần sau ăn'));

                    if ($isOutOfStock) {
                        $donGiaLucKe = 0;
                        if (mb_stripos($lieuDung, 'mua ngoài', 0, 'UTF-8') === false) {
                            $lieuDung = '[Thuốc hết kho - Cần mua ngoài] ' . $lieuDung;
                        }
                        $lieuDung = mb_substr($lieuDung, 0, 250, 'UTF-8');
                        $outOfStockNames[] = $thuocDb->ten_thuoc;
                    } else {
                        $donGiaLucKe = (float) ($thuocDb->don_gia_thuoc ?? 0);
                        $tongTienThuoc += ($soLuong * $donGiaLucKe);
                    }

                    $rowCtdt = [
                        'ma_don_thuoc'        => $maDonThuoc,
                        'ma_thuoc'            => $thuocDb->ma_thuoc,
                        'so_luong'            => $soLuong,
                        'lieu_dung_huong_dan' => $lieuDung,
                        'don_gia_luc_ke'      => $donGiaLucKe
                    ];
                    if ($ctdtPk) {
                        $rowCtdt[$ctdtPk] = $this->generateNextCode('CHI_TIET_DON_THUOC', $ctdtPk, 'CTDT', 3);
                    }

                    DB::table('CHI_TIET_DON_THUOC')->insert($this->filterValidColumns('CHI_TIET_DON_THUOC', $rowCtdt));

                    if (!$isOutOfStock) {
                        DB::table('DANH_MUC_THUOC')
                            ->where('ma_thuoc', $thuocDb->ma_thuoc)
                            ->update($this->filterValidColumns('DANH_MUC_THUOC', [
                                'so_luong_ton_kho' => max(0, $tonKhoHienTai - $soLuong)
                            ]));
                    }
                }
            }

            $outOfStockNames = array_values(array_unique($outOfStockNames));
            if (!empty($outOfStockNames)) {
                $muaNgoaiReminder = 'Lưu ý: Thuốc hết trong kho cần mua ngoài (không tính vào viện phí): ' . implode(', ', $outOfStockNames) . '.';
                if (mb_stripos($loiDanBacSi, 'cần mua ngoài', 0, 'UTF-8') === false) {
                    $loiDanBacSi = trim($loiDanBacSi . "\n" . $muaNgoaiReminder);
                }
                if ($maDonThuoc) {
                    DB::table('DON_THUOC')
                        ->where('ma_don_thuoc', $maDonThuoc)
                        ->update($this->filterValidColumns('DON_THUOC', [
                            'ghi_chu_don_thuoc' => $loiDanBacSi
                        ]));
                }
            }

            DB::table('HO_SO_KHAM_BENH')
                ->where('ma_ho_so_kham', $maHoSo)
                ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                    'ma_nhan_vien'         => $maBacSiNv,
                    'trieu_chung_lam_sang' => trim((string) ($request->trieu_chung_lam_sang ?: $hoSo->trieu_chung_lam_sang)),
                    'ket_luan_chan_doan'   => trim((string) $request->ket_luan_chan_doan),
                    'huong_xu_tri'         => !empty($medicines) ? 'KeDonThuoc' : 'DieuTriNgoaiTru',
                    'loi_dan_bac_si'       => $loiDanBacSi,
                    'ngay_hen_tai_kham'    => $request->ngay_hen_tai_kham ?: null,
                    'trang_thai_hang_doi'  => 'HoanTat',
                    'thoi_gian_hoan_tat'   => Carbon::now('Asia/Ho_Chi_Minh')
                ]));

            $giaKham = (float) ($hoSo->gia_kham ?: 50000);
            $tongTienGoc = $giaKham + $tongTienThuoc;
            $tyLeBhyt = !empty($hoSo->so_the_bhyt) ? 0.8 : 0.0;
            $tienBhyt = round($tongTienGoc * $tyLeBhyt);
            $tienBn = $tongTienGoc - $tienBhyt;

            $hasInvoice = DB::table('HOA_DON_VIEN_PHI')
                ->where('ma_ho_so_kham', $maHoSo)
                ->where('loai_hoa_don', 'Dot2_ThuTienKhamVaThuoc')
                ->exists();

            if (!$hasInvoice) {
                $keToanNv = DB::table('NHAN_VIEN')->where('chuc_vu', 'KeToan')->value('ma_nhan_vien')
                    ?: (DB::table('NHAN_VIEN')->value('ma_nhan_vien') ?: 'NV26112004');

                $maHoaDon = $this->generateNextCode('HOA_DON_VIEN_PHI', 'ma_hoa_don', 'HD', 3);
                DB::table('HOA_DON_VIEN_PHI')->insert($this->filterValidColumns('HOA_DON_VIEN_PHI', [
                    'ma_hoa_don'             => $maHoaDon,
                    'ma_ho_so_kham'          => $maHoSo,
                    'ma_nhan_vien'           => $keToanNv,
                    'loai_hoa_don'           => 'Dot2_ThuTienKhamVaThuoc',
                    'tong_tien_goc'          => $tongTienGoc,
                    'tien_bhyt_chi_tra'      => $tienBhyt,
                    'tien_benh_nhan_tra'     => $tienBn,
                    'phuong_thuc_thanh_toan' => 'ChuyenKhoan_VietQR',
                    'trang_thai_thu'         => 'ChuaThu',
                    'thoi_gian_thu'          => null,
                    'stk_benh_vien'          => '0041000888999 - Vietcombank (TTYT Phường Hải Châu)',
                    'ma_giao_dich_ngan_hang' => null
                ]));

                $cthdCols = Schema::getColumnListing('CHI_TIET_HOA_DON');
                $cthdPk = in_array('ma_chi_tiet_hd', $cthdCols)
                    ? 'ma_chi_tiet_hd'
                    : (in_array('ma_ct_hoa_don', $cthdCols) ? 'ma_ct_hoa_don' : null);

                $itemKham = [
                    'ma_hoa_don'    => $maHoaDon,
                    'loai_hang_muc' => 'PhiKhamKhoa',
                    'ten_hang_muc'  => 'Công khám lâm sàng ' . ($hoSo->ten_khoa ?: 'Chuyên khoa'),
                    'so_luong'      => 1,
                    'don_gia'       => $giaKham,
                    'thanh_tien'    => $giaKham
                ];
                if ($cthdPk) {
                    $itemKham[$cthdPk] = $this->generateNextCode('CHI_TIET_HOA_DON', $cthdPk, 'CTHD', 3);
                }
                DB::table('CHI_TIET_HOA_DON')->insert($this->filterValidColumns('CHI_TIET_HOA_DON', $itemKham));

                if ($tongTienThuoc > 0) {
                    $itemThuoc = [
                        'ma_hoa_don'    => $maHoaDon,
                        'loai_hang_muc' => 'ThuocKeDon',
                        'ten_hang_muc'  => 'Đơn thuốc điều trị ngoại trú BHYT',
                        'so_luong'      => 1,
                        'don_gia'       => $tongTienThuoc,
                        'thanh_tien'    => $tongTienThuoc
                    ];
                    if ($cthdPk) {
                        $itemThuoc[$cthdPk] = $this->generateNextCode('CHI_TIET_HOA_DON', $cthdPk, 'CTHD', 3);
                    }
                    DB::table('CHI_TIET_HOA_DON')->insert($this->filterValidColumns('CHI_TIET_HOA_DON', $itemThuoc));
                }
            }

            DB::commit();

            $msg = !empty($outOfStockNames)
                ? 'Đã lưu Kết luận chẩn đoán & Kê đơn thuốc thành công! Lưu ý: Thuốc hết kho (' . implode(', ', $outOfStockNames) . ') đã được đánh dấu CẦN MUA NGOÀI và không tính vào hóa đơn viện phí.'
                : 'Đã lưu Kết luận chẩn đoán, Kê đơn thuốc điện tử vào MySQL và hoàn tất bệnh án!';

            return response()->json([
                'status'                 => 'success',
                'out_of_stock_medicines' => $outOfStockNames,
                'message'                => $msg
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi lưu bệnh án: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 4. XEM LỊCH SỬ CÁC LẦN KHÁM CŨ CỦA BỆNH NHÂN
     */
    public function getPatientHistory($maBenhNhan)
    {
        try {
            $history = DB::table('HO_SO_KHAM_BENH as hs')
                ->leftJoin('NHAN_VIEN as nv', 'hs.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_bs', 'nv.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('PHONG as p', function ($join) {
                    $join->on('k.ma_khoa', '=', 'p.ma_khoa')->where('p.loai_phong', '=', 'PhongKhamBS');
                })
                ->where('hs.ma_benh_nhan', trim((string) $maBenhNhan))
                ->orderByDesc('hs.ma_ho_so_kham')
                ->select('hs.*', 'p.so_phong', 'k.ten_khoa', 'nd_bs.ho_ten as ten_bac_si')
                ->get();

            return response()->json(['status' => 'success', 'history' => $history]);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 400);
        }
    }
}