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
     * Tìm ma_nguoi_dung (VD: ND003) từ ma_nguoi_dung hoặc ma_nhan_vien của Bác sĩ
     */
    private function resolveMaNguoiDungBacSi($idOrNv, $default = 'ND003'): string
    {
        if ($idOrNv) {
            $val = trim((string) $idOrNv);
            $byNd = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $val)->value('ma_nguoi_dung');
            if ($byNd) return $byNd;

            $byNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', $val)->value('ma_nguoi_dung');
            if ($byNv) return $byNv;
        }

        return DB::table('NGUOI_DUNG')->where('vai_tro', 'BacSi')->value('ma_nguoi_dung') ?: $default;
    }

    /**
     * 1. LẤY DỮ LIỆU PHÒNG KHÁM BÁC SĨ TỪ MYSQL (CÓ PHÂN QUYỀN CLS & THUỐC THEO CHUYÊN KHOA)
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
                        ->select('ct.*', 't.ten_thuoc', 't.hoat_chat', 't.don_vi_tinh')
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

            // Đọc bảng trung gian KHOA_DICH_VU_CLS để gắn danh sách chuyên khoa áp dụng cho từng dịch vụ CLS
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

            // Đọc bảng trung gian KHOA_THUOC để gắn danh sách chuyên khoa áp dụng cho từng loại thuốc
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

            return response()->json([
                'status'                 => 'success',
                'ma_bac_si_loc'          => $maBacSiNv,
                'doctor_ma_khoa'         => $doctorMaKhoa,
                'doctor_ten_khoa'        => $doctorTenKhoa,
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

        // Ràng buộc nghiệp vụ: Bác sĩ chỉ được chỉ định dịch vụ CLS thuộc chuyên khoa mình (bảng KHOA_DICH_VU_CLS)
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
     * 3. BÁC SĨ KẾT LUẬN CHẨN ĐOÁN & KÊ ĐƠN THUỐC ĐIỆN TỬ (CHẶN CHỈNH SỬA KHI ĐÃ HOÀN TẤT)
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

            // Ràng buộc nghiệp vụ: Bác sĩ chỉ được kê thuốc thuộc chuyên khoa mình (bảng KHOA_THUOC)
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

            DB::table('HO_SO_KHAM_BENH')
                ->where('ma_ho_so_kham', $maHoSo)
                ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                    'ma_nhan_vien'         => $maBacSiNv,
                    'trieu_chung_lam_sang' => trim((string) ($request->trieu_chung_lam_sang ?: $hoSo->trieu_chung_lam_sang)),
                    'ket_luan_chan_doan'   => trim((string) $request->ket_luan_chan_doan),
                    'huong_xu_tri'         => !empty($medicines) ? 'KeDonThuoc' : 'DieuTriNgoaiTru',
                    'loi_dan_bac_si'       => trim((string) ($request->loi_dan_bac_si ?: 'Uống thuốc đúng chỉ dẫn sau ăn.')),
                    'ngay_hen_tai_kham'    => $request->ngay_hen_tai_kham ?: null,
                    'trang_thai_hang_doi'  => 'HoanTat',
                    'thoi_gian_hoan_tat'   => Carbon::now('Asia/Ho_Chi_Minh')
                ]));

            $tongTienThuoc = 0;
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
                        'ghi_chu_don_thuoc'     => trim((string) ($request->loi_dan_bac_si ?: 'Uống sau ăn')),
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
                    $donGia = (float) ($thuocDb->don_gia_thuoc ?? 0);
                    $tongTienThuoc += ($soLuong * $donGia);

                    $rowCtdt = [
                        'ma_don_thuoc'        => $maDonThuoc,
                        'ma_thuoc'            => $thuocDb->ma_thuoc,
                        'so_luong'            => $soLuong,
                        'lieu_dung_huong_dan' => trim((string) ($medItem['lieu_dung_huong_dan'] ?? 'Ngày uống 2 lần sau ăn')),
                        'don_gia_luc_ke'      => $donGia
                    ];
                    if ($ctdtPk) {
                        $rowCtdt[$ctdtPk] = $this->generateNextCode('CHI_TIET_DON_THUOC', $ctdtPk, 'CTDT', 3);
                    }

                    DB::table('CHI_TIET_DON_THUOC')->insert($this->filterValidColumns('CHI_TIET_DON_THUOC', $rowCtdt));

                    DB::table('DANH_MUC_THUOC')
                        ->where('ma_thuoc', $thuocDb->ma_thuoc)
                        ->update($this->filterValidColumns('DANH_MUC_THUOC', [
                            'so_luong_ton_kho' => max(0, (int) ($thuocDb->so_luong_ton_kho ?? 0) - $soLuong)
                        ]));
                }
            }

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

            return response()->json([
                'status'  => 'success',
                'message' => 'Đã lưu Kết luận chẩn đoán, Kê đơn thuốc điện tử vào MySQL và hoàn tất bệnh án!'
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

    /**
     * 5. LƯU CÂU HỎI, BÁO CÁO HỘI CHẨN AI & ẢNH CLS VÀO 3 BẢNG LỊCH SỬ TIN NHẮN AI
     */
    public function saveAiConsultHistory(Request $request)
    {
        $question = trim((string) $request->input('question', ''));
        $aiReply  = trim((string) $request->input('ai_consultation', ''));
        $maHoSo   = trim((string) $request->input('ma_ho_so_kham', ''));
        $tenBn    = trim((string) $request->input('ten_benh_nhan', ''));
        $images   = $request->input('images', []);

        if ($question === '' || $aiReply === '') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Thiếu nội dung câu hỏi hoặc báo cáo phân tích AI!'
            ], 400);
        }

        $maNguoiDung = $this->resolveMaNguoiDungBacSi(
            $request->input('ma_nguoi_dung') ?: $request->input('ma_bac_si')
        );

        DB::beginTransaction();
        try {
            $now = Carbon::now('Asia/Ho_Chi_Minh');
            $session = null;

            if ($maHoSo !== '') {
                $session = DB::table('PHIEN_TRO_CHUYEN_AI')
                    ->where('ma_nguoi_dung', $maNguoiDung)
                    ->where('tieu_de_cuoc_tro_chuyen', 'like', "%#{$maHoSo}%")
                    ->orderByDesc('thoi_gian_tao')
                    ->first();
            }

            if ($session) {
                $maPhienChat = $session->ma_phien_chat;
            } else {
                $maPhienChat = $this->generateNextCode('PHIEN_TRO_CHUYEN_AI', 'ma_phien_chat', 'PC', 3);
                $title = $maHoSo !== ''
                    ? mb_substr("Hội chẩn AI - Hồ sơ #{$maHoSo}" . ($tenBn !== '' ? " - {$tenBn}" : ""), 0, 150, 'UTF-8')
                    : 'Hội chẩn AI Lâm sàng';

                DB::table('PHIEN_TRO_CHUYEN_AI')->insert($this->filterValidColumns('PHIEN_TRO_CHUYEN_AI', [
                    'ma_phien_chat'          => $maPhienChat,
                    'ma_nguoi_dung'          => $maNguoiDung,
                    'tieu_de_cuoc_tro_chuyen' => $title,
                    'thoi_gian_tao'          => $now
                ]));
            }

            // 1. Lưu câu hỏi của Bác sĩ
            $maTinNhanBs = $this->generateNextCode('LICH_SU_TIN_NHAN_AI', 'ma_tin_nhan', 'TN', 3);
            DB::table('LICH_SU_TIN_NHAN_AI')->insert($this->filterValidColumns('LICH_SU_TIN_NHAN_AI', [
                'ma_tin_nhan'       => $maTinNhanBs,
                'ma_phien_chat'     => $maPhienChat,
                'nguoi_gui'         => 'BacSi',
                'noi_dung_tin_nhan' => $question,
                'thoi_gian_gui'     => $now
            ]));

            // 2. Lưu các ảnh CLS gửi kèm câu hỏi vào ANH_TIN_NHAN_AI
            if (is_array($images) && count($images) > 0) {
                foreach ($images as $imgSrc) {
                    $cleanSrc = trim((string) $imgSrc);
                    if ($cleanSrc === '') continue;

                    $maAnh = $this->generateNextCode('ANH_TIN_NHAN_AI', 'ma_anh_tin_nhan', 'ATN', 3);
                    DB::table('ANH_TIN_NHAN_AI')->insert($this->filterValidColumns('ANH_TIN_NHAN_AI', [
                        'ma_anh_tin_nhan'   => $maAnh,
                        'ma_tin_nhan'       => $maTinNhanBs,
                        'duong_dan_anh'     => $cleanSrc,
                        'thoi_gian_tai_len' => $now
                    ]));
                }
            }

            // 3. Lưu báo cáo phản hồi của AI
            $maTinNhanAi = $this->generateNextCode('LICH_SU_TIN_NHAN_AI', 'ma_tin_nhan', 'TN', 3);
            DB::table('LICH_SU_TIN_NHAN_AI')->insert($this->filterValidColumns('LICH_SU_TIN_NHAN_AI', [
                'ma_tin_nhan'       => $maTinNhanAi,
                'ma_phien_chat'     => $maPhienChat,
                'nguoi_gui'         => 'AI',
                'noi_dung_tin_nhan' => $aiReply,
                'thoi_gian_gui'     => $now->copy()->addSecond()
            ]));

            DB::commit();

            return response()->json([
                'status'         => 'success',
                'ma_phien_chat'  => $maPhienChat,
                'ma_tin_nhan_bs' => $maTinNhanBs,
                'ma_tin_nhan_ai' => $maTinNhanAi
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi lưu lịch sử hội chẩn AI: ' . $e->getMessage()
            ], 400);
        }
    }

    /**
     * 6. TẢI LẠI LỊCH SỬ HỘI CHẨN AI THEO HỒ SƠ KHÁM TỪ MYSQL
     */
    public function getAiConsultHistory(Request $request)
    {
        try {
            $maHoSo = trim((string) $request->query('ma_ho_so_kham', ''));
            $maNguoiDung = $this->resolveMaNguoiDungBacSi(
                $request->query('ma_nguoi_dung') ?: $request->query('ma_bac_si')
            );

            if ($maHoSo === '') {
                return response()->json(['status' => 'success', 'session' => null, 'messages' => [], 'latest_ai_report' => null]);
            }

            $session = DB::table('PHIEN_TRO_CHUYEN_AI')
                ->where('ma_nguoi_dung', $maNguoiDung)
                ->where('tieu_de_cuoc_tro_chuyen', 'like', "%#{$maHoSo}%")
                ->orderByDesc('thoi_gian_tao')
                ->first();

            if (!$session) {
                return response()->json(['status' => 'success', 'session' => null, 'messages' => [], 'latest_ai_report' => null]);
            }

            $messages = DB::table('LICH_SU_TIN_NHAN_AI')
                ->where('ma_phien_chat', $session->ma_phien_chat)
                ->orderBy('thoi_gian_gui', 'asc')
                ->orderBy('ma_tin_nhan', 'asc')
                ->get();

            $latestAiReport = null;
            foreach ($messages as $msg) {
                $msg->images = DB::table('ANH_TIN_NHAN_AI')
                    ->where('ma_tin_nhan', $msg->ma_tin_nhan)
                    ->get();
                if ($msg->nguoi_gui === 'AI') {
                    $latestAiReport = $msg->noi_dung_tin_nhan;
                }
            }

            return response()->json([
                'status'           => 'success',
                'session'          => $session,
                'messages'         => $messages,
                'latest_ai_report' => $latestAiReport
            ]);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 400);
        }
    }
}