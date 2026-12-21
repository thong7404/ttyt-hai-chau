<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Carbon\Carbon;

class AdminApiController extends Controller
{
    /**
     * Hàm chỉ giữ lại các cột thực sự tồn tại trong bảng MySQL
     */
    private function filterValidColumns(string $table, array $data): array
    {
        try {
            $columns = Schema::getColumnListing($table);
            if (empty($columns)) {
                return $data;
            }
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
     * Hàm đọc bảng an toàn
     */
    private function safeGetTable(string $table)
    {
        try {
            return DB::table($table)->get();
        } catch (\Throwable $e) {
            return collect([]);
        }
    }

    /**
     * Lấy số thứ tự lớn nhất hiện có của cột mã (VD: LLV043 -> 43)
     */
    private function getMaxNumericSuffix(string $table, string $pkCol): int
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
        return $maxNum;
    }

    /**
     * Hàm tự động sinh mã khóa chính Chữ + Số tiếp theo (VD: ND065, KH013, PH021, TH026, DVCLS023, LLV046)
     */
    private function generateNextCode(string $table, string $pkCol, string $prefix, int $padLength = 3): string
    {
        $maxNum = $this->getMaxNumericSuffix($table, $pkCol);
        return $prefix . str_pad((string) ($maxNum + 1), $padLength, '0', STR_PAD_LEFT);
    }

    /**
     * Sinh mã theo ngày hiện tại: BN{YYMMDD}{XX} hoặc NV{YYMMDD}{XX}
     */
    private function generateDateBasedCode(string $table, string $pkCol, string $prefix): string
    {
        $datePart = Carbon::now('Asia/Ho_Chi_Minh')->format('ymd');
        $fullPrefix = $prefix . $datePart;

        $codes = DB::table($table)
            ->where($pkCol, 'like', $fullPrefix . '%')
            ->pluck($pkCol);

        $maxSeq = 0;
        foreach ($codes as $code) {
            $seq = (int) substr((string) $code, strlen($fullPrefix));
            if ($seq > $maxSeq) {
                $maxSeq = $seq;
            }
        }

        return $fullPrefix . str_pad((string) ($maxSeq + 1), 2, '0', STR_PAD_LEFT);
    }

    /**
     * Chuyển đổi ma_nhan_vien (NV...) hoặc ma_nguoi_dung (ND...) sang ma_nhan_vien thực tế trong bảng NHAN_VIEN
     */
    private function resolveMaNhanVien($idOrUserId, $default = null)
    {
        if (!$idOrUserId) return $default;
        $val = trim((string) $idOrUserId);

        $byNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', $val)->value('ma_nhan_vien');
        if ($byNv) return $byNv;

        $byNd = DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $val)->value('ma_nhan_vien');
        return $byNd ?: $default;
    }

    /**
     * Chuẩn hóa mã ca trực về 3 ca chuẩn (Sang, Chieu, Dem)
     */
    private function normalizeShiftCode(string $caTruc): string
    {
        $val = trim($caTruc);
        if ($val === 'Toi') return 'Chieu';
        return in_array($val, ['Sang', 'Chieu', 'Dem'], true) ? $val : 'Sang';
    }

    /**
     * Phân loại nhân sự vào 6 nhóm vị trí chuyên trách để chia ca cân bằng
     */
    private function classifyStaffGroup($nv): string
    {
        $vaiTro = (string) ($nv->vai_tro ?? '');
        $chucVu = (string) ($nv->chuc_vu ?? '');
        $maKhoa = (string) ($nv->ma_khoa ?? '');

        if ($vaiTro === 'BacSi' || $chucVu === 'BacSi') return 'BacSi';
        if ($vaiTro === 'DuocSi' || $chucVu === 'DuocSi') return 'DuocSi';
        if ($vaiTro === 'KeToan' || $chucVu === 'KeToan') return 'KeToan';
        if ($chucVu === 'KTV_CLS' || $maKhoa === 'KH003') return 'KTV';
        if ($chucVu === 'TiepDon' || $chucVu === 'TiepNhan') return 'TiepDon';
        return 'DieuDuong';
    }

    /**
     * Xác định phòng trực mặc định theo chức vụ / chuyên khoa / chuyên môn (Khớp 12 khoa & 20 phòng)
     */
    private function resolveDefaultRoomForStaff($nv, $allRooms): string
    {
        $chucVu = (string) ($nv->chuc_vu ?? '');
        $maKhoa = (string) ($nv->ma_khoa ?? '');
        $chuyenMon = mb_strtolower((string) ($nv->chuyen_mon ?? ''), 'UTF-8');

        if ($chucVu === 'BacSi') {
            $room = $allRooms->first(function ($r) use ($maKhoa) {
                return (string) $r->ma_khoa === $maKhoa && $r->loai_phong === 'PhongKhamBS';
            });
            return $room ? $room->ma_phong : 'PH002';
        }
        if ($chucVu === 'KeToan') return 'PH005';
        if ($chucVu === 'DuocSi') return 'PH006';
        if ($chucVu === 'KTV_CLS' || $maKhoa === 'KH003') {
            if (str_contains($chuyenMon, 'mri')) return 'PH019';
            if (str_contains($chuyenMon, 'ct')) return 'PH018';
            if (str_contains($chuyenMon, 'x-quang')) return 'PH016';
            if (str_contains($chuyenMon, 'siêu âm')) return 'PH017';
            if (str_contains($chuyenMon, 'nội soi') || str_contains($chuyenMon, 'điện tâm đồ')) return 'PH020';
            return 'PH004';
        }
        return 'PH001';
    }

    /**
     * 1. LẤY DỮ LIỆU TỔNG QUAN 7 PHÂN HỆ CHO TRANG ADMIN (BAO GỒM LỊCH LÀM VIỆC & PHÂN QUYỀN KHOA-CLS/THUỐC)
     */
    public function getOverviewData()
    {
        try {
            $ndList        = $this->safeGetTable('NGUOI_DUNG');
            $nvList        = $this->safeGetTable('NHAN_VIEN');
            $bnList        = $this->safeGetTable('BENH_NHAN');
            $khoaList      = $this->safeGetTable('KHOA');
            $phongList     = $this->safeGetTable('PHONG');
            $llvList       = $this->safeGetTable('LICH_LAM_VIEC');
            $lhList        = $this->safeGetTable('LICH_HEN_KHAM');
            $thuocList     = $this->safeGetTable('DANH_MUC_THUOC');
            $clsList       = $this->safeGetTable('DANH_MUC_CAN_LAM_SANG');
            $hsList        = $this->safeGetTable('HO_SO_KHAM_BENH');
            $hdList        = $this->safeGetTable('HOA_DON_VIEN_PHI');
            $aiChatList    = $this->safeGetTable('PHIEN_TRO_CHUYEN_AI');
            $khoaClsList   = Schema::hasTable('KHOA_DICH_VU_CLS') ? $this->safeGetTable('KHOA_DICH_VU_CLS') : collect([]);
            $khoaThuocList = Schema::hasTable('KHOA_THUOC') ? $this->safeGetTable('KHOA_THUOC') : collect([]);

            $ndById    = $ndList->keyBy('ma_nguoi_dung');
            $nvById    = $nvList->keyBy('ma_nhan_vien');
            $nvByNdId  = $nvList->keyBy('ma_nguoi_dung');
            $bnById    = $bnList->keyBy('ma_benh_nhan');
            $bnByNdId  = $bnList->keyBy('ma_nguoi_dung');
            $khoaById  = $khoaList->keyBy('ma_khoa');
            $phongById = $phongList->keyBy('ma_phong');
            $hdByHsId  = $hdList->keyBy('ma_ho_so_kham');

            $tongDoanhThu = 0;
            foreach ($hdList as $hd) {
                $trangThaiThu = $hd->trang_thai_thu ?? $hd->trang_thai_thanh_toan ?? 'DaThu';
                if ($trangThaiThu === 'DaThu' || $trangThaiThu === 'DaThanhToan') {
                    $tongDoanhThu += (float) ($hd->tong_tien_goc ?? $hd->tong_tien ?? 0);
                }
            }

            $stats = [
                'tong_benh_nhan' => $bnList->count(),
                'tong_nhan_su'   => $nvList->count(),
                'tong_ho_so'     => $hsList->count(),
                'tong_lich_hen'  => $lhList->count(),
                'tong_doanh_thu' => $tongDoanhThu,
                'tong_phien_ai'  => $aiChatList->count(),
            ];

            $users = $ndList->map(function ($nd) use ($nvByNdId, $bnByNdId, $khoaById) {
                $nv = $nvByNdId->get($nd->ma_nguoi_dung);
                $bn = $bnByNdId->get($nd->ma_nguoi_dung);
                $khoa = ($nv && isset($nv->ma_khoa)) ? $khoaById->get($nv->ma_khoa) : null;

                return [
                    'ma_nguoi_dung'       => $nd->ma_nguoi_dung,
                    'vneid'               => $nd->vneid ?? ($bn->vneid ?? ($bn->so_cccd ?? null)),
                    'ho_ten'              => $nd->ho_ten ?? '',
                    'email'               => $nd->email ?? '',
                    'so_dien_thoai'       => $nd->so_dien_thoai ?? '',
                    'vai_tro'             => $nd->vai_tro ?? 'BenhNhan',
                    'trang_thai'          => $nd->trang_thai ?? 'HoatDong',
                    'ma_nhan_vien'        => $nv->ma_nhan_vien ?? null,
                    'ma_khoa'             => $nv->ma_khoa ?? null,
                    'chuc_vu'             => $nv->chuc_vu ?? null,
                    'chuyen_mon'          => $nv->chuyen_mon ?? null,
                    'chung_chi_hanh_nghe' => $nv->chung_chi_hanh_nghe ?? null,
                    'ma_benh_nhan'        => $bn->ma_benh_nhan ?? null,
                    'stk_ngan_hang'       => $bn->stk_ngan_hang ?? ($nd->stk_ngan_hang ?? null),
                    'ten_khoa'            => $khoa->ten_khoa ?? null,
                ];
            })->values();

            $rooms = $phongList->map(function ($p) use ($khoaById) {
                $khoa = isset($p->ma_khoa) ? $khoaById->get($p->ma_khoa) : null;
                $arr = (array) $p;
                $arr['ten_khoa'] = $khoa->ten_khoa ?? null;
                return $arr;
            })->values();

            $schedules = $llvList->map(function ($llv) use ($nvById, $ndById, $phongById, $khoaById) {
                $nv = isset($llv->ma_nhan_vien) ? $nvById->get($llv->ma_nhan_vien) : null;
                $nd = ($nv && isset($nv->ma_nguoi_dung)) ? $ndById->get($nv->ma_nguoi_dung) : null;
                $p  = isset($llv->ma_phong) ? $phongById->get($llv->ma_phong) : null;
                $k  = ($p && isset($p->ma_khoa)) ? $khoaById->get($p->ma_khoa) : null;

                return [
                    'ma_lich_lam'        => $llv->ma_lich_lam,
                    'ma_nhan_vien'       => $llv->ma_nhan_vien,
                    'ma_nguoi_dung'      => $nv->ma_nguoi_dung ?? null,
                    'chuc_vu'            => $nv->chuc_vu ?? null,
                    'ma_phong'           => $llv->ma_phong,
                    'ngay_lam_viec'      => $llv->ngay_lam_viec,
                    'ca_truc'            => $llv->ca_truc,
                    'so_luong_bn_toi_da' => $llv->so_luong_bn_toi_da ?? 35,
                    'ten_nhan_su'        => $nd->ho_ten ?? '',
                    'vai_tro'            => $nd->vai_tro ?? '',
                    'so_phong'           => $p->so_phong ?? 'P101',
                    'ten_phong'          => $p->ten_phong ?? '',
                    'ten_khoa'           => $k->ten_khoa ?? '',
                ];
            })->sortBy('ngay_lam_viec')->values();

            $clsServices = $clsList->map(function ($dm) use ($phongById) {
                $phong = isset($dm->ma_phong) ? $phongById->get($dm->ma_phong) : null;
                $arr = (array) $dm;
                $arr['so_phong']  = $phong->so_phong ?? 'P201';
                $arr['ten_phong'] = $phong->ten_phong ?? 'Phòng Cận Lâm Sàng';
                return $arr;
            })->values();

            $records = $hsList->sortByDesc('ma_ho_so_kham')->map(function ($hs) use ($bnById, $ndById, $nvById, $khoaById, $phongList, $hdByHsId) {
                $bn = isset($hs->ma_benh_nhan) ? $bnById->get($hs->ma_benh_nhan) : null;
                $ndBn = ($bn && isset($bn->ma_nguoi_dung)) ? $ndById->get($bn->ma_nguoi_dung) : null;

                $maBs = $hs->ma_nhan_vien ?? ($hs->ma_bac_si ?? null);
                $nvBs = $maBs ? $nvById->get($maBs) : null;
                $ndBs = ($nvBs && isset($nvBs->ma_nguoi_dung)) ? $ndById->get($nvBs->ma_nguoi_dung) : null;
                $khoa = ($nvBs && isset($nvBs->ma_khoa)) ? $khoaById->get($nvBs->ma_khoa) : null;

                $phongKham = null;
                if ($khoa) {
                    $phongKham = $phongList->first(function ($p) use ($khoa) {
                        return ($p->ma_khoa ?? '') === $khoa->ma_khoa && ($p->loai_phong ?? '') === 'PhongKhamBS';
                    }) ?: $phongList->firstWhere('ma_khoa', $khoa->ma_khoa);
                }

                $hd = $hdByHsId->get($hs->ma_ho_so_kham);

                return [
                    'ma_ho_so_kham'          => $hs->ma_ho_so_kham,
                    'ma_benh_nhan'           => $hs->ma_benh_nhan ?? null,
                    'ma_nhan_vien'           => $maBs,
                    'so_thu_tu_kham'         => $hs->so_thu_tu_kham ?? 1,
                    'trang_thai_hang_doi'    => $hs->trang_thai_hang_doi ?? 'ChoKhamBS',
                    'trieu_chung_lam_sang'   => $hs->trieu_chung_lam_sang ?? '',
                    'ket_luan_chan_doan'     => $hs->ket_luan_chan_doan ?? '',
                    'thoi_gian_tiep_nhan'    => $hs->thoi_gian_tiep_nhan ?? '',
                    'vneid'                  => $ndBn->vneid ?? ($bn->vneid ?? ($bn->so_cccd ?? null)),
                    'ten_benh_nhan'          => $ndBn->ho_ten ?? ($bn->ho_ten ?? 'Bệnh nhân'),
                    'so_dien_thoai'          => $ndBn->so_dien_thoai ?? null,
                    'ngay_sinh'              => $bn->ngay_sinh ?? null,
                    'gioi_tinh'              => $bn->gioi_tinh ?? null,
                    'so_the_bhyt'            => $bn->so_the_bhyt ?? null,
                    'stk_ngan_hang'          => $bn->stk_ngan_hang ?? null,
                    'so_phong'               => $phongKham->so_phong ?? 'P102',
                    'ma_khoa'                => $khoa->ma_khoa ?? null,
                    'ten_khoa'               => $khoa->ten_khoa ?? 'Khoa Khám Bệnh',
                    'ten_bac_si'             => $ndBs->ho_ten ?? null,
                    'ma_hoa_don'             => $hd->ma_hoa_don ?? null,
                    'tong_tien_goc'          => $hd->tong_tien_goc ?? ($hd->tong_tien ?? 0),
                    'tien_bhyt_chi_tra'      => $hd->tien_bhyt_chi_tra ?? 0,
                    'tien_benh_nhan_tra'     => $hd->tien_benh_nhan_tra ?? 0,
                    'phuong_thuc_thanh_toan' => $hd->phuong_thuc_thanh_toan ?? 'VietQR',
                    'stk_benh_vien'          => $hd->stk_benh_vien ?? '0041000888999 - Vietcombank (TTYT Phường Hải Châu)',
                    'ma_giao_dich_ngan_hang' => $hd->ma_giao_dich_ngan_hang ?? null,
                    'trang_thai_thu'         => $hd->trang_thai_thu ?? ($hd->trang_thai_thanh_toan ?? null),
                ];
            })->values();

            return response()->json([
                'status'              => 'success',
                'stats'               => $stats,
                'users'               => $users,
                'departments'         => $khoaList->values(),
                'rooms'               => $rooms,
                'schedules'           => $schedules,
                'medicines'           => $thuocList->values(),
                'cls_services'        => $clsServices,
                'records'             => $records,
                'khoa_cls_mappings'   => $khoaClsList->values(),
                'khoa_thuoc_mappings' => $khoaThuocList->values(),
            ], 200);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi truy vấn MySQL: ' . $e->getMessage()
            ], 500);
        }
    }

    /**
     * 1A. XEM CHI TIẾT ĐẦY ĐỦ 1 HỒ SƠ BỆNH ÁN CHO ADMIN (SINH HIỆU, CLS + ẢNH, ĐƠN THUỐC, HÓA ĐƠN)
     */
    public function getRecordDetail(string $maHoSoKham)
    {
        try {
            $maHs = trim($maHoSoKham);

            $rec = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->leftJoin('NHAN_VIEN as nv_bs', 'hs.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_bs', 'nv_bs.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv_bs.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('PHONG as p', function ($join) {
                    $join->on('k.ma_khoa', '=', 'p.ma_khoa')->where('p.loai_phong', '=', 'PhongKhamBS');
                })
                ->leftJoin('CHI_SO_SINH_HIEU as sh', 'hs.ma_ho_so_kham', '=', 'sh.ma_ho_so_kham')
                ->where('hs.ma_ho_so_kham', $maHs)
                ->select(
                    'hs.*',
                    'p.so_phong',
                    'p.ten_phong',
                    'k.ma_khoa',
                    'k.ten_khoa',
                    'k.gia_kham',
                    'nd_bs.ho_ten as ten_bac_si',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten as ten_benh_nhan',
                    'nd_bn.email as email_benh_nhan',
                    'nd_bn.so_dien_thoai',
                    'bn.ngay_sinh',
                    'bn.gioi_tinh',
                    'bn.dia_chi',
                    'bn.so_the_bhyt',
                    'bn.han_the_bhyt',
                    'bn.noi_dang_ky_bhyt',
                    'bn.tien_su_di_ung_benh_nen',
                    'bn.stk_ngan_hang',
                    'sh.ma_sinh_hieu',
                    'sh.mach',
                    'sh.nhiet_do',
                    'sh.huyet_ap',
                    'sh.nhip_tho',
                    'sh.can_nang',
                    'sh.chieu_cao',
                    'sh.thoi_gian_do'
                )
                ->first();

            if (!$rec) {
                return response()->json([
                    'status'  => 'error',
                    'message' => "Không tìm thấy hồ sơ bệnh án #{$maHs}!"
                ], 404);
            }

            $clsOrders = DB::table('CHI_DINH_CAN_LAM_SANG as cd')
                ->leftJoin('DANH_MUC_CAN_LAM_SANG as dm', 'cd.ma_dich_vu_cls', '=', 'dm.ma_dich_vu_cls')
                ->leftJoin('PHONG as pcls', 'dm.ma_phong', '=', 'pcls.ma_phong')
                ->where('cd.ma_ho_so_kham', $maHs)
                ->orderBy('cd.ma_chi_dinh_cls', 'asc')
                ->select('cd.*', 'dm.ten_dich_vu_cls', 'dm.don_gia_cls', 'pcls.so_phong as phong_cls')
                ->get();

            foreach ($clsOrders as $cls) {
                $cls->images = DB::table('ANH_KET_QUA_CLS')
                    ->where('ma_chi_dinh_cls', $cls->ma_chi_dinh_cls)
                    ->get();
            }

            $donThuoc = DB::table('DON_THUOC as dt')
                ->leftJoin('NHAN_VIEN as nv_ds', 'dt.ma_nhan_vien', '=', 'nv_ds.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_ds', 'nv_ds.ma_nguoi_dung', '=', 'nd_ds.ma_nguoi_dung')
                ->where('dt.ma_ho_so_kham', $maHs)
                ->select('dt.*', 'nd_ds.ho_ten as ten_duoc_si')
                ->first();

            $prescriptionItems = [];
            if ($donThuoc) {
                $prescriptionItems = DB::table('CHI_TIET_DON_THUOC as ct')
                    ->leftJoin('DANH_MUC_THUOC as t', 'ct.ma_thuoc', '=', 't.ma_thuoc')
                    ->where('ct.ma_don_thuoc', $donThuoc->ma_don_thuoc)
                    ->select('ct.*', 't.ten_thuoc', 't.hoat_chat', 't.don_vi_tinh', 't.don_gia_thuoc')
                    ->get();
            }

            $invoices = DB::table('HOA_DON_VIEN_PHI as hd')
                ->leftJoin('NHAN_VIEN as nv_kt', 'hd.ma_nhan_vien', '=', 'nv_kt.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_kt', 'nv_kt.ma_nguoi_dung', '=', 'nd_kt.ma_nguoi_dung')
                ->where('hd.ma_ho_so_kham', $maHs)
                ->orderBy('hd.ma_hoa_don', 'asc')
                ->select('hd.*', 'nd_kt.ho_ten as ten_ke_toan')
                ->get();

            foreach ($invoices as $inv) {
                $inv->items = DB::table('CHI_TIET_HOA_DON')
                    ->where('ma_hoa_don', $inv->ma_hoa_don)
                    ->get();
            }

            $rec->cls_orders         = $clsOrders;
            $rec->prescription       = $donThuoc;
            $rec->prescription_items = $prescriptionItems;
            $rec->invoices           = $invoices;

            return response()->json([
                'status' => 'success',
                'record' => $rec
            ], 200);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi tải chi tiết hồ sơ bệnh án: ' . $e->getMessage()
            ], 500);
        }
    }

    /**
     * 1B. THỐNG KÊ CHUYÊN SÂU THEO TUẦN / THÁNG / NĂM / TOÀN BỘ
     * Làm rõ toàn bộ số tiền bệnh viện kiếm được:
     * - Thực thu từ bệnh nhân (VietQR / Tiền mặt / VNeID) + Quỹ BHYT chi trả (80%)
     * - Cơ cấu nguồn thu theo nhóm dịch vụ (Phí khám lâm sàng, Cận lâm sàng, Thuốc xuất kho)
     * - Khoản chưa thu (Hóa đơn chờ thu & Chỉ định CLS chưa nộp phí tách riêng)
     * - Danh sách hóa đơn đã thu trong kỳ để đối chiếu và xuất báo cáo Excel/PDF
     */
    public function getStatistics(Request $request)
    {
        try {
            $period = trim((string) $request->query('period', 'month')); // 'week' | 'month' | 'year' | 'all'
            $refDateStr = trim((string) $request->query('ref_date', ''));
            $tz = 'Asia/Ho_Chi_Minh';

            try {
                $refDate = $refDateStr !== '' ? Carbon::parse($refDateStr, $tz) : Carbon::now($tz);
            } catch (\Throwable $e) {
                $refDate = Carbon::now($tz);
            }

            $startDate = null;
            $endDate   = null;
            $rangeLabel = 'Toàn bộ thời gian';

            if ($period === 'week') {
                $startDate  = $refDate->copy()->startOfWeek(Carbon::MONDAY)->format('Y-m-d');
                $endDate    = $refDate->copy()->endOfWeek(Carbon::SUNDAY)->format('Y-m-d');
                $rangeLabel = 'Tuần ' . Carbon::parse($startDate)->format('d/m/Y') . ' — ' . Carbon::parse($endDate)->format('d/m/Y');
            } elseif ($period === 'month') {
                $startDate  = $refDate->copy()->startOfMonth()->format('Y-m-d');
                $endDate    = $refDate->copy()->endOfMonth()->format('Y-m-d');
                $rangeLabel = 'Tháng ' . $refDate->format('m/Y') . ' (' . Carbon::parse($startDate)->format('d/m') . ' — ' . Carbon::parse($endDate)->format('d/m/Y') . ')';
            } elseif ($period === 'year') {
                $startDate  = $refDate->copy()->startOfYear()->format('Y-m-d');
                $endDate    = $refDate->copy()->endOfYear()->format('Y-m-d');
                $rangeLabel = 'Năm ' . $refDate->format('Y') . ' (01/01 — 31/12/' . $refDate->format('Y') . ')';
            } else {
                $period = 'all';
            }

            $inRange = function ($dateValue) use ($period, $startDate, $endDate): bool {
                if ($period === 'all') return true;
                if (!$dateValue) return false;
                $d = substr((string) $dateValue, 0, 10);
                return $d >= $startDate && $d <= $endDate;
            };

            $khoaList   = $this->safeGetTable('KHOA')->keyBy('ma_khoa');
            $phongList  = $this->safeGetTable('PHONG')->keyBy('ma_phong');
            $nvList     = $this->safeGetTable('NHAN_VIEN')->keyBy('ma_nhan_vien');
            $ndList     = $this->safeGetTable('NGUOI_DUNG')->keyBy('ma_nguoi_dung');
            $bnList     = $this->safeGetTable('BENH_NHAN')->keyBy('ma_benh_nhan');
            $llvList    = $this->safeGetTable('LICH_LAM_VIEC')->keyBy('ma_lich_lam');
            $hsAll      = $this->safeGetTable('HO_SO_KHAM_BENH');
            $hsById     = $hsAll->keyBy('ma_ho_so_kham');
            $lhAll      = $this->safeGetTable('LICH_HEN_KHAM');
            $hdAll      = $this->safeGetTable('HOA_DON_VIEN_PHI');
            $cthdByHdId = $this->safeGetTable('CHI_TIET_HOA_DON')->groupBy('ma_hoa_don');
            $dtAll      = $this->safeGetTable('DON_THUOC')->keyBy('ma_don_thuoc');
            $ctdtAll    = $this->safeGetTable('CHI_TIET_DON_THUOC');
            $thuocById  = $this->safeGetTable('DANH_MUC_THUOC')->keyBy('ma_thuoc');
            $cdClsAll   = $this->safeGetTable('CHI_DINH_CAN_LAM_SANG');
            $dmClsById  = $this->safeGetTable('DANH_MUC_CAN_LAM_SANG')->keyBy('ma_dich_vu_cls');
            $aiChatAll  = $this->safeGetTable('PHIEN_TRO_CHUYEN_AI');

            $deptStats = [];
            foreach ($khoaList as $maKhoa => $k) {
                $deptStats[$maKhoa] = [
                    'ma_khoa'        => $maKhoa,
                    'ten_khoa'       => $k->ten_khoa ?? $maKhoa,
                    'so_luot_kham'   => 0,
                    'benh_nhan_set'  => [],
                    'so_ca_hoan_tat' => 0,
                    'so_lich_hen'    => 0,
                    'lich_hen_tiep'  => 0,
                    'lich_hen_huy'   => 0,
                    'doanh_thu'      => 0.0,
                    'doanh_thu_bhyt' => 0.0,
                    'doanh_thu_bn'   => 0.0,
                ];
            }

            $doctorStats = [];
            $uniquePatientsInPeriod = [];
            $tongLuotKham = 0;
            $soCaHoanTat = 0;
            $timelineBuckets = [];

            if ($period === 'week' || $period === 'month') {
                $dayNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
                $cursor = Carbon::parse($startDate);
                $endC   = Carbon::parse($endDate);
                while ($cursor->lte($endC)) {
                    $ymd = $cursor->format('Y-m-d');
                    $lbl = $period === 'week'
                        ? $dayNames[(int) $cursor->dayOfWeek] . ' (' . $cursor->format('d/m') . ')'
                        : $cursor->format('d/m');
                    $timelineBuckets[$ymd] = [
                        'key'            => $ymd,
                        'label'          => $lbl,
                        'doanh_thu'      => 0.0,
                        'doanh_thu_bhyt' => 0.0,
                        'doanh_thu_bn'   => 0.0,
                        'luot_kham'      => 0,
                        'lich_hen'       => 0,
                    ];
                    $cursor->addDay();
                }
            } elseif ($period === 'year') {
                $yearNum = $refDate->format('Y');
                for ($m = 1; $m <= 12; $m++) {
                    $mm = str_pad((string) $m, 2, '0', STR_PAD_LEFT);
                    $ymKey = "{$yearNum}-{$mm}";
                    $timelineBuckets[$ymKey] = [
                        'key'            => $ymKey,
                        'label'          => "Tháng {$mm}",
                        'doanh_thu'      => 0.0,
                        'doanh_thu_bhyt' => 0.0,
                        'doanh_thu_bn'   => 0.0,
                        'luot_kham'      => 0,
                        'lich_hen'       => 0,
                    ];
                }
            }

            $ensureAllBucket = function (string $dateStr) use (&$timelineBuckets) {
                $ym = substr($dateStr, 0, 7);
                if (strlen($ym) !== 7) return null;
                if (!isset($timelineBuckets[$ym])) {
                    $parts = explode('-', $ym);
                    $timelineBuckets[$ym] = [
                        'key'            => $ym,
                        'label'          => 'Tháng ' . ($parts[1] ?? '') . '/' . ($parts[0] ?? ''),
                        'doanh_thu'      => 0.0,
                        'doanh_thu_bhyt' => 0.0,
                        'doanh_thu_bn'   => 0.0,
                        'luot_kham'      => 0,
                        'lich_hen'       => 0,
                    ];
                }
                return $ym;
            };

            // 1. Hồ sơ khám theo kỳ, Khoa và Bác sĩ
            foreach ($hsAll as $hs) {
                $recDate = $hs->thoi_gian_tiep_nhan ?? $hs->thoi_gian_hoan_tat ?? null;
                if (!$inRange($recDate)) continue;

                $tongLuotKham++;
                if (($hs->trang_thai_hang_doi ?? '') === 'HoanTat') {
                    $soCaHoanTat++;
                }
                if (!empty($hs->ma_benh_nhan)) {
                    $uniquePatientsInPeriod[(string) $hs->ma_benh_nhan] = true;
                }

                $ymd = substr((string) $recDate, 0, 10);
                $bucketKey = $period === 'all'
                    ? $ensureAllBucket($ymd)
                    : ($period === 'year' ? substr($ymd, 0, 7) : $ymd);
                if ($bucketKey && isset($timelineBuckets[$bucketKey])) {
                    $timelineBuckets[$bucketKey]['luot_kham']++;
                }

                $maNv = $hs->ma_nhan_vien ?? null;
                $nv = $maNv ? $nvList->get($maNv) : null;
                $maKhoa = $nv->ma_khoa ?? null;

                if ($maKhoa && isset($deptStats[$maKhoa])) {
                    $deptStats[$maKhoa]['so_luot_kham']++;
                    if (!empty($hs->ma_benh_nhan)) {
                        $deptStats[$maKhoa]['benh_nhan_set'][(string) $hs->ma_benh_nhan] = true;
                    }
                    if (($hs->trang_thai_hang_doi ?? '') === 'HoanTat') {
                        $deptStats[$maKhoa]['so_ca_hoan_tat']++;
                    }
                }

                if ($maNv) {
                    if (!isset($doctorStats[$maNv])) {
                        $nd = ($nv && isset($nv->ma_nguoi_dung)) ? $ndList->get($nv->ma_nguoi_dung) : null;
                        $k  = $maKhoa ? $khoaList->get($maKhoa) : null;
                        $doctorStats[$maNv] = [
                            'ma_nhan_vien' => $maNv,
                            'ho_ten'       => $nd->ho_ten ?? $maNv,
                            'ten_khoa'     => $k->ten_khoa ?? '-',
                            'so_luot_kham' => 0,
                            'so_hoan_tat'  => 0,
                        ];
                    }
                    $doctorStats[$maNv]['so_luot_kham']++;
                    if (($hs->trang_thai_hang_doi ?? '') === 'HoanTat') {
                        $doctorStats[$maNv]['so_hoan_tat']++;
                    }
                }
            }

            // 2. Lịch hẹn khám theo kỳ & Chuyên khoa
            $tongLichHen = 0;
            $lhTiepNhan = 0;
            $lhDaHuy = 0;
            $lhChoTiepNhan = 0;

            foreach ($lhAll as $lh) {
                $lhDate = $lh->ngay_hen_kham ?? null;
                if (!$inRange($lhDate)) continue;

                $tongLichHen++;
                $st = (string) ($lh->trang_thai_hen ?? 'ChoTiepNhan');
                if ($st === 'DaTiepNhan') $lhTiepNhan++;
                elseif ($st === 'DaHuy') $lhDaHuy++;
                else $lhChoTiepNhan++;

                $ymd = substr((string) $lhDate, 0, 10);
                $bucketKey = $period === 'all'
                    ? $ensureAllBucket($ymd)
                    : ($period === 'year' ? substr($ymd, 0, 7) : $ymd);
                if ($bucketKey && isset($timelineBuckets[$bucketKey])) {
                    $timelineBuckets[$bucketKey]['lich_hen']++;
                }

                $llv = !empty($lh->ma_lich_lam) ? $llvList->get($lh->ma_lich_lam) : null;
                $maKhoa = null;
                if ($llv) {
                    $p = !empty($llv->ma_phong) ? $phongList->get($llv->ma_phong) : null;
                    $maKhoa = $p->ma_khoa ?? null;
                    if (!$maKhoa && !empty($llv->ma_nhan_vien)) {
                        $nv = $nvList->get($llv->ma_nhan_vien);
                        $maKhoa = $nv->ma_khoa ?? null;
                    }
                }

                if ($maKhoa && isset($deptStats[$maKhoa])) {
                    $deptStats[$maKhoa]['so_lich_hen']++;
                    if ($st === 'DaTiepNhan') $deptStats[$maKhoa]['lich_hen_tiep']++;
                    if ($st === 'DaHuy') $deptStats[$maKhoa]['lich_hen_huy']++;
                }
            }

            // 3. Số tiền bệnh viện kiếm được (Đã thu) & Khoản chưa thu chi tiết
            $doanhThuDaThu = 0.0;
            $doanhThuChuaThu = 0.0;
            $chuaThuBhyt = 0.0;
            $chuaThuBenhNhan = 0.0;
            $doanhThuBhyt = 0.0;
            $doanhThuBenhNhan = 0.0;
            $doanhThuDot1Cls = 0.0;
            $doanhThuDot2KhamThuoc = 0.0;
            $soHdDot1 = 0;
            $soHdDot2 = 0;
            $soHoaDonDaThu = 0;
            $soHoaDonChuaThu = 0;
            $unpaidDot1HsSet = [];

            $revenueByMethod = [
                'ChuyenKhoan_VietQR' => 0.0,
                'TienMat'            => 0.0,
                'ViDienTu_VNeID'     => 0.0,
                'Khac'               => 0.0,
            ];

            $revenueByMethodDetail = [
                'ChuyenKhoan_VietQR' => ['count' => 0, 'tong_goc' => 0.0, 'bhyt_tra' => 0.0, 'bn_tra' => 0.0],
                'TienMat'            => ['count' => 0, 'tong_goc' => 0.0, 'bhyt_tra' => 0.0, 'bn_tra' => 0.0],
                'ViDienTu_VNeID'     => ['count' => 0, 'tong_goc' => 0.0, 'bhyt_tra' => 0.0, 'bn_tra' => 0.0],
                'Khac'               => ['count' => 0, 'tong_goc' => 0.0, 'bhyt_tra' => 0.0, 'bn_tra' => 0.0],
            ];

            // Phân tách số tiền kiếm được theo 3 nhóm dịch vụ chính (luôn cộng lại bằng đúng $doanhThuDaThu)
            $revenueByService = [
                'kham_lam_sang'  => 0.0,
                'can_lam_sang'   => 0.0,
                'thuoc_xuat_kho' => 0.0,
                'khac'           => 0.0,
            ];

            $paidInvoicesDetail = [];

            foreach ($hdAll as $hd) {
                $hs = !empty($hd->ma_ho_so_kham) ? $hsById->get($hd->ma_ho_so_kham) : null;
                $hdDate = $hd->thoi_gian_thu ?: ($hs->thoi_gian_tiep_nhan ?? null);
                if (!$inRange($hdDate)) continue;

                $tongGoc  = (float) ($hd->tong_tien_goc ?? 0);
                $bhytTra  = (float) ($hd->tien_bhyt_chi_tra ?? 0);
                $bnTra    = (float) ($hd->tien_benh_nhan_tra ?? 0);
                $stThu    = (string) ($hd->trang_thai_thu ?? 'ChuaThu');
                $loaiHd   = (string) ($hd->loai_hoa_don ?? '');
                $pttt     = (string) ($hd->phuong_thuc_thanh_toan ?? 'Khac');
                $methodKey = isset($revenueByMethodDetail[$pttt]) ? $pttt : 'Khac';

                if ($stThu === 'DaThu' || $stThu === 'DaThanhToan') {
                    $soHoaDonDaThu++;
                    $doanhThuDaThu    += $tongGoc;
                    $doanhThuBhyt     += $bhytTra;
                    $doanhThuBenhNhan += $bnTra;

                    $isDot1 = str_starts_with($loaiHd, 'Dot1');
                    if ($isDot1) {
                        $soHdDot1++;
                        $doanhThuDot1Cls += $tongGoc;
                    } else {
                        $soHdDot2++;
                        $doanhThuDot2KhamThuoc += $tongGoc;
                    }

                    $revenueByMethod[$methodKey] += $bnTra;
                    $revenueByMethodDetail[$methodKey]['count']++;
                    $revenueByMethodDetail[$methodKey]['tong_goc'] += $tongGoc;
                    $revenueByMethodDetail[$methodKey]['bhyt_tra'] += $bhytTra;
                    $revenueByMethodDetail[$methodKey]['bn_tra']   += $bnTra;

                    // Phân bổ chi tiết nhóm nguồn thu từ CHI_TIET_HOA_DON
                    $nvHs   = ($hs && !empty($hs->ma_nhan_vien)) ? $nvList->get($hs->ma_nhan_vien) : null;
                    $maKhoa = $nvHs->ma_khoa ?? null;
                    $khoaObj = $maKhoa ? $khoaList->get($maKhoa) : null;

                    $items = $cthdByHdId->get($hd->ma_hoa_don, collect([]));
                    if ($items->isNotEmpty()) {
                        $sumItems = 0.0;
                        foreach ($items as $it) {
                            $amt = (float) ($it->thanh_tien ?? ((float) ($it->so_luong ?? 1) * (float) ($it->don_gia ?? 0)));
                            if ($amt <= 0) continue;
                            $sumItems += $amt;

                            $loaiHm = mb_strtolower((string) ($it->loai_hang_muc ?? ''), 'UTF-8');
                            $tenHm  = mb_strtolower((string) ($it->ten_hang_muc ?? ''), 'UTF-8');

                            if (
                                str_contains($loaiHm, 'cls')
                                || str_contains($loaiHm, 'canlamsang')
                                || str_contains($tenHm, 'x-quang')
                                || str_contains($tenHm, 'siêu âm')
                                || str_contains($tenHm, 'xét nghiệm')
                                || str_contains($tenHm, 'cộng hưởng từ')
                                || str_contains($tenHm, 'mri')
                                || str_contains($tenHm, 'ct ')
                                || str_contains($tenHm, 'nội soi')
                                || str_contains($tenHm, 'điện tâm đồ')
                            ) {
                                $revenueByService['can_lam_sang'] += $amt;
                            } elseif (
                                str_contains($loaiHm, 'thuoc')
                                || str_contains($loaiHm, 'duoc')
                                || str_contains($tenHm, 'thuốc')
                            ) {
                                $revenueByService['thuoc_xuat_kho'] += $amt;
                            } elseif (
                                str_contains($loaiHm, 'kham')
                                || str_contains($tenHm, 'khám')
                            ) {
                                $revenueByService['kham_lam_sang'] += $amt;
                            } else {
                                if ($isDot1) {
                                    $revenueByService['can_lam_sang'] += $amt;
                                } else {
                                    $revenueByService['khac'] += $amt;
                                }
                            }
                        }

                        $diff = $tongGoc - $sumItems;
                        if (abs($diff) > 1) {
                            if ($isDot1) {
                                $revenueByService['can_lam_sang'] += $diff;
                            } else {
                                $revenueByService['kham_lam_sang'] += $diff;
                            }
                        }
                    } else {
                        if ($isDot1) {
                            $revenueByService['can_lam_sang'] += $tongGoc;
                        } else {
                            $giaKhamKhoa = (float) ($khoaObj->gia_kham ?? 0);
                            if ($giaKhamKhoa > 0 && $tongGoc > $giaKhamKhoa) {
                                $revenueByService['kham_lam_sang']  += $giaKhamKhoa;
                                $revenueByService['thuoc_xuat_kho'] += ($tongGoc - $giaKhamKhoa);
                            } else {
                                $revenueByService['kham_lam_sang'] += $tongGoc;
                            }
                        }
                    }

                    $ymd = substr((string) $hdDate, 0, 10);
                    $bucketKey = $period === 'all'
                        ? $ensureAllBucket($ymd)
                        : ($period === 'year' ? substr($ymd, 0, 7) : $ymd);
                    if ($bucketKey && isset($timelineBuckets[$bucketKey])) {
                        $timelineBuckets[$bucketKey]['doanh_thu']      += $tongGoc;
                        $timelineBuckets[$bucketKey]['doanh_thu_bhyt'] += $bhytTra;
                        $timelineBuckets[$bucketKey]['doanh_thu_bn']   += $bnTra;
                    }

                    if ($maKhoa && isset($deptStats[$maKhoa])) {
                        $deptStats[$maKhoa]['doanh_thu']      += $tongGoc;
                        $deptStats[$maKhoa]['doanh_thu_bhyt'] += $bhytTra;
                        $deptStats[$maKhoa]['doanh_thu_bn']   += $bnTra;
                    }

                    $bnObj = ($hs && !empty($hs->ma_benh_nhan)) ? $bnList->get($hs->ma_benh_nhan) : null;
                    $ndBn  = ($bnObj && !empty($bnObj->ma_nguoi_dung)) ? $ndList->get($bnObj->ma_nguoi_dung) : null;

                    $paidInvoicesDetail[] = [
                        'ma_hoa_don'             => $hd->ma_hoa_don,
                        'ma_ho_so_kham'          => $hd->ma_ho_so_kham ?? '-',
                        'ten_benh_nhan'          => $ndBn->ho_ten ?? ($bnObj->ho_ten ?? 'Bệnh nhân'),
                        'so_the_bhyt'            => $bnObj->so_the_bhyt ?? '',
                        'ten_khoa'               => $khoaObj->ten_khoa ?? 'Khoa Khám Bệnh',
                        'loai_hoa_don'           => $loaiHd,
                        'phuong_thuc_thanh_toan' => $pttt,
                        'tong_tien_goc'          => $tongGoc,
                        'tien_bhyt_chi_tra'      => $bhytTra,
                        'tien_benh_nhan_tra'     => $bnTra,
                        'thoi_gian_thu'          => $hd->thoi_gian_thu ?? $hdDate,
                    ];
                } else {
                    $soHoaDonChuaThu++;
                    $doanhThuChuaThu += $tongGoc;
                    $chuaThuBhyt     += $bhytTra;
                    $chuaThuBenhNhan += $bnTra;
                    if (str_starts_with($loaiHd, 'Dot1') && !empty($hd->ma_ho_so_kham)) {
                        $unpaidDot1HsSet[(string) $hd->ma_ho_so_kham] = true;
                    }
                }
            }

            // Sắp xếp danh sách hóa đơn đã thu theo thời gian thu mới nhất -> cũ nhất
            usort($paidInvoicesDetail, function ($a, $b) {
                return strcmp((string) ($b['thoi_gian_thu'] ?? ''), (string) ($a['thoi_gian_thu'] ?? ''));
            });

            // 4. Thuốc được sử dụng nhiều nhất
            $medStats = [];
            $tongDonThuocSet = [];
            $tongSoLuongThuoc = 0;
            $tongGiaTriThuoc = 0.0;

            foreach ($ctdtAll as $ct) {
                $dt = !empty($ct->ma_don_thuoc) ? $dtAll->get($ct->ma_don_thuoc) : null;
                $hs = ($dt && !empty($dt->ma_ho_so_kham)) ? $hsById->get($dt->ma_ho_so_kham) : null;
                $dtDate = ($dt->thoi_gian_ke_don ?? null) ?: ($hs->thoi_gian_tiep_nhan ?? null);
                if (!$inRange($dtDate)) continue;

                $maThuoc = (string) ($ct->ma_thuoc ?? '');
                if ($maThuoc === '') continue;

                $qty = (int) ($ct->so_luong ?? 0);
                $price = (float) ($ct->don_gia_luc_ke ?? 0);
                $thuocInfo = $thuocById->get($maThuoc);
                $isBuyOutside = ($ct->don_gia_luc_ke !== null && (float) $ct->don_gia_luc_ke <= 0)
                    || str_contains(mb_strtolower((string) ($ct->lieu_dung_huong_dan ?? ''), 'UTF-8'), 'mua ngoài');

                if (!$isBuyOutside && $price <= 0 && $thuocInfo) {
                    $price = (float) ($thuocInfo->don_gia_thuoc ?? 0);
                }
                $lineTotal = $isBuyOutside ? 0 : ($qty * $price);

                $tongDonThuocSet[(string) $ct->ma_don_thuoc] = true;
                $tongSoLuongThuoc += $qty;
                $tongGiaTriThuoc  += $lineTotal;

                if (!isset($medStats[$maThuoc])) {
                    $medStats[$maThuoc] = [
                        'ma_thuoc'      => $maThuoc,
                        'ten_thuoc'     => $thuocInfo->ten_thuoc ?? $maThuoc,
                        'hoat_chat'     => $thuocInfo->hoat_chat ?? '-',
                        'don_vi_tinh'   => $thuocInfo->don_vi_tinh ?? 'Viên',
                        'ton_kho'       => (int) ($thuocInfo->so_luong_ton_kho ?? 0),
                        'so_don_ke'     => 0,
                        'tong_so_luong' => 0,
                        'tong_gia_tri'  => 0.0,
                    ];
                }
                $medStats[$maThuoc]['so_don_ke']++;
                $medStats[$maThuoc]['tong_so_luong'] += $qty;
                $medStats[$maThuoc]['tong_gia_tri']  += $lineTotal;
            }

            // 5. Dịch vụ Cận lâm sàng được chỉ định nhiều nhất + tính khoản CLS chưa nộp phí (chưa lên hóa đơn)
            $clsStats = [];
            $tongLuotCls = 0;
            $soClsChuaNop = 0;
            $clsChuaNopTong = 0.0;
            $clsChuaNopBhyt = 0.0;
            $clsChuaNopBn   = 0.0;

            foreach ($cdClsAll as $cd) {
                $hs = !empty($cd->ma_ho_so_kham) ? $hsById->get($cd->ma_ho_so_kham) : null;
                $cdDate = ($cd->thoi_gian_co_ket_qua ?? null) ?: ($hs->thoi_gian_tiep_nhan ?? null);
                if (!$inRange($cdDate)) continue;

                $maDv = (string) ($cd->ma_dich_vu_cls ?? '');
                if ($maDv === '') continue;

                $tongLuotCls++;
                $dm = $dmClsById->get($maDv);
                $price = (float) ($dm->don_gia_cls ?? 0);

                if (
                    ($cd->trang_thai_nop_tien ?? '') === 'ChuaNop'
                    && empty($unpaidDot1HsSet[(string) ($cd->ma_ho_so_kham ?? '')])
                ) {
                    $bnObj = ($hs && !empty($hs->ma_benh_nhan)) ? $bnList->get($hs->ma_benh_nhan) : null;
                    $hasBhyt = !empty($bnObj->so_the_bhyt);
                    $bhytEst = $hasBhyt ? round($price * 0.8) : 0.0;
                    $bnEst   = $price - $bhytEst;

                    $soClsChuaNop++;
                    $clsChuaNopTong += $price;
                    $clsChuaNopBhyt += $bhytEst;
                    $clsChuaNopBn   += $bnEst;
                }

                if (!isset($clsStats[$maDv])) {
                    $clsStats[$maDv] = [
                        'ma_dich_vu_cls'  => $maDv,
                        'ten_dich_vu_cls' => $dm->ten_dich_vu_cls ?? $maDv,
                        'don_gia'         => $price,
                        'so_luot'         => 0,
                        'tong_gia_tri'    => 0.0,
                    ];
                }
                $clsStats[$maDv]['so_luot']++;
                $clsStats[$maDv]['tong_gia_tri'] += $price;
            }

            $tongChuaThuGoc  = $doanhThuChuaThu + $clsChuaNopTong;
            $tongChuaThuBhyt = $chuaThuBhyt + $clsChuaNopBhyt;
            $tongChuaThuBn   = $chuaThuBenhNhan + $clsChuaNopBn;
            $tongPhatSinh    = $doanhThuDaThu + $tongChuaThuGoc;
            $tyLeThuHoi      = $tongPhatSinh > 0 ? round(($doanhThuDaThu / $tongPhatSinh) * 100, 1) : 100.0;
            $doanhThuBinhQuanHd = $soHoaDonDaThu > 0 ? round($doanhThuDaThu / $soHoaDonDaThu) : 0;

            // 6. Phiên tư vấn AI trong kỳ
            $tongPhienAi = 0;
            foreach ($aiChatAll as $pc) {
                if ($inRange($pc->thoi_gian_tao ?? null)) {
                    $tongPhienAi++;
                }
            }

            $departmentsNormalized = array_values(array_map(function ($d) {
                $d['so_benh_nhan'] = count($d['benh_nhan_set']);
                unset($d['benh_nhan_set']);
                return $d;
            }, $deptStats));

            $topDeptsByPatients = $departmentsNormalized;
            usort($topDeptsByPatients, function ($a, $b) {
                if ($b['so_luot_kham'] !== $a['so_luot_kham']) {
                    return $b['so_luot_kham'] <=> $a['so_luot_kham'];
                }
                return $b['so_benh_nhan'] <=> $a['so_benh_nhan'];
            });

            $topDeptsByBookings = $departmentsNormalized;
            usort($topDeptsByBookings, function ($a, $b) {
                if ($b['so_lich_hen'] !== $a['so_lich_hen']) {
                    return $b['so_lich_hen'] <=> $a['so_lich_hen'];
                }
                return $b['so_luot_kham'] <=> $a['so_luot_kham'];
            });

            $topMedicines = array_values($medStats);
            usort($topMedicines, function ($a, $b) {
                if ($b['tong_so_luong'] !== $a['tong_so_luong']) {
                    return $b['tong_so_luong'] <=> $a['tong_so_luong'];
                }
                return $b['so_don_ke'] <=> $a['so_don_ke'];
            });

            $topClsServices = array_values($clsStats);
            usort($topClsServices, fn($a, $b) => $b['so_luot'] <=> $a['so_luot']);

            $topDoctors = array_values($doctorStats);
            usort($topDoctors, fn($a, $b) => $b['so_luot_kham'] <=> $a['so_luot_kham']);

            ksort($timelineBuckets);

            return response()->json([
                'status' => 'success',
                'range'  => [
                    'period'     => $period,
                    'ref_date'   => $refDate->format('Y-m-d'),
                    'start_date' => $startDate,
                    'end_date'   => $endDate,
                    'label'      => $rangeLabel,
                ],
                'kpi' => [
                    'tong_doanh_thu_da_thu'     => $doanhThuDaThu,
                    'doanh_thu_chua_thu'        => $tongChuaThuGoc,
                    'doanh_thu_chua_thu_hd'     => $doanhThuChuaThu,
                    'doanh_thu_chua_thu_cls'    => $clsChuaNopTong,
                    'chua_thu_bhyt'             => $tongChuaThuBhyt,
                    'chua_thu_benh_nhan'        => $tongChuaThuBn,
                    'tong_phat_sinh'            => $tongPhatSinh,
                    'ty_le_thu_hoi'             => $tyLeThuHoi,
                    'doanh_thu_binh_quan_hd'    => $doanhThuBinhQuanHd,
                    'doanh_thu_bhyt'            => $doanhThuBhyt,
                    'doanh_thu_benh_nhan'       => $doanhThuBenhNhan,
                    'doanh_thu_dot1_cls'        => $doanhThuDot1Cls,
                    'doanh_thu_dot2_kham_thuoc' => $doanhThuDot2KhamThuoc,
                    'so_hd_dot1'                => $soHdDot1,
                    'so_hd_dot2'                => $soHdDot2,
                    'so_hoa_don_da_thu'         => $soHoaDonDaThu,
                    'so_hoa_don_chua_thu'       => $soHoaDonChuaThu,
                    'so_cls_chua_nop'           => $soClsChuaNop,
                    'tong_luot_kham'            => $tongLuotKham,
                    'so_benh_nhan_duy_nhat'     => count($uniquePatientsInPeriod),
                    'so_ca_hoan_tat'            => $soCaHoanTat,
                    'tong_lich_hen'             => $tongLichHen,
                    'lich_hen_da_tiep_nhan'     => $lhTiepNhan,
                    'lich_hen_da_huy'           => $lhDaHuy,
                    'lich_hen_cho_tiep_nhan'    => $lhChoTiepNhan,
                    'tong_don_thuoc'            => count($tongDonThuocSet),
                    'tong_so_luong_thuoc'       => $tongSoLuongThuoc,
                    'tong_gia_tri_thuoc'        => $tongGiaTriThuoc,
                    'tong_luot_cls'             => $tongLuotCls,
                    'tong_phien_ai'             => $tongPhienAi,
                ],
                'revenue_by_method'        => $revenueByMethod,
                'revenue_by_method_detail' => $revenueByMethodDetail,
                'revenue_by_service'       => $revenueByService,
                'paid_invoices'            => $paidInvoicesDetail,
                'timeline'                 => array_values($timelineBuckets),
                'top_departments_patients' => $topDeptsByPatients,
                'top_departments_bookings' => $topDeptsByBookings,
                'top_medicines'            => $topMedicines,
                'top_cls_services'         => $topClsServices,
                'top_doctors'              => array_slice($topDoctors, 0, 10),
                'highlights' => [
                    'top_patient_dept' => ($topDeptsByPatients[0]['so_luot_kham'] ?? 0) > 0 ? $topDeptsByPatients[0] : null,
                    'top_booking_dept' => ($topDeptsByBookings[0]['so_lich_hen'] ?? 0) > 0 ? $topDeptsByBookings[0] : null,
                    'top_medicine'     => $topMedicines[0] ?? null,
                    'top_cls'          => $topClsServices[0] ?? null,
                ],
            ], 200);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi tổng hợp thống kê MySQL: ' . $e->getMessage(),
            ], 500);
        }
    }

    /**
     * 2. THÊM / SỬA / KHÓA / XÓA NHÂN SỰ & TÀI KHOẢN
     */
    public function saveUser(Request $request)
    {
        DB::beginTransaction();
        try {
            $data = [
                'vneid'         => $request->filled('vneid') ? trim($request->vneid) : null,
                'ho_ten'        => trim($request->ho_ten),
                'email'         => trim($request->email),
                'so_dien_thoai' => trim($request->so_dien_thoai),
                'vai_tro'       => $request->vai_tro,
                'trang_thai'    => 'HoatDong',
            ];

            if ($request->filled('mat_khau')) {
                $data['mat_khau'] = Hash::make(trim($request->mat_khau));
            }

            $inputUserId = $request->filled('ma_nguoi_dung') ? trim((string) $request->ma_nguoi_dung) : '';
            $userExists = $inputUserId !== '' && DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $inputUserId)->exists();

            if ($userExists) {
                $userId = $inputUserId;
                DB::table('NGUOI_DUNG')
                    ->where('ma_nguoi_dung', $userId)
                    ->update($this->filterValidColumns('NGUOI_DUNG', $data));
                $msg = 'Đã cập nhật thông tin tài khoản #' . $userId . ' vào MySQL!';
            } else {
                if (!isset($data['mat_khau'])) {
                    $data['mat_khau'] = Hash::make('123456');
                }
                $userId = $inputUserId !== '' ? $inputUserId : $this->generateNextCode('NGUOI_DUNG', 'ma_nguoi_dung', 'ND', 3);
                $data['ma_nguoi_dung'] = $userId;
                DB::table('NGUOI_DUNG')->insert($this->filterValidColumns('NGUOI_DUNG', $data));
                $msg = 'Đã tạo tài khoản mới (#' . $userId . ') trong MySQL thành công!';
            }

            $inputSubCode = $request->filled('ma_nhan_vien')
                ? trim((string) $request->ma_nhan_vien)
                : ($request->filled('ma_benh_nhan') ? trim((string) $request->ma_benh_nhan) : '');

            if ($request->vai_tro === 'BenhNhan') {
                $existingBn = DB::table('BENH_NHAN')->where('ma_nguoi_dung', $userId)->first();
                if ($existingBn) {
                    $bnUpdate = $this->filterValidColumns('BENH_NHAN', [
                        'stk_ngan_hang' => $request->filled('stk_ngan_hang') ? trim($request->stk_ngan_hang) : ($existingBn->stk_ngan_hang ?? null)
                    ]);
                    if (!empty($bnUpdate)) {
                        DB::table('BENH_NHAN')->where('ma_nguoi_dung', $userId)->update($bnUpdate);
                    }
                } else {
                    $maBn = ($inputSubCode !== '' && !DB::table('BENH_NHAN')->where('ma_benh_nhan', $inputSubCode)->exists())
                        ? $inputSubCode
                        : $this->generateDateBasedCode('BENH_NHAN', 'ma_benh_nhan', 'BN');

                    DB::table('BENH_NHAN')->insert($this->filterValidColumns('BENH_NHAN', [
                        'ma_benh_nhan'     => $maBn,
                        'ma_nguoi_dung'    => $userId,
                        'ngay_sinh'        => '2000-01-01',
                        'gioi_tinh'        => 'Nam',
                        'noi_dang_ky_bhyt' => 'TTYT Phường Hải Châu',
                        'stk_ngan_hang'    => $request->filled('stk_ngan_hang') ? trim($request->stk_ngan_hang) : null
                    ]));
                }
            } else {
                $defaultKhoa = DB::table('KHOA')->value('ma_khoa') ?: 'KH001';
                $maKhoa = $request->filled('ma_khoa') ? trim((string) $request->ma_khoa) : $defaultKhoa;
                $chucVu = $request->filled('chuc_vu')
                    ? trim((string) $request->chuc_vu)
                    : ($request->vai_tro === 'QuanTri'
                        ? 'QuanTriVien'
                        : ($request->vai_tro === 'NVYT'
                            ? ($maKhoa === 'KH003' ? 'KTV_CLS' : 'DieuDuong')
                            : $request->vai_tro));

                $existingNv = DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $userId)->first();
                if ($existingNv) {
                    DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $userId)->update($this->filterValidColumns('NHAN_VIEN', [
                        'ma_khoa' => $maKhoa,
                        'chuc_vu' => $chucVu
                    ]));
                } else {
                    $maNv = ($inputSubCode !== '' && !DB::table('NHAN_VIEN')->where('ma_nhan_vien', $inputSubCode)->exists())
                        ? $inputSubCode
                        : $this->generateDateBasedCode('NHAN_VIEN', 'ma_nhan_vien', 'NV');

                    DB::table('NHAN_VIEN')->insert($this->filterValidColumns('NHAN_VIEN', [
                        'ma_nhan_vien' => $maNv,
                        'ma_nguoi_dung'=> $userId,
                        'ma_khoa'      => $maKhoa,
                        'chuc_vu'      => $chucVu,
                        'chuyen_mon'   => 'Cán bộ chuyên môn Y tế'
                    ]));
                }
            }

            DB::commit();
            return response()->json(['status' => 'success', 'message' => $msg]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi lưu tài khoản: ' . $e->getMessage()], 400);
        }
    }

    public function toggleUserStatus(Request $request)
    {
        $maNguoiDung = trim((string) $request->ma_nguoi_dung);
        $user = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $maNguoiDung)->first();
        if (!$user) return response()->json(['status' => 'error', 'message' => 'Không tìm thấy tài khoản!'], 404);

        $isLocked = ($user->trang_thai === 'DaKhoa' || $user->trang_thai === '0');
        $newStatus = $isLocked ? 'HoatDong' : 'DaKhoa';

        DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $user->ma_nguoi_dung)->update(['trang_thai' => $newStatus]);

        return response()->json([
            'status'  => 'success',
            'message' => $newStatus === 'HoatDong' ? 'Đã mở khóa tài khoản!' : 'Đã khóa tài khoản!'
        ]);
    }

    public function deleteUser($id)
    {
        $maNguoiDung = trim((string) $id);
        DB::beginTransaction();
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        try {
            DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $maNguoiDung)->delete();
            DB::table('BENH_NHAN')->where('ma_nguoi_dung', $maNguoiDung)->delete();
            DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $maNguoiDung)->delete();
            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::commit();
            return response()->json([
                'status'  => 'success',
                'message' => 'Đã xóa tài khoản #' . $maNguoiDung . ' khỏi MySQL!'
            ]);
        } catch (\Throwable $e) {
            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi khi xóa: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 3. QUẢN LÝ KHOA & PHÒNG CHỨC NĂNG
     */
    public function saveDepartment(Request $request)
    {
        $data = [
            'ten_khoa'         => trim($request->ten_khoa),
            'mo_ta_chuyen_mon' => trim((string) $request->mo_ta_chuyen_mon),
            'gia_kham'         => (float) $request->gia_kham,
        ];

        $inputCode = $request->filled('ma_khoa') ? trim((string) $request->ma_khoa) : '';
        $exists = $inputCode !== '' && DB::table('KHOA')->where('ma_khoa', $inputCode)->exists();

        if ($exists) {
            DB::table('KHOA')->where('ma_khoa', $inputCode)->update($this->filterValidColumns('KHOA', $data));
            $msg = 'Đã cập nhật Chuyên khoa #' . $inputCode . ' trong MySQL!';
        } else {
            $maKhoa = $inputCode !== '' ? $inputCode : $this->generateNextCode('KHOA', 'ma_khoa', 'KH', 3);
            $data['ma_khoa'] = $maKhoa;
            DB::table('KHOA')->insert($this->filterValidColumns('KHOA', $data));
            $msg = 'Đã thêm Chuyên khoa mới (#' . $maKhoa . ') vào MySQL!';
        }

        return response()->json(['status' => 'success', 'message' => $msg]);
    }

    public function deleteDepartment($id)
    {
        $maKhoa = trim((string) $id);
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        if (Schema::hasTable('KHOA_DICH_VU_CLS')) {
            DB::table('KHOA_DICH_VU_CLS')->where('ma_khoa', $maKhoa)->delete();
        }
        if (Schema::hasTable('KHOA_THUOC')) {
            DB::table('KHOA_THUOC')->where('ma_khoa', $maKhoa)->delete();
        }
        DB::table('KHOA')->where('ma_khoa', $maKhoa)->delete();
        DB::statement("SET FOREIGN_KEY_CHECKS = 1");
        return response()->json([
            'status'  => 'success',
            'message' => 'Đã xóa Chuyên khoa #' . $maKhoa . ' khỏi MySQL!'
        ]);
    }

    public function saveRoom(Request $request)
    {
        $defaultKhoa = DB::table('KHOA')->value('ma_khoa') ?: 'KH001';
        $data = [
            'ma_khoa'              => $request->filled('ma_khoa') ? trim((string) $request->ma_khoa) : $defaultKhoa,
            'so_phong'             => strtoupper(trim($request->so_phong)),
            'ten_phong'            => trim($request->ten_phong),
            'loai_phong'           => $request->loai_phong,
            'trang_thai_hoat_dong' => 'HoatDong',
        ];

        $inputCode = $request->filled('ma_phong') ? trim((string) $request->ma_phong) : '';
        $exists = $inputCode !== '' && DB::table('PHONG')->where('ma_phong', $inputCode)->exists();

        if ($exists) {
            DB::table('PHONG')->where('ma_phong', $inputCode)->update($this->filterValidColumns('PHONG', $data));
            $msg = 'Đã cập nhật Phòng chức năng #' . $inputCode . ' trong MySQL!';
        } else {
            $maPhong = $inputCode !== '' ? $inputCode : $this->generateNextCode('PHONG', 'ma_phong', 'PH', 3);
            $data['ma_phong'] = $maPhong;
            DB::table('PHONG')->insert($this->filterValidColumns('PHONG', $data));
            $msg = 'Đã thêm Phòng chức năng mới (#' . $maPhong . ') vào MySQL!';
        }

        return response()->json(['status' => 'success', 'message' => $msg]);
    }

    public function deleteRoom($id)
    {
        $maPhong = trim((string) $id);
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        DB::table('PHONG')->where('ma_phong', $maPhong)->delete();
        DB::statement("SET FOREIGN_KEY_CHECKS = 1");
        return response()->json([
            'status'  => 'success',
            'message' => 'Đã xóa Phòng chức năng #' . $maPhong . ' khỏi MySQL!'
        ]);
    }

    /**
     * 4. QUẢN LÝ DANH MỤC THUỐC & CẬN LÂM SÀNG
     */
    public function saveMedicine(Request $request)
    {
        $data = [
            'ten_thuoc'        => trim($request->ten_thuoc),
            'hoat_chat'        => trim((string) $request->hoat_chat),
            'don_vi_tinh'      => trim($request->don_vi_tinh),
            'don_gia_thuoc'    => (float) $request->don_gia_thuoc,
            'so_luong_ton_kho' => (int) $request->so_luong_ton_kho,
        ];

        $inputCode = $request->filled('ma_thuoc') ? trim((string) $request->ma_thuoc) : '';
        $exists = $inputCode !== '' && DB::table('DANH_MUC_THUOC')->where('ma_thuoc', $inputCode)->exists();

        if ($exists) {
            DB::table('DANH_MUC_THUOC')->where('ma_thuoc', $inputCode)->update($this->filterValidColumns('DANH_MUC_THUOC', $data));
            $msg = 'Đã cập nhật thuốc #' . $inputCode . ' trong MySQL!';
        } else {
            $maThuoc = $inputCode !== '' ? $inputCode : $this->generateNextCode('DANH_MUC_THUOC', 'ma_thuoc', 'TH', 3);
            $data['ma_thuoc'] = $maThuoc;
            DB::table('DANH_MUC_THUOC')->insert($this->filterValidColumns('DANH_MUC_THUOC', $data));
            $msg = 'Đã thêm thuốc mới (#' . $maThuoc . ') vào kho MySQL!';
        }

        return response()->json(['status' => 'success', 'message' => $msg]);
    }

    public function deleteMedicine($id)
    {
        $maThuoc = trim((string) $id);
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        if (Schema::hasTable('KHOA_THUOC')) {
            DB::table('KHOA_THUOC')->where('ma_thuoc', $maThuoc)->delete();
        }
        DB::table('DANH_MUC_THUOC')->where('ma_thuoc', $maThuoc)->delete();
        DB::statement("SET FOREIGN_KEY_CHECKS = 1");
        return response()->json([
            'status'  => 'success',
            'message' => 'Đã xóa thuốc #' . $maThuoc . ' khỏi kho MySQL!'
        ]);
    }

    public function saveClsService(Request $request)
    {
        $clsRoom = DB::table('PHONG')->where('so_phong', 'P201')->value('ma_phong')
            ?: (DB::table('PHONG')->value('ma_phong') ?: 'PH004');

        $data = [
            'ten_dich_vu_cls' => trim($request->ten_dich_vu_cls),
            'ma_phong'        => $request->filled('ma_phong') ? trim((string) $request->ma_phong) : $clsRoom,
            'don_gia_cls'     => (float) $request->don_gia_cls,
        ];

        $inputCode = $request->filled('ma_dich_vu_cls') ? trim((string) $request->ma_dich_vu_cls) : '';
        $exists = $inputCode !== '' && DB::table('DANH_MUC_CAN_LAM_SANG')->where('ma_dich_vu_cls', $inputCode)->exists();

        if ($exists) {
            DB::table('DANH_MUC_CAN_LAM_SANG')->where('ma_dich_vu_cls', $inputCode)->update($this->filterValidColumns('DANH_MUC_CAN_LAM_SANG', $data));
            $msg = 'Đã cập nhật dịch vụ Cận lâm sàng #' . $inputCode . ' trong MySQL!';
        } else {
            $maDv = $inputCode !== '' ? $inputCode : $this->generateNextCode('DANH_MUC_CAN_LAM_SANG', 'ma_dich_vu_cls', 'DVCLS', 3);
            $data['ma_dich_vu_cls'] = $maDv;
            DB::table('DANH_MUC_CAN_LAM_SANG')->insert($this->filterValidColumns('DANH_MUC_CAN_LAM_SANG', $data));
            $msg = 'Đã thêm dịch vụ Cận lâm sàng mới (#' . $maDv . ') vào MySQL!';
        }

        return response()->json(['status' => 'success', 'message' => $msg]);
    }

    public function deleteClsService($id)
    {
        $maDv = trim((string) $id);
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        if (Schema::hasTable('KHOA_DICH_VU_CLS')) {
            DB::table('KHOA_DICH_VU_CLS')->where('ma_dich_vu_cls', $maDv)->delete();
        }
        DB::table('DANH_MUC_CAN_LAM_SANG')->where('ma_dich_vu_cls', $maDv)->delete();
        DB::statement("SET FOREIGN_KEY_CHECKS = 1");
        return response()->json([
            'status'  => 'success',
            'message' => 'Đã xóa dịch vụ Cận lâm sàng #' . $maDv . ' khỏi MySQL!'
        ]);
    }

    /**
     * 5. PHÂN CÔNG LỊCH LÀM VIỆC MA TRẬN 3 CA (CHUẨN NGHỈ BÙ RA TRỰC) & XEM LỊCH
     */
    public function toggleSingleShift(Request $request)
    {
        $maNhanVien  = $this->resolveMaNhanVien($request->ma_nhan_vien);
        $ngayLamViec = trim((string) $request->ngay_lam_viec);
        $caTruc      = $this->normalizeShiftCode((string) $request->ca_truc);
        $maPhong     = trim((string) ($request->ma_phong ?: 'PH001'));

        if (!$maNhanVien || $ngayLamViec === '') {
            return response()->json(['status' => 'error', 'message' => 'Dữ liệu ca trực không hợp lệ!'], 400);
        }

        $existing = DB::table('LICH_LAM_VIEC')
            ->where('ma_nhan_vien', $maNhanVien)
            ->where('ngay_lam_viec', $ngayLamViec)
            ->where('ca_truc', $caTruc)
            ->first();

        if ($existing && !$request->force_update_room) {
            DB::statement("SET FOREIGN_KEY_CHECKS = 0");
            DB::table('LICH_LAM_VIEC')->where('ma_lich_lam', $existing->ma_lich_lam)->delete();
            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            return response()->json(['status' => 'success', 'action' => 'removed']);
        } elseif ($existing && $request->force_update_room) {
            DB::table('LICH_LAM_VIEC')
                ->where('ma_lich_lam', $existing->ma_lich_lam)
                ->update(['ma_phong' => $maPhong]);
            return response()->json(['status' => 'success', 'action' => 'updated_room', 'ma_lich_lam' => $existing->ma_lich_lam]);
        }

        $prevDay = Carbon::parse($ngayLamViec)->subDay()->format('Y-m-d');
        $nextDay = Carbon::parse($ngayLamViec)->addDay()->format('Y-m-d');

        $workedNightYesterday = DB::table('LICH_LAM_VIEC')
            ->where('ma_nhan_vien', $maNhanVien)
            ->where('ngay_lam_viec', $prevDay)
            ->where('ca_truc', 'Dem')
            ->exists();

        if ($workedNightYesterday) {
            return response()->json([
                'status'  => 'error',
                'message' => "Không thể xếp ca ngày {$ngayLamViec}! Nhân sự #{$maNhanVien} vừa trực Ca Đêm ngày {$prevDay} nên bắt buộc nghỉ bù ra trực."
            ], 400);
        }

        if (in_array($caTruc, ['Sang', 'Chieu'], true)) {
            $hasNightToday = DB::table('LICH_LAM_VIEC')
                ->where('ma_nhan_vien', $maNhanVien)
                ->where('ngay_lam_viec', $ngayLamViec)
                ->where('ca_truc', 'Dem')
                ->exists();

            if ($hasNightToday) {
                return response()->json([
                    'status'  => 'error',
                    'message' => "Không thể xếp Ca Sáng/Chiều cùng ngày với Ca Đêm ({$ngayLamViec}) cho nhân sự #{$maNhanVien}!"
                ], 400);
            }
        } else {
            $hasDayToday = DB::table('LICH_LAM_VIEC')
                ->where('ma_nhan_vien', $maNhanVien)
                ->where('ngay_lam_viec', $ngayLamViec)
                ->whereIn('ca_truc', ['Sang', 'Chieu'])
                ->exists();

            if ($hasDayToday) {
                return response()->json([
                    'status'  => 'error',
                    'message' => "Nhân sự #{$maNhanVien} đã có ca Sáng/Chiều ngày {$ngayLamViec}. Hãy tắt ca ngày trước khi xếp Trực Đêm!"
                ], 400);
            }

            $hasAnyTomorrow = DB::table('LICH_LAM_VIEC')
                ->where('ma_nhan_vien', $maNhanVien)
                ->where('ngay_lam_viec', $nextDay)
                ->exists();

            if ($hasAnyTomorrow) {
                return response()->json([
                    'status'  => 'error',
                    'message' => "Nhân sự #{$maNhanVien} đang có lịch làm việc ngày {$nextDay}. Hãy tắt lịch ngày {$nextDay} để đảm bảo nghỉ bù sau khi trực Đêm!"
                ], 400);
            }
        }

        $maLichLam = $this->generateNextCode('LICH_LAM_VIEC', 'ma_lich_lam', 'LLV', 3);
        DB::table('LICH_LAM_VIEC')->insert($this->filterValidColumns('LICH_LAM_VIEC', [
            'ma_lich_lam'        => $maLichLam,
            'ma_nhan_vien'       => $maNhanVien,
            'ma_phong'           => $maPhong,
            'ngay_lam_viec'      => $ngayLamViec,
            'ca_truc'            => $caTruc,
            'so_luong_bn_toi_da' => $caTruc === 'Sang' ? 35 : ($caTruc === 'Chieu' ? 30 : 25)
        ]));
        return response()->json(['status' => 'success', 'action' => 'added', 'ma_lich_lam' => $maLichLam]);
    }

    public function bulkAssignWeek(Request $request)
    {
        $staffUserIds = $request->staff_ids;
        $weekDates    = $request->week_dates;
        $pattern      = trim((string) $request->pattern);
        $staffRooms   = $request->staff_rooms ?? [];

        if (!is_array($staffUserIds) || empty($staffUserIds) || !is_array($weekDates)) {
            return response()->json(['status' => 'error', 'message' => 'Dữ liệu phân ca hàng loạt không hợp lệ!'], 400);
        }

        DB::beginTransaction();
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        try {
            $nvIds = [];
            $nvRoomMap = [];
            foreach ($staffUserIds as $uid) {
                $uidStr = trim((string) $uid);
                $nvId = $this->resolveMaNhanVien($uidStr, null);
                if ($nvId) {
                    $nvIds[] = $nvId;
                    $nvRoomMap[$nvId] = trim((string) ($staffRooms[$uidStr] ?? $staffRooms[$nvId] ?? 'PH001'));
                }
            }

            if (empty($nvIds)) {
                DB::statement("SET FOREIGN_KEY_CHECKS = 1");
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy mã nhân sự hợp lệ!'], 400);
            }

            if ($pattern === 'UPDATE_ROOM_ONLY') {
                foreach ($nvIds as $nvId) {
                    DB::table('LICH_LAM_VIEC')
                        ->where('ma_nhan_vien', $nvId)
                        ->whereIn('ngay_lam_viec', $weekDates)
                        ->update(['ma_phong' => $nvRoomMap[$nvId] ?? 'PH001']);
                }
                DB::statement("SET FOREIGN_KEY_CHECKS = 1");
                DB::commit();
                return response()->json(['status' => 'success', 'message' => 'Đã cập nhật phòng trực cho tuần đang chọn!']);
            }

            DB::table('LICH_LAM_VIEC')
                ->whereIn('ma_nhan_vien', $nvIds)
                ->whereIn('ngay_lam_viec', $weekDates)
                ->delete();

            $insertRows = [];
            if ($pattern !== 'CLEAR') {
                $nextSeq = $this->getMaxNumericSuffix('LICH_LAM_VIEC', 'ma_lich_lam');
                foreach ($nvIds as $nvIndex => $nvId) {
                    $roomId = $nvRoomMap[$nvId] ?? 'PH001';
                    $nightDay = $nvIndex % 7;
                    $restAfterNightDay = ($nightDay + 1) % 7;
                    $weeklyOffDay = ($nightDay + 4) % 7;

                    foreach ($weekDates as $dayIdx => $dateStr) {
                        $shiftsForDay = [];
                        if ($pattern === 'MORNING_T2_T7' && $dayIdx <= 5) {
                            $shiftsForDay = ['Sang'];
                        } elseif ($pattern === 'AFTERNOON_T2_T7' && $dayIdx <= 5) {
                            $shiftsForDay = ['Chieu'];
                        } elseif ($pattern === 'OFFICE_T2_T6' && $dayIdx <= 4) {
                            $shiftsForDay = ['Sang', 'Chieu'];
                        } elseif ($pattern === 'NIGHT_246' && in_array($dayIdx, [0, 2, 4], true)) {
                            $shiftsForDay = ['Dem'];
                        } elseif ($pattern === 'NIGHT_357' && in_array($dayIdx, [1, 3, 5], true)) {
                            $shiftsForDay = ['Dem'];
                        } elseif ($pattern === 'FULL_ROTATION') {
                            if ($dayIdx === $nightDay) {
                                $shiftsForDay = ['Dem'];
                            } elseif ($dayIdx === $restAfterNightDay || $dayIdx === $weeklyOffDay) {
                                $shiftsForDay = [];
                            } else {
                                $shiftsForDay = ['Sang', 'Chieu'];
                            }
                        }

                        foreach ($shiftsForDay as $sh) {
                            $nextSeq++;
                            $insertRows[] = [
                                'ma_lich_lam'        => 'LLV' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                                'ma_nhan_vien'       => $nvId,
                                'ma_phong'           => $roomId,
                                'ngay_lam_viec'      => $dateStr,
                                'ca_truc'            => $sh,
                                'so_luong_bn_toi_da' => $sh === 'Sang' ? 35 : ($sh === 'Chieu' ? 30 : 25)
                            ];
                        }
                    }
                }

                foreach (array_chunk($insertRows, 200) as $chunk) {
                    DB::table('LICH_LAM_VIEC')->insert($chunk);
                }
            }

            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::commit();
            return response()->json([
                'status'  => 'success',
                'message' => 'Đã áp dụng phân ca hàng loạt hợp lý (' . count($insertRows) . ' ca trực, đảm bảo nghỉ bù sau ca Đêm)!'
            ]);
        } catch (\Throwable $e) {
            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 400);
        }
    }

    public function autoGenerateWeek(Request $request)
    {
        $weekDates = $request->week_dates;
        if (!is_array($weekDates) || count($weekDates) < 7) {
            return response()->json(['status' => 'error', 'message' => 'Thiếu danh sách 7 ngày trong tuần!'], 400);
        }

        DB::beginTransaction();
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        try {
            $allRooms = DB::table('PHONG')->get();
            $allNv = DB::table('NHAN_VIEN as nv')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->whereIn('nd.vai_tro', ['BacSi', 'NVYT', 'KeToan', 'DuocSi'])
                ->where('nd.trang_thai', '!=', 'DaKhoa')
                ->orderBy('nv.ma_nhan_vien', 'asc')
                ->select('nv.*', 'nd.vai_tro')
                ->get();

            $prevSunday = Carbon::parse($weekDates[0])->subDay()->format('Y-m-d');
            $workedNightPrevSunday = DB::table('LICH_LAM_VIEC')
                ->where('ngay_lam_viec', $prevSunday)
                ->where('ca_truc', 'Dem')
                ->pluck('ma_nhan_vien')
                ->flip()
                ->all();

            DB::table('LICH_LAM_VIEC')->whereIn('ngay_lam_viec', $weekDates)->delete();

            $groups = [
                'BacSi'     => [],
                'TiepDon'   => [],
                'DieuDuong' => [],
                'KTV'       => [],
                'DuocSi'    => [],
                'KeToan'    => [],
            ];
            $roomByNv = [];
            foreach ($allNv as $nv) {
                $g = $this->classifyStaffGroup($nv);
                $groups[$g][] = $nv;
                $roomByNv[$nv->ma_nhan_vien] = $this->resolveDefaultRoomForStaff($nv, $allRooms);
            }

            $nextSeq = $this->getMaxNumericSuffix('LICH_LAM_VIEC', 'ma_lich_lam');
            $insertRows = [];

            foreach ($groups as $groupName => $members) {
                $totalMembers = count($members);
                if ($totalMembers === 0) continue;

                if ($groupName === 'BacSi') {
                    $nightQuota = min(4, max(1, intdiv($totalMembers, 5)));
                } elseif (in_array($groupName, ['TiepDon', 'DieuDuong', 'KTV'], true)) {
                    $nightQuota = ($totalMembers >= 4) ? min(2, intdiv($totalMembers, 4)) : (($totalMembers >= 3) ? 1 : 0);
                } else {
                    $nightQuota = ($totalMembers >= 3) ? 1 : 0;
                }

                $dayState = [];
                $nightCount = [];
                $workDays = [];
                $memberOrder = [];

                foreach ($members as $idx => $nv) {
                    $id = $nv->ma_nhan_vien;
                    $memberOrder[$id] = $idx;
                    $nightCount[$id] = 0;
                    $workDays[$id] = 0;
                    $dayState[$id] = array_fill(0, 7, 'FREE');
                    if (isset($workedNightPrevSunday[$id])) {
                        $dayState[$id][0] = 'REST_AFTER_NIGHT';
                    }
                }

                for ($dayIdx = 0; $dayIdx < 7; $dayIdx++) {
                    if ($nightQuota <= 0) break;

                    $candidates = [];
                    foreach ($members as $nv) {
                        $id = $nv->ma_nhan_vien;
                        if ($dayState[$id][$dayIdx] !== 'FREE') continue;
                        if ($dayIdx > 0 && $dayState[$id][$dayIdx - 1] === 'NIGHT') continue;
                        $candidates[] = $id;
                    }

                    usort($candidates, function ($a, $b) use ($nightCount, $dayState, $dayIdx, $memberOrder) {
                        if ($nightCount[$a] !== $nightCount[$b]) {
                            return $nightCount[$a] <=> $nightCount[$b];
                        }
                        $recentA = ($dayIdx >= 2 && $dayState[$a][$dayIdx - 2] === 'NIGHT') ? 1 : 0;
                        $recentB = ($dayIdx >= 2 && $dayState[$b][$dayIdx - 2] === 'NIGHT') ? 1 : 0;
                        if ($recentA !== $recentB) {
                            return $recentA <=> $recentB;
                        }
                        return (($memberOrder[$a] + $dayIdx) % 97) <=> (($memberOrder[$b] + $dayIdx) % 97);
                    });

                    $picked = array_slice($candidates, 0, $nightQuota);
                    foreach ($picked as $id) {
                        $dayState[$id][$dayIdx] = 'NIGHT';
                        $nightCount[$id]++;
                        $workDays[$id]++;

                        if ($dayIdx + 1 < 7) {
                            $dayState[$id][$dayIdx + 1] = 'REST_AFTER_NIGHT';
                        }

                        $nextSeq++;
                        $insertRows[] = [
                            'ma_lich_lam'        => 'LLV' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                            'ma_nhan_vien'       => $id,
                            'ma_phong'           => $roomByNv[$id],
                            'ngay_lam_viec'      => $weekDates[$dayIdx],
                            'ca_truc'            => 'Dem',
                            'so_luong_bn_toi_da' => 25
                        ];
                    }
                }

                for ($dayIdx = 0; $dayIdx < 7; $dayIdx++) {
                    $freeMembers = [];
                    foreach ($members as $nv) {
                        $id = $nv->ma_nhan_vien;
                        if ($dayState[$id][$dayIdx] === 'FREE') {
                            $freeMembers[] = $id;
                        }
                    }

                    if (empty($freeMembers)) continue;

                    usort($freeMembers, function ($a, $b) use ($workDays, $memberOrder, $dayIdx) {
                        if ($workDays[$a] !== $workDays[$b]) {
                            return $workDays[$a] <=> $workDays[$b];
                        }
                        return (($memberOrder[$a] + $dayIdx) % 97) <=> (($memberOrder[$b] + $dayIdx) % 97);
                    });

                    if ($dayIdx <= 4) {
                        $underCap = array_values(array_filter($freeMembers, fn($id) => $workDays[$id] < 5));
                        $targetDayCount = max(min(2, count($freeMembers)), (int) ceil(count($freeMembers) * 0.8));
                        $chosenDay = array_slice(count($underCap) >= min(2, count($freeMembers)) ? $underCap : $freeMembers, 0, $targetDayCount);
                    } elseif ($dayIdx === 5) {
                        $underCap = array_values(array_filter($freeMembers, fn($id) => $workDays[$id] < 5));
                        $pool = count($underCap) > 0 ? $underCap : $freeMembers;
                        $targetDayCount = max(1, (int) ceil($totalMembers * 0.45));
                        $chosenDay = array_slice($pool, 0, min($targetDayCount, count($pool)));
                    } else {
                        $underCap = array_values(array_filter($freeMembers, fn($id) => $workDays[$id] < 5));
                        $pool = count($underCap) > 0 ? $underCap : $freeMembers;
                        $targetDayCount = max(1, (int) ceil($totalMembers * 0.3));
                        $chosenDay = array_slice($pool, 0, min($targetDayCount, count($pool)));
                    }

                    foreach ($chosenDay as $id) {
                        $dayState[$id][$dayIdx] = 'DAY';
                        $workDays[$id]++;

                        $nextSeq++;
                        $insertRows[] = [
                            'ma_lich_lam'        => 'LLV' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                            'ma_nhan_vien'       => $id,
                            'ma_phong'           => $roomByNv[$id],
                            'ngay_lam_viec'      => $weekDates[$dayIdx],
                            'ca_truc'            => 'Sang',
                            'so_luong_bn_toi_da' => 35
                        ];

                        $needAfternoon = ($dayIdx <= 5) || (($memberOrder[$id] % 2) === 0);
                        if ($needAfternoon) {
                            $nextSeq++;
                            $insertRows[] = [
                                'ma_lich_lam'        => 'LLV' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                                'ma_nhan_vien'       => $id,
                                'ma_phong'           => $roomByNv[$id],
                                'ngay_lam_viec'      => $weekDates[$dayIdx],
                                'ca_truc'            => 'Chieu',
                                'so_luong_bn_toi_da' => 30
                            ];
                        }
                    }
                }
            }

            foreach (array_chunk($insertRows, 250) as $chunk) {
                DB::table('LICH_LAM_VIEC')->insert($chunk);
            }

            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::commit();

            return response()->json([
                'status'  => 'success',
                'message' => 'Đã tự động xếp lịch chuẩn y tế cho ' . count($allNv) . ' nhân sự thuộc 6 nhóm chuyên trách (' . count($insertRows) . ' ca trực). Đảm bảo nghỉ bù sau ca Đêm và không chồng ca ngày/đêm!'
            ]);
        } catch (\Throwable $e) {
            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 400);
        }
    }

    public function copyPreviousWeek(Request $request)
    {
        $targetDates = $request->week_dates;
        if (!is_array($targetDates) || empty($targetDates)) {
            return response()->json(['status' => 'error', 'message' => 'Thiếu danh sách ngày tuần đích!'], 400);
        }

        $prevDates = [];
        $dateMap = [];
        foreach ($targetDates as $dStr) {
            $prevStr = Carbon::parse($dStr)->subDays(7)->format('Y-m-d');
            $prevDates[] = $prevStr;
            $dateMap[$prevStr] = $dStr;
        }

        $prevSchedules = DB::table('LICH_LAM_VIEC')->whereIn('ngay_lam_viec', $prevDates)->get();
        if ($prevSchedules->isEmpty()) {
            return response()->json(['status' => 'error', 'message' => 'Tuần trước chưa có dữ liệu lịch trực!'], 400);
        }

        DB::beginTransaction();
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        try {
            DB::table('LICH_LAM_VIEC')->whereIn('ngay_lam_viec', $targetDates)->delete();
            $nextSeq = $this->getMaxNumericSuffix('LICH_LAM_VIEC', 'ma_lich_lam');

            $newRows = [];
            foreach ($prevSchedules as $ps) {
                $oldDate = substr((string) $ps->ngay_lam_viec, 0, 10);
                if (isset($dateMap[$oldDate])) {
                    $nextSeq++;
                    $newRows[] = [
                        'ma_lich_lam'        => 'LLV' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                        'ma_nhan_vien'       => $ps->ma_nhan_vien,
                        'ma_phong'           => $ps->ma_phong,
                        'ngay_lam_viec'      => $dateMap[$oldDate],
                        'ca_truc'            => $this->normalizeShiftCode((string) $ps->ca_truc),
                        'so_luong_bn_toi_da' => $ps->so_luong_bn_toi_da ?? 35
                    ];
                }
            }

            foreach (array_chunk($newRows, 250) as $chunk) {
                DB::table('LICH_LAM_VIEC')->insert($chunk);
            }

            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::commit();

            return response()->json([
                'status'  => 'success',
                'message' => 'Đã sao chép ' . count($newRows) . ' ca trực từ tuần trước!'
            ]);
        } catch (\Throwable $e) {
            DB::statement("SET FOREIGN_KEY_CHECKS = 1");
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 400);
        }
    }

    public function saveSchedule(Request $request)
    {
        $maNhanVien = $this->resolveMaNhanVien($request->ma_nhan_vien);
        $ngayLam    = trim((string) $request->ngay_lam_viec);
        $caTruc     = $this->normalizeShiftCode((string) $request->ca_truc);
        $maPhong    = trim((string) ($request->ma_phong ?: 'PH001'));

        if (!$maNhanVien || $ngayLam === '') {
            return response()->json(['status' => 'error', 'message' => 'Thiếu thông tin nhân sự hoặc ngày làm việc!'], 400);
        }

        $existing = DB::table('LICH_LAM_VIEC')
            ->where('ma_nhan_vien', $maNhanVien)
            ->where('ngay_lam_viec', $ngayLam)
            ->where('ca_truc', $caTruc)
            ->first();

        if ($existing) {
            DB::table('LICH_LAM_VIEC')
                ->where('ma_lich_lam', $existing->ma_lich_lam)
                ->update($this->filterValidColumns('LICH_LAM_VIEC', [
                    'ma_phong'           => $maPhong,
                    'so_luong_bn_toi_da' => (int) ($request->so_luong_bn_toi_da ?: 35)
                ]));
        } else {
            $maLichLam = $this->generateNextCode('LICH_LAM_VIEC', 'ma_lich_lam', 'LLV', 3);
            DB::table('LICH_LAM_VIEC')->insert($this->filterValidColumns('LICH_LAM_VIEC', [
                'ma_lich_lam'        => $maLichLam,
                'ma_nhan_vien'       => $maNhanVien,
                'ma_phong'           => $maPhong,
                'ngay_lam_viec'      => $ngayLam,
                'ca_truc'            => $caTruc,
                'so_luong_bn_toi_da' => (int) ($request->so_luong_bn_toi_da ?: 35)
            ]));
        }

        return response()->json(['status' => 'success', 'message' => 'Đã lưu phân công lịch trực vào MySQL!']);
    }

    public function deleteSchedule($id)
    {
        $maLichLam = trim((string) $id);
        DB::statement("SET FOREIGN_KEY_CHECKS = 0");
        DB::table('LICH_LAM_VIEC')->where('ma_lich_lam', $maLichLam)->delete();
        DB::statement("SET FOREIGN_KEY_CHECKS = 1");
        return response()->json(['status' => 'success', 'message' => 'Đã xóa ca trực #' . $maLichLam . ' khỏi MySQL!']);
    }

    /**
     * 6. PHÂN QUYỀN DỊCH VỤ CLS & THUỐC THEO CHUYÊN KHOA (KHOA_DICH_VU_CLS & KHOA_THUOC)
     */
    public function getDepartmentCatalogMapping()
    {
        try {
            $departments = DB::table('KHOA')->orderBy('ma_khoa', 'asc')->get();

            $clsServices = DB::table('DANH_MUC_CAN_LAM_SANG as dm')
                ->leftJoin('PHONG as p', 'dm.ma_phong', '=', 'p.ma_phong')
                ->orderBy('dm.ma_dich_vu_cls', 'asc')
                ->select('dm.*', 'p.so_phong', 'p.ten_phong')
                ->get();

            $medicines = DB::table('DANH_MUC_THUOC')
                ->orderBy('ma_thuoc', 'asc')
                ->get();

            $khoaClsMappings = Schema::hasTable('KHOA_DICH_VU_CLS')
                ? DB::table('KHOA_DICH_VU_CLS')->get()
                : collect([]);

            $khoaThuocMappings = Schema::hasTable('KHOA_THUOC')
                ? DB::table('KHOA_THUOC')->get()
                : collect([]);

            return response()->json([
                'status'              => 'success',
                'departments'         => $departments,
                'cls_services'        => $clsServices,
                'medicines'           => $medicines,
                'khoa_cls_mappings'   => $khoaClsMappings,
                'khoa_thuoc_mappings' => $khoaThuocMappings,
            ], 200);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi tải dữ liệu phân quyền Khoa - CLS & Thuốc: ' . $e->getMessage()
            ], 500);
        }
    }

    public function saveDepartmentClsMapping(Request $request)
    {
        $maKhoa = trim((string) $request->ma_khoa);
        $clsIds = is_array($request->cls_ids) ? $request->cls_ids : [];

        if ($maKhoa === '' || !DB::table('KHOA')->where('ma_khoa', $maKhoa)->exists()) {
            return response()->json(['status' => 'error', 'message' => 'Chuyên khoa không tồn tại!'], 404);
        }

        if (!Schema::hasTable('KHOA_DICH_VU_CLS')) {
            return response()->json(['status' => 'error', 'message' => 'Bảng KHOA_DICH_VU_CLS chưa được khởi tạo trong MySQL!'], 400);
        }

        $cleanIds = array_values(array_unique(array_filter(array_map(
            fn($id) => trim((string) $id),
            $clsIds
        ))));

        DB::beginTransaction();
        try {
            $existingIds = DB::table('KHOA_DICH_VU_CLS')
                ->where('ma_khoa', $maKhoa)
                ->pluck('ma_dich_vu_cls')
                ->all();

            $toDelete = array_values(array_diff($existingIds, $cleanIds));
            $toInsert = array_values(array_diff($cleanIds, $existingIds));

            if (!empty($toDelete)) {
                DB::table('KHOA_DICH_VU_CLS')
                    ->where('ma_khoa', $maKhoa)
                    ->whereIn('ma_dich_vu_cls', $toDelete)
                    ->delete();
            }

            if (!empty($toInsert)) {
                $nextSeq = $this->getMaxNumericSuffix('KHOA_DICH_VU_CLS', 'ma_khoa_cls');
                $rows = [];
                foreach ($toInsert as $dvId) {
                    $nextSeq++;
                    $rows[] = $this->filterValidColumns('KHOA_DICH_VU_CLS', [
                        'ma_khoa_cls'    => 'KCLS' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                        'ma_khoa'        => $maKhoa,
                        'ma_dich_vu_cls' => $dvId,
                    ]);
                }
                DB::table('KHOA_DICH_VU_CLS')->insert($rows);
            }

            DB::commit();

            $tenKhoa = DB::table('KHOA')->where('ma_khoa', $maKhoa)->value('ten_khoa') ?: $maKhoa;
            return response()->json([
                'status'  => 'success',
                'total'   => count($cleanIds),
                'message' => 'Đã cập nhật ' . count($cleanIds) . ' dịch vụ Cận lâm sàng cho ' . $tenKhoa . ' vào MySQL!'
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi lưu phân quyền CLS: ' . $e->getMessage()], 400);
        }
    }

    public function saveDepartmentMedicineMapping(Request $request)
    {
        $maKhoa = trim((string) $request->ma_khoa);
        $medicineIds = is_array($request->medicine_ids) ? $request->medicine_ids : [];

        if ($maKhoa === '' || !DB::table('KHOA')->where('ma_khoa', $maKhoa)->exists()) {
            return response()->json(['status' => 'error', 'message' => 'Chuyên khoa không tồn tại!'], 404);
        }

        if (!Schema::hasTable('KHOA_THUOC')) {
            return response()->json(['status' => 'error', 'message' => 'Bảng KHOA_THUOC chưa được khởi tạo trong MySQL!'], 400);
        }

        $cleanIds = array_values(array_unique(array_filter(array_map(
            fn($id) => trim((string) $id),
            $medicineIds
        ))));

        DB::beginTransaction();
        try {
            $existingIds = DB::table('KHOA_THUOC')
                ->where('ma_khoa', $maKhoa)
                ->pluck('ma_thuoc')
                ->all();

            $toDelete = array_values(array_diff($existingIds, $cleanIds));
            $toInsert = array_values(array_diff($cleanIds, $existingIds));

            if (!empty($toDelete)) {
                DB::table('KHOA_THUOC')
                    ->where('ma_khoa', $maKhoa)
                    ->whereIn('ma_thuoc', $toDelete)
                    ->delete();
            }

            if (!empty($toInsert)) {
                $nextSeq = $this->getMaxNumericSuffix('KHOA_THUOC', 'ma_khoa_thuoc');
                $rows = [];
                foreach ($toInsert as $medId) {
                    $nextSeq++;
                    $rows[] = $this->filterValidColumns('KHOA_THUOC', [
                        'ma_khoa_thuoc' => 'KTH' . str_pad((string) $nextSeq, 3, '0', STR_PAD_LEFT),
                        'ma_khoa'       => $maKhoa,
                        'ma_thuoc'      => $medId,
                    ]);
                }
                DB::table('KHOA_THUOC')->insert($rows);
            }

            DB::commit();

            $tenKhoa = DB::table('KHOA')->where('ma_khoa', $maKhoa)->value('ten_khoa') ?: $maKhoa;
            return response()->json([
                'status'  => 'success',
                'total'   => count($cleanIds),
                'message' => 'Đã cập nhật ' . count($cleanIds) . ' loại thuốc được phép kê cho ' . $tenKhoa . ' vào MySQL!'
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi lưu phân quyền Thuốc: ' . $e->getMessage()], 400);
        }
    }

    /**
     * API XEM LỊCH LÀM VIỆC CÁ NHÂN CHO NHÂN VIÊN Y TẾ, BÁC SĨ, KẾ TOÁN, DƯỢC SĨ
     */
    public function getStaffSchedules(string $idOrUserId)
    {
        try {
            $val = trim($idOrUserId);
            $staff = DB::table('NHAN_VIEN as nv')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                ->where('nv.ma_nhan_vien', $val)
                ->orWhere('nv.ma_nguoi_dung', $val)
                ->select(
                    'nv.ma_nhan_vien',
                    'nv.ma_nguoi_dung',
                    'nv.chuc_vu',
                    'nv.chuyen_mon',
                    'nd.ho_ten',
                    'nd.email',
                    'nd.vai_tro',
                    'k.ten_khoa'
                )
                ->first();

            if (!$staff) {
                return response()->json(['status' => 'success', 'staff' => null, 'schedules' => []], 200);
            }

            $schedules = DB::table('LICH_LAM_VIEC as llv')
                ->join('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
                ->leftJoin('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->where('llv.ma_nhan_vien', $staff->ma_nhan_vien)
                ->orderBy('llv.ngay_lam_viec', 'asc')
                ->orderByRaw("FIELD(llv.ca_truc, 'Sang', 'Chieu', 'Dem')")
                ->select('llv.*', 'p.so_phong', 'p.ten_phong', 'p.loai_phong', 'k.ten_khoa')
                ->get();

            $bookingCounts = DB::table('LICH_HEN_KHAM')
                ->where('trang_thai_hen', '!=', 'DaHuy')
                ->select('ma_lich_lam', DB::raw('COUNT(*) as total'))
                ->groupBy('ma_lich_lam')
                ->pluck('total', 'ma_lich_lam');

            foreach ($schedules as $s) {
                $s->so_lich_hen = (int) ($bookingCounts[$s->ma_lich_lam] ?? 0);
            }

            return response()->json([
                'status'    => 'success',
                'staff'     => $staff,
                'schedules' => $schedules
            ], 200);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * API DÙNG CHUNG CHO NVYT, BÁC SĨ, KẾ TOÁN, DƯỢC SĨ:
     * Trả về toàn bộ lịch trực tuần (LICH_LAM_VIEC) và danh sách nhân sự để hiển thị Bảng điều phối ca kíp
     */
    public function getWeeklyScheduleBoard()
    {
        try {
            $lichLamViecTuan = DB::table('LICH_LAM_VIEC as llv')
                ->join('NHAN_VIEN as nv', 'llv.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->join('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
                ->leftJoin('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->orderBy('llv.ngay_lam_viec', 'asc')
                ->orderByRaw("FIELD(llv.ca_truc, 'Sang', 'Chieu', 'Dem')")
                ->select(
                    'llv.*',
                    'nv.ma_nguoi_dung',
                    'nv.chuc_vu',
                    'nv.chuyen_mon',
                    'nd.ho_ten as ten_nhan_su',
                    'nd.vai_tro',
                    'nd.so_dien_thoai',
                    'nd.email',
                    'p.so_phong',
                    'p.ten_phong',
                    'p.loai_phong',
                    'k.ma_khoa',
                    'k.ten_khoa'
                )
                ->get();

            $danhSachNhanSu = DB::table('NHAN_VIEN as nv')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                ->whereIn('nd.vai_tro', ['BacSi', 'NVYT', 'KeToan', 'DuocSi'])
                ->where('nd.trang_thai', '!=', 'DaKhoa')
                ->orderBy('nv.ma_nhan_vien', 'asc')
                ->select(
                    'nv.ma_nhan_vien',
                    'nd.ma_nguoi_dung',
                    'nd.ho_ten',
                    'nd.vai_tro',
                    'nv.chuc_vu',
                    'nv.chuyen_mon',
                    'k.ma_khoa',
                    'k.ten_khoa'
                )
                ->get();

            return response()->json([
                'status'             => 'success',
                'lich_lam_viec_tuan' => $lichLamViecTuan,
                'danh_sach_nhan_su'  => $danhSachNhanSu
            ], 200);
        } catch (\Throwable $e) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi tải bảng điều phối lịch trực: ' . $e->getMessage()
            ], 500);
        }
    }
}