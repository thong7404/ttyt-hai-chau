<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Carbon\Carbon;

class StaffApiController extends Controller
{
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

    private function resolveMaNhanVien($idOrUserId, $default = 'NV26112002')
    {
        if (!$idOrUserId) {
            return DB::table('NHAN_VIEN')->value('ma_nhan_vien') ?: $default;
        }
        $val = trim((string) $idOrUserId);
        $byNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', $val)->value('ma_nhan_vien');
        if ($byNv) return $byNv;

        $byNd = DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $val)->value('ma_nhan_vien');
        if ($byNd) return $byNd;

        return DB::table('NHAN_VIEN')->value('ma_nhan_vien') ?: $default;
    }

    /**
     * Kiểm tra một bản ghi NGUOI_DUNG có phải là vỏ tài khoản vãng lai chưa kích hoạt web hay không
     */
    private function isWalkInPlaceholderUser($user): bool
    {
        if (!$user) return false;
        if (($user->vai_tro ?? '') !== 'BenhNhan') return false;

        $email = strtolower(trim((string) ($user->email ?? '')));
        $status = (string) ($user->trang_thai ?? '');

        if ($status === 'ChuaKichHoat') return true;
        if ($email === '' || str_ends_with($email, '@chuakichhoat.local')) return true;
        if (preg_match('/^bn_nd\d+@ttythaichau\.vn$/i', $email)) return true;

        return false;
    }

    /**
     * Trả về trạng thái hợp lệ cho vỏ tài khoản vãng lai (an toàn cả khi cột trang_thai là VARCHAR hoặc ENUM)
     */
    private function resolveWalkInStatusValue(): string
    {
        try {
            $col = DB::select("SHOW COLUMNS FROM NGUOI_DUNG LIKE 'trang_thai'");
            if (!empty($col)) {
                $type = strtolower((string) ($col[0]->Type ?? ''));
                if (str_starts_with($type, 'enum(') && !str_contains($type, 'chuakichhoat')) {
                    return 'HoatDong';
                }
            }
        } catch (\Throwable $e) {
        }
        return 'ChuaKichHoat';
    }

    /**
     * Xác định ngày và ca trực hiện tại theo giờ thực tế Việt Nam (Sang / Chieu / Dem)
     */
    private function getCurrentActiveShiftInfo(): array
    {
        $now = Carbon::now('Asia/Ho_Chi_Minh');
        $hm  = $now->format('H:i');

        if ($hm >= '07:00' && $hm < '11:30') {
            return [
                'ngay_lam_viec' => $now->format('Y-m-d'),
                'ca_truc'       => 'Sang',
                'ten_ca_truc'   => 'Ca Sáng (07:00 - 11:30)',
                'gio_hien_tai'  => $hm,
            ];
        }

        if ($hm >= '11:30' && $hm < '16:30') {
            return [
                'ngay_lam_viec' => $now->format('Y-m-d'),
                'ca_truc'       => 'Chieu',
                'ten_ca_truc'   => 'Ca Chiều (13:00 - 16:30)',
                'gio_hien_tai'  => $hm,
            ];
        }

        // Ca Đêm (16:30 hôm nay đến 07:00 sáng hôm sau)
        $shiftDate = ($hm < '07:00')
            ? $now->copy()->subDay()->format('Y-m-d')
            : $now->format('Y-m-d');

        return [
            'ngay_lam_viec' => $shiftDate,
            'ca_truc'       => 'Dem',
            'ten_ca_truc'   => 'Ca Đêm (16:30 - 07:00)',
            'gio_hien_tai'  => $hm,
        ];
    }

    /**
     * Lấy danh sách Bác sĩ và Phòng khám đang có lịch trực trong LICH_LAM_VIEC ở ca hiện tại
     */
    private function getActiveDutyDoctors(string $ngayLamViec, string $caTruc)
    {
        $shiftCodes = ($caTruc === 'Chieu') ? ['Chieu', 'Toi'] : [$caTruc];

        return DB::table('LICH_LAM_VIEC as llv')
            ->join('NHAN_VIEN as nv', 'llv.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
            ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
            ->join('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
            ->join('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
            ->whereDate('llv.ngay_lam_viec', $ngayLamViec)
            ->whereIn('llv.ca_truc', $shiftCodes)
            ->where(function ($q) {
                $q->where('nd.vai_tro', 'BacSi')
                  ->orWhere('nv.chuc_vu', 'BacSi');
            })
            ->where('nd.trang_thai', '!=', 'DaKhoa')
            ->where('p.loai_phong', 'PhongKhamBS')
            ->orderBy('p.so_phong', 'asc')
            ->orderBy('nd.ho_ten', 'asc')
            ->select(
                'llv.ma_lich_lam',
                'llv.ngay_lam_viec',
                'llv.ca_truc',
                'llv.ma_nhan_vien',
                'nv.ma_nguoi_dung',
                'llv.ma_phong',
                'llv.so_luong_bn_toi_da',
                'nd.ho_ten',
                'nv.chuyen_mon',
                'p.so_phong',
                'p.ten_phong',
                'k.ma_khoa',
                'k.ten_khoa',
                'k.gia_kham'
            )
            ->get()
            ->unique(fn ($row) => $row->ma_phong . '_' . $row->ma_nhan_vien)
            ->values();
    }

    /**
     * 1. ĐỒNG BỘ DỮ LIỆU CHO NHÂN VIÊN Y TẾ (GỒM LỊCH TRỰC CA HIỆN TẠI)
     */
    public function getDashboardData()
    {
        try {
            $lichHenCho = DB::table('LICH_HEN_KHAM as lh')
                ->join('BENH_NHAN as bn', 'lh.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->leftJoin('LICH_LAM_VIEC as llv', 'lh.ma_lich_lam', '=', 'llv.ma_lich_lam')
                ->leftJoin('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
                ->leftJoin('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('NHAN_VIEN as nv_bs', 'llv.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_bs', 'nv_bs.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
                ->orderByDesc('lh.ma_lich_hen')
                ->select(
                    'lh.*',
                    'bn.ngay_sinh',
                    'bn.gioi_tinh',
                    'bn.dia_chi',
                    'bn.so_the_bhyt',
                    'bn.han_the_bhyt',
                    'bn.noi_dang_ky_bhyt',
                    'bn.tien_su_di_ung_benh_nen',
                    'bn.stk_ngan_hang',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten',
                    'nd_bn.so_dien_thoai',
                    'p.ma_phong',
                    'p.so_phong',
                    'k.ma_khoa',
                    'k.ten_khoa',
                    'llv.ma_nhan_vien as ma_bac_si',
                    'nd_bs.ho_ten as ten_bac_si'
                )
                ->get();

            $danhSachKhoa = DB::table('KHOA')->orderBy('ma_khoa', 'asc')->get();

            $danhSachPhongKham = DB::table('PHONG as p')
                ->join('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->where('p.loai_phong', 'PhongKhamBS')
                ->orderBy('p.so_phong', 'asc')
                ->select('p.*', 'k.ten_khoa', 'k.gia_kham')
                ->get();

            $danhSachNhanSu = DB::table('NHAN_VIEN as nv')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv.ma_khoa', '=', 'k.ma_khoa')
                ->select(
                    'nv.ma_nhan_vien',
                    'nv.ma_khoa',
                    'nv.chuc_vu',
                    'nd.ma_nguoi_dung',
                    'nd.ho_ten',
                    'nd.vai_tro',
                    'k.ten_khoa'
                )
                ->get();

            $danhSachSinhHieu = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->leftJoin('NHAN_VIEN as nv_bs', 'hs.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_bs', 'nv_bs.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv_bs.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('PHONG as p', function ($join) {
                    $join->on('k.ma_khoa', '=', 'p.ma_khoa')->where('p.loai_phong', '=', 'PhongKhamBS');
                })
                ->leftJoin('CHI_SO_SINH_HIEU as sh', 'hs.ma_ho_so_kham', '=', 'sh.ma_ho_so_kham')
                ->orderBy('hs.so_thu_tu_kham', 'asc')
                ->select(
                    'hs.*',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten',
                    'nd_bn.so_dien_thoai',
                    'bn.ngay_sinh',
                    'bn.gioi_tinh',
                    'bn.so_the_bhyt',
                    'bn.tien_su_di_ung_benh_nen',
                    'bn.stk_ngan_hang',
                    'p.so_phong',
                    'p.ten_phong',
                    'k.ma_khoa',
                    'k.ten_khoa',
                    'nd_bs.ho_ten as ten_bac_si',
                    'sh.ma_sinh_hieu',
                    'sh.mach',
                    'sh.nhiet_do',
                    'sh.huyet_ap',
                    'sh.nhip_tho',
                    'sh.can_nang',
                    'sh.chieu_cao',
                    'sh.thoi_gian_do'
                )
                ->get()
                ->map(function ($row) {
                    $isWaiting = ($row->trang_thai_hang_doi === 'ChoSinhHieu' && empty($row->ma_sinh_hieu));
                    $row->trang_thai_do = $isWaiting ? 'ChoDo' : 'DaDo';
                    return $row;
                })
                ->values();

            $hangDoiSinhHieu = $danhSachSinhHieu->where('trang_thai_do', 'ChoDo')->values();

            $hangDoiCls = DB::table('CHI_DINH_CAN_LAM_SANG as cd')
                ->join('HO_SO_KHAM_BENH as hs', 'cd.ma_ho_so_kham', '=', 'hs.ma_ho_so_kham')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->join('DANH_MUC_CAN_LAM_SANG as dm', 'cd.ma_dich_vu_cls', '=', 'dm.ma_dich_vu_cls')
                ->leftJoin('NHAN_VIEN as nv_bs', 'hs.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
                ->leftJoin('KHOA as k', 'nv_bs.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('PHONG as p_bs', function ($join) {
                    $join->on('k.ma_khoa', '=', 'p_bs.ma_khoa')->where('p_bs.loai_phong', '=', 'PhongKhamBS');
                })
                ->orderByDesc('cd.ma_chi_dinh_cls')
                ->select(
                    'cd.*',
                    'dm.ten_dich_vu_cls',
                    'dm.don_gia_cls',
                    'hs.ma_benh_nhan',
                    'hs.so_thu_tu_kham',
                    'hs.thoi_gian_tiep_nhan',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten',
                    'p_bs.so_phong as phong_bac_si',
                    'p_bs.ten_phong as ten_phong_bac_si'
                )
                ->get();

            foreach ($hangDoiCls as $item) {
                $item->danh_sach_anh = DB::table('ANH_KET_QUA_CLS')
                    ->where('ma_chi_dinh_cls', $item->ma_chi_dinh_cls)
                    ->get();
            }

            // Lọc Phòng khám & Bác sĩ đang có lịch trực trong ca hiện tại từ bảng LICH_LAM_VIEC
            $caTrucHienTai = $this->getCurrentActiveShiftInfo();
            $lichTrucBacSiHienTai = $this->getActiveDutyDoctors(
                $caTrucHienTai['ngay_lam_viec'],
                $caTrucHienTai['ca_truc']
            );

            $phongKhamDangTruc = $lichTrucBacSiHienTai
                ->groupBy('ma_phong')
                ->map(function ($group) {
                    $first = $group->first();
                    return [
                        'ma_phong'       => $first->ma_phong,
                        'so_phong'       => $first->so_phong,
                        'ten_phong'      => $first->ten_phong,
                        'ma_khoa'        => $first->ma_khoa,
                        'ten_khoa'       => $first->ten_khoa,
                        'gia_kham'       => $first->gia_kham,
                        'so_bac_si_truc' => $group->count(),
                    ];
                })
                ->sortBy('so_phong')
                ->values();

            return response()->json([
                'status'                    => 'success',
                'ca_truc_hien_tai'          => $caTrucHienTai,
                'phong_kham_dang_truc'      => $phongKhamDangTruc,
                'lich_truc_bac_si_hien_tai' => $lichTrucBacSiHienTai,
                'lich_hen_cho'              => $lichHenCho,
                'danh_sach_khoa'            => $danhSachKhoa,
                'danh_sach_phong_kham'      => $danhSachPhongKham,
                'danh_sach_nhan_su'         => $danhSachNhanSu,
                'hang_doi_sinh_hieu'        => $hangDoiSinhHieu,
                'danh_sach_sinh_hieu'       => $danhSachSinhHieu,
                'hang_doi_cls'              => $hangDoiCls
            ]);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * 2. TIẾP NHẬN BỆNH NHÂN & CẤP SỐ THỨ TỰ KHÁM SÀNG LỌC
     * - Bắt buộc kiểm tra Phòng khám & Bác sĩ phải có lịch trực ca hiện tại trong LICH_LAM_VIEC.
     * - Tự động tra cứu hồ sơ cũ theo Mã BN -> VNeID -> Số thẻ BHYT -> SĐT để gom chung 1 mã bệnh nhân.
     * - Nếu là khách vãng lai chưa từng có tài khoản: tự tạo vỏ tài khoản (ChuaKichHoat) + mã BN + lưu bệnh án với ma_lich_hen = NULL.
     */
    public function receivePatient(Request $request)
    {
        // Kiểm tra lịch trực ca hiện tại trước khi ghi dữ liệu vào CSDL
        $maPhongKham  = trim((string) ($request->ma_phong_kham ?? $request->ma_phong ?? ''));
        $maBacSiInput = $request->filled('ma_bac_si') ? trim((string) $request->ma_bac_si) : '';

        $caTrucHienTai  = $this->getCurrentActiveShiftInfo();
        $activeDutyDocs = $this->getActiveDutyDoctors(
            $caTrucHienTai['ngay_lam_viec'],
            $caTrucHienTai['ca_truc']
        );

        if ($maPhongKham === '' || $activeDutyDocs->isEmpty()) {
            return response()->json([
                'status'  => 'error',
                'message' => "Hiện không có khoa/bác sĩ nào có lịch trực trong {$caTrucHienTai['ten_ca_truc']} (ngày {$caTrucHienTai['ngay_lam_viec']}). Vui lòng đợi ca sau hoặc ngày mai!"
            ], 400);
        }

        $docsInSelectedRoom = $activeDutyDocs->where('ma_phong', $maPhongKham)->values();
        if ($docsInSelectedRoom->isEmpty()) {
            return response()->json([
                'status'  => 'error',
                'message' => "Phòng/Khoa đã chọn hiện không có bác sĩ trực trong {$caTrucHienTai['ten_ca_truc']} (ngày {$caTrucHienTai['ngay_lam_viec']}). Vui lòng chọn khoa đang trực hoặc hẹn bệnh nhân quay lại ngày mai!"
            ], 400);
        }

        if ($maBacSiInput === '' || $maBacSiInput === 'ANY') {
            $maBacSi = $docsInSelectedRoom->first()->ma_nhan_vien;
        } else {
            $matchedDuty = $docsInSelectedRoom->first(function ($doc) use ($maBacSiInput) {
                return (string) $doc->ma_nhan_vien === $maBacSiInput
                    || (string) ($doc->ma_nguoi_dung ?? '') === $maBacSiInput;
            });

            if (!$matchedDuty) {
                return response()->json([
                    'status'  => 'error',
                    'message' => "Bác sĩ đã chọn không có lịch trực tại phòng này trong {$caTrucHienTai['ten_ca_truc']} (ngày {$caTrucHienTai['ngay_lam_viec']}). Vui lòng chọn bác sĩ đang trực hoặc đợi ngày mai!"
                ], 400);
            }
            $maBacSi = $matchedDuty->ma_nhan_vien;
        }

        DB::beginTransaction();
        try {
            $maBenhNhanInput = $request->filled('ma_benh_nhan') ? trim((string) $request->ma_benh_nhan) : '';
            $hoTen           = mb_strtoupper(trim((string) $request->ho_ten), 'UTF-8');
            $sdt             = trim((string) $request->so_dien_thoai);
            $vneid           = $request->filled('vneid') ? trim((string) $request->vneid) : null;
            $soTheBhyt       = $request->filled('so_the_bhyt') ? strtoupper(trim((string) $request->so_the_bhyt)) : null;

            $existingBn   = null;
            $existingUser = null;

            // 1. Ưu tiên tìm theo ma_benh_nhan (trường hợp chọn từ lịch hẹn)
            if ($maBenhNhanInput !== '') {
                $existingBn = DB::table('BENH_NHAN')->where('ma_benh_nhan', $maBenhNhanInput)->first();
                if ($existingBn && $existingBn->ma_nguoi_dung) {
                    $existingUser = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $existingBn->ma_nguoi_dung)->first();
                }
            }

            // 2. Nếu chưa thấy, tìm theo số VNeID trong NGUOI_DUNG
            if (!$existingBn && $vneid) {
                $userByVneid = DB::table('NGUOI_DUNG')->where('vneid', $vneid)->first();
                if ($userByVneid) {
                    $existingUser = $userByVneid;
                    $existingBn = DB::table('BENH_NHAN')->where('ma_nguoi_dung', $userByVneid->ma_nguoi_dung)->first();
                }
            }

            // 3. Nếu chưa thấy, tìm theo số thẻ BHYT trong BENH_NHAN
            if (!$existingBn && $soTheBhyt) {
                $bnByBhyt = DB::table('BENH_NHAN')->where('so_the_bhyt', $soTheBhyt)->first();
                if ($bnByBhyt) {
                    $existingBn = $bnByBhyt;
                    if ($bnByBhyt->ma_nguoi_dung) {
                        $existingUser = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $bnByBhyt->ma_nguoi_dung)->first();
                    }
                }
            }

            // 4. Nếu chưa thấy, tìm theo số điện thoại của bệnh nhân trong NGUOI_DUNG
            if (!$existingBn && $sdt !== '') {
                $userByPhone = DB::table('NGUOI_DUNG')
                    ->where('so_dien_thoai', $sdt)
                    ->where('vai_tro', 'BenhNhan')
                    ->first();
                if ($userByPhone) {
                    $existingUser = $userByPhone;
                    $existingBn = DB::table('BENH_NHAN')->where('ma_nguoi_dung', $userByPhone->ma_nguoi_dung)->first();
                }
            }

            $accountMode = 'registered_existing';
            $accountNote = 'Đã tự động liên kết vào tài khoản bệnh nhân hiện có trên hệ thống.';

            if ($existingBn) {
                $maBenhNhan = $existingBn->ma_benh_nhan;

                if ($existingUser) {
                    $updateNd = [
                        'ho_ten'        => $hoTen ?: $existingUser->ho_ten,
                        'so_dien_thoai' => $sdt !== '' ? $sdt : $existingUser->so_dien_thoai
                    ];
                    if ($vneid && empty($existingUser->vneid)) {
                        $vneidTakenByOther = DB::table('NGUOI_DUNG')
                            ->where('vneid', $vneid)
                            ->where('ma_nguoi_dung', '!=', $existingUser->ma_nguoi_dung)
                            ->exists();
                        if (!$vneidTakenByOther) {
                            $updateNd['vneid'] = $vneid;
                        }
                    }
                    DB::table('NGUOI_DUNG')
                        ->where('ma_nguoi_dung', $existingUser->ma_nguoi_dung)
                        ->update($this->filterValidColumns('NGUOI_DUNG', $updateNd));
                }

                DB::table('BENH_NHAN')
                    ->where('ma_benh_nhan', $maBenhNhan)
                    ->update($this->filterValidColumns('BENH_NHAN', [
                        'ngay_sinh'               => $request->ngay_sinh ?: ($existingBn->ngay_sinh ?: '1990-01-01'),
                        'gioi_tinh'               => $request->gioi_tinh ?: ($existingBn->gioi_tinh ?: 'Nam'),
                        'dia_chi'                 => $request->filled('dia_chi') ? trim((string) $request->dia_chi) : ($existingBn->dia_chi ?? ''),
                        'so_the_bhyt'             => $soTheBhyt ?: $existingBn->so_the_bhyt,
                        'han_the_bhyt'            => $request->han_the_bhyt ?: $existingBn->han_the_bhyt,
                        'noi_dang_ky_bhyt'        => $request->filled('noi_dang_ky_bhyt') ? trim((string) $request->noi_dang_ky_bhyt) : ($existingBn->noi_dang_ky_bhyt ?: 'TTYT Phường Hải Châu'),
                        'tien_su_di_ung_benh_nen' => $request->filled('tien_su_di_ung_benh_nen') ? trim((string) $request->tien_su_di_ung_benh_nen) : ($existingBn->tien_su_di_ung_benh_nen ?: 'Không có'),
                        'stk_ngan_hang'           => $request->filled('stk_ngan_hang') ? trim((string) $request->stk_ngan_hang) : ($existingBn->stk_ngan_hang ?? null)
                    ]));

                if ($this->isWalkInPlaceholderUser($existingUser)) {
                    $accountMode = 'walkin_reused';
                    $accountNote = 'Khách vãng lai tái khám (tự động nối tiếp hồ sơ cũ). Khi bệnh nhân đăng ký tài khoản web bằng đúng VNeID/SĐT này sẽ xem lại được toàn bộ bệnh án.';
                }
            } else {
                if ($existingUser) {
                    $userIdForPatient = $existingUser->ma_nguoi_dung;
                    $accountMode = $this->isWalkInPlaceholderUser($existingUser) ? 'walkin_reused' : 'registered_existing';
                } else {
                    // Khách vãng lai khám trực tiếp lần đầu -> Tạo vỏ tài khoản chờ kích hoạt
                    $userIdForPatient = $this->generateNextCode('NGUOI_DUNG', 'ma_nguoi_dung', 'ND', 3);
                    DB::table('NGUOI_DUNG')->insert($this->filterValidColumns('NGUOI_DUNG', [
                        'ma_nguoi_dung' => $userIdForPatient,
                        'vneid'         => $vneid,
                        'ho_ten'        => $hoTen,
                        'email'         => 'walkin_' . strtolower($userIdForPatient) . '@chuakichhoat.local',
                        'so_dien_thoai' => $sdt,
                        'mat_khau'      => Hash::make(bin2hex(random_bytes(16))),
                        'vai_tro'       => 'BenhNhan',
                        'trang_thai'    => $this->resolveWalkInStatusValue(),
                        'ngay_tao'      => Carbon::now('Asia/Ho_Chi_Minh')
                    ]));

                    $accountMode = 'walkin_created';
                    $accountNote = 'Đã tạo hồ sơ bệnh nhân vãng lai (chưa kích hoạt tài khoản web). Sau này bệnh nhân chỉ cần đăng ký bằng đúng VNeID/SĐT này để kích hoạt và xem lại toàn bộ bệnh án.';
                }

                $maBenhNhan = $this->generateDateBasedCode('BENH_NHAN', 'ma_benh_nhan', 'BN');
                DB::table('BENH_NHAN')->insert($this->filterValidColumns('BENH_NHAN', [
                    'ma_benh_nhan'            => $maBenhNhan,
                    'ma_nguoi_dung'           => $userIdForPatient,
                    'ngay_sinh'               => $request->ngay_sinh ?: '1990-01-01',
                    'gioi_tinh'               => $request->gioi_tinh ?: 'Nam',
                    'dia_chi'                 => $request->dia_chi ?: '',
                    'so_the_bhyt'             => $soTheBhyt,
                    'han_the_bhyt'            => $request->han_the_bhyt ?: null,
                    'noi_dang_ky_bhyt'        => $request->noi_dang_ky_bhyt ?: 'TTYT Phường Hải Châu',
                    'tien_su_di_ung_benh_nen' => $request->tien_su_di_ung_benh_nen ?: 'Không có',
                    'stk_ngan_hang'           => $request->stk_ngan_hang ?: null
                ]));
            }

            if ($request->filled('ma_lich_hen')) {
                DB::table('LICH_HEN_KHAM')
                    ->where('ma_lich_hen', trim((string) $request->ma_lich_hen))
                    ->update(['trang_thai_hen' => 'DaTiepNhan']);
            }

            $stt = DB::table('HO_SO_KHAM_BENH')
                ->whereDate('thoi_gian_tiep_nhan', Carbon::now('Asia/Ho_Chi_Minh')->toDateString())
                ->count() + 1;

            $maHoSo = $this->generateNextCode('HO_SO_KHAM_BENH', 'ma_ho_so_kham', 'HS', 3);

            DB::table('HO_SO_KHAM_BENH')->insert($this->filterValidColumns('HO_SO_KHAM_BENH', [
                'ma_ho_so_kham'        => $maHoSo,
                'ma_lich_hen'          => $request->filled('ma_lich_hen') ? trim((string) $request->ma_lich_hen) : null,
                'ma_benh_nhan'         => $maBenhNhan,
                'ma_nhan_vien'         => $maBacSi,
                'so_thu_tu_kham'       => $stt,
                'trang_thai_hang_doi'  => 'ChoSinhHieu',
                'trieu_chung_lam_sang' => $request->trieu_chung_ban_dau ?: 'Khám lâm sàng',
                'thoi_gian_tiep_nhan'  => Carbon::now('Asia/Ho_Chi_Minh')
            ]));

            DB::commit();

            return response()->json([
                'status'         => 'success',
                'so_thu_tu_kham' => $stt,
                'ma_ho_so_kham'  => $maHoSo,
                'ma_benh_nhan'   => $maBenhNhan,
                'account_mode'   => $accountMode,
                'account_note'   => $accountNote
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi tiếp nhận: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 3. LƯU KẾT QUẢ KHÁM SÀNG LỌC (CHỈ SỐ SINH HIỆU) & ĐẨY SANG BÁC SĨ KHÁM
     * - Chỉ cho phép lưu 1 lần khi hồ sơ đang chờ đo; đã đo xong chỉ được xem, không được sửa.
     */
    public function saveVitalSigns(Request $request)
    {
        $maHoSo = trim((string) $request->ma_ho_so_kham);
        $maNhanVien = $this->resolveMaNhanVien($request->ma_nhan_vien ?? $request->ma_nvyt_do, 'NV26112002');

        $currentHs = DB::table('HO_SO_KHAM_BENH')->where('ma_ho_so_kham', $maHoSo)->first();
        if (!$currentHs) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Không tìm thấy hồ sơ khám bệnh!'
            ], 404);
        }

        $existingVitals = DB::table('CHI_SO_SINH_HIEU')->where('ma_ho_so_kham', $maHoSo)->first();
        if ($existingVitals || $currentHs->trang_thai_hang_doi !== 'ChoSinhHieu') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Hồ sơ này đã hoàn tất đo sinh hiệu, chỉ được phép xem và không thể chỉnh sửa!'
            ], 400);
        }

        DB::beginTransaction();
        try {
            $vitalsData = [
                'ma_sinh_hieu'  => $this->generateNextCode('CHI_SO_SINH_HIEU', 'ma_sinh_hieu', 'SH', 3),
                'ma_ho_so_kham' => $maHoSo,
                'ma_nhan_vien'  => $maNhanVien,
                'mach'          => (int) ($request->mach ?: 78),
                'nhiet_do'      => (float) ($request->nhiet_do ?: 37.0),
                'huyet_ap'      => $request->huyet_ap ?: '120/80',
                'nhip_tho'      => (int) ($request->nhip_tho ?: 18),
                'can_nang'      => (float) ($request->can_nang ?: 60),
                'chieu_cao'     => (float) ($request->chieu_cao ?: 165),
                'thoi_gian_do'  => Carbon::now('Asia/Ho_Chi_Minh')
            ];

            DB::table('CHI_SO_SINH_HIEU')->insert($this->filterValidColumns('CHI_SO_SINH_HIEU', $vitalsData));

            DB::table('HO_SO_KHAM_BENH')
                ->where('ma_ho_so_kham', $maHoSo)
                ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                    'trang_thai_hang_doi' => 'ChoKhamBS'
                ]));

            DB::commit();

            return response()->json([
                'status'  => 'success',
                'message' => 'Đã lưu chỉ số sinh hiệu vào MySQL và chuyển bệnh nhân sang Phòng Bác sĩ!'
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi lưu sinh hiệu: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 4. CẬP NHẬT KẾT QUẢ & ĐA ẢNH CẬN LÂM SÀNG
     * - Chỉ cho phép trả kết quả 1 lần; đã có kết quả chỉ được xem, không được sửa.
     * - Chỉ chuyển hồ sơ sang Bác sĩ (ChoBSDocCLS) khi TẤT CẢ chỉ định CLS của hồ sơ đó đã có kết quả.
     */
    public function uploadClsResult(Request $request)
    {
        $maChiDinh = trim((string) $request->ma_chi_dinh_cls);
        $ketQuaCls = trim((string) $request->ket_qua_cls);
        $images = $request->images ?? [];

        if ($maChiDinh === '' || $ketQuaCls === '') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Vui lòng nhập đầy đủ mô tả kết quả Cận lâm sàng!'
            ], 400);
        }

        DB::beginTransaction();
        try {
            $chiDinh = DB::table('CHI_DINH_CAN_LAM_SANG')
                ->where('ma_chi_dinh_cls', $maChiDinh)
                ->first();

            if (!$chiDinh) {
                DB::rollBack();
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Không tìm thấy mã chỉ định Cận lâm sàng!'
                ], 404);
            }

            if ($chiDinh->trang_thai_nop_tien !== 'DaNop') {
                DB::rollBack();
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Chỉ định CLS này chưa được đóng phí tại Quầy Kế toán P104!'
                ], 400);
            }

            if ($chiDinh->trang_thai_thuc_hien === 'DaCoKetQua') {
                DB::rollBack();
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Chỉ định Cận lâm sàng này đã hoàn tất trả kết quả, chỉ được phép xem và không thể chỉnh sửa!'
                ], 400);
            }

            $maNhanVien = $this->resolveMaNhanVien($request->ma_nhan_vien, 'NV26112008');

            DB::table('CHI_DINH_CAN_LAM_SANG')
                ->where('ma_chi_dinh_cls', $maChiDinh)
                ->update($this->filterValidColumns('CHI_DINH_CAN_LAM_SANG', [
                    'ma_nhan_vien'         => $maNhanVien,
                    'ket_qua_cls'          => $ketQuaCls,
                    'trang_thai_thuc_hien' => 'DaCoKetQua',
                    'thoi_gian_co_ket_qua' => Carbon::now('Asia/Ho_Chi_Minh')
                ]));

            if (is_array($images) && count($images) > 0) {
                $anhCols = Schema::getColumnListing('ANH_KET_QUA_CLS');
                $anhPk = in_array('ma_anh_cls', $anhCols) ? 'ma_anh_cls' : null;

                foreach ($images as $imgItem) {
                    $base64Str = $imgItem['base64'] ?? '';
                    if (!$base64Str) continue;

                    $rowAnh = [
                        'ma_chi_dinh_cls'   => $maChiDinh,
                        'duong_dan_anh_cls' => $base64Str,
                        'ghi_chu_anh'       => trim((string) ($imgItem['note'] ?? 'Ảnh kết quả CLS')),
                        'thoi_gian_tai_len' => Carbon::now('Asia/Ho_Chi_Minh')
                    ];
                    if ($anhPk) {
                        $rowAnh[$anhPk] = $this->generateNextCode('ANH_KET_QUA_CLS', $anhPk, 'ACLS', 3);
                    }
                    DB::table('ANH_KET_QUA_CLS')->insert($this->filterValidColumns('ANH_KET_QUA_CLS', $rowAnh));
                }
            }

            $maHoSo = $chiDinh->ma_ho_so_kham;
            $pendingClsCount = DB::table('CHI_DINH_CAN_LAM_SANG')
                ->where('ma_ho_so_kham', $maHoSo)
                ->where(function ($q) {
                    $q->where('trang_thai_thuc_hien', '!=', 'DaCoKetQua')
                      ->orWhereNull('ket_qua_cls')
                      ->orWhereRaw("TRIM(ket_qua_cls) = ''");
                })
                ->count();

            $unpaidClsCount = DB::table('CHI_DINH_CAN_LAM_SANG')
                ->where('ma_ho_so_kham', $maHoSo)
                ->where('trang_thai_nop_tien', '!=', 'DaNop')
                ->count();

            if ($pendingClsCount === 0 && $unpaidClsCount === 0) {
                DB::table('HO_SO_KHAM_BENH')
                    ->where('ma_ho_so_kham', $maHoSo)
                    ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                        'trang_thai_hang_doi' => 'ChoBSDocCLS'
                    ]));

                $msg = "Đã hoàn tất toàn bộ chỉ định Cận lâm sàng của hồ sơ #{$maHoSo} và chuyển về Phòng Bác sĩ đọc kết quả!";
            } else {
                $holdStatus = ($unpaidClsCount > 0) ? 'ChoThuTienCLS' : 'ChoLamCLS';
                DB::table('HO_SO_KHAM_BENH')
                    ->where('ma_ho_so_kham', $maHoSo)
                    ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                        'trang_thai_hang_doi' => $holdStatus
                    ]));

                $msg = "Đã lưu kết quả chỉ định #{$maChiDinh}. Hồ sơ #{$maHoSo} vẫn còn {$pendingClsCount} dịch vụ Cận lâm sàng chưa có kết quả nên chưa chuyển sang Bác sĩ!";
            }

            DB::commit();

            return response()->json([
                'status'            => 'success',
                'pending_cls_count' => $pendingClsCount,
                'all_cls_completed' => ($pendingClsCount === 0 && $unpaidClsCount === 0),
                'message'           => $msg
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json([
                'status'  => 'error',
                'message' => 'Lỗi lưu kết quả CLS: ' . $e->getMessage()
            ], 400);
        }
    }
}