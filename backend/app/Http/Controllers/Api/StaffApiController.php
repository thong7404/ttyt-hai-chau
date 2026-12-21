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

    private function normalizeShiftCode(?string $caTruc): string
    {
        $ca = trim((string) $caTruc);
        if ($ca === 'Toi') return 'Chieu';
        return in_array($ca, ['Sang', 'Chieu', 'Dem'], true) ? $ca : 'Sang';
    }

    private function getShiftDisplayName(string $caTruc): string
    {
        $code = $this->normalizeShiftCode($caTruc);
        if ($code === 'Sang') return 'Ca Sáng (07:00 - 11:30)';
        if ($code === 'Chieu') return 'Ca Chiều (13:00 - 16:30)';
        if ($code === 'Dem') return 'Ca Đêm (16:30 - 07:00)';
        return $code;
    }

    private function getShiftOrderRank(string $caTruc): int
    {
        $code = $this->normalizeShiftCode($caTruc);
        if ($code === 'Sang') return 1;
        if ($code === 'Chieu') return 2;
        return 3;
    }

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
     * Nhận diện hồ sơ / lịch hẹn được đánh dấu ƯU TIÊN KHÁM TRƯỚC (hẹn lại từ Đo sinh hiệu)
     */
    private function isPriorityText(?string $text): bool
    {
        $s = mb_strtolower(trim((string) $text), 'UTF-8');
        return str_contains($s, '[ưu tiên') || str_contains($s, 'ưu tiên khám trước');
    }

    private function stripPriorityPrefix(?string $text): string
    {
        $clean = trim((string) $text);
        $clean = preg_replace('/^\[ƯU TIÊN[^\]]*\]\s*/iu', '', $clean);
        return trim((string) $clean);
    }

    /**
     * Đếm tổng lượt bệnh nhân đã dùng trong 1 ca trực (lịch hẹn chưa hủy + khách trực tiếp)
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
     * Lấy danh sách Bác sĩ đang có lịch trực ca hiện tại kèm tình trạng kín lịch / suất còn lại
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
            ->map(function ($row) {
                $caNorm = $this->normalizeShiftCode($row->ca_truc);
                $dateYmd = substr((string) $row->ngay_lam_viec, 0, 10);
                $maxSlots = max(1, (int) ($row->so_luong_bn_toi_da ?: 30));
                $usage = $this->calculateShiftUsage($row->ma_lich_lam, $row->ma_nhan_vien, $dateYmd, $caNorm);

                $row->ca_truc = $caNorm;
                $row->ngay_lam_viec = $dateYmd;
                $row->so_luong_bn_toi_da = $maxSlots;
                $row->so_lich_hen = $usage['so_lich_hen'];
                $row->so_khach_truc_tiep = $usage['so_khach_truc_tiep'];
                $row->so_da_nhan = $usage['so_da_nhan'];
                $row->so_con_lai = max(0, $maxSlots - $usage['so_da_nhan']);
                $row->da_kin_lich = ($usage['so_da_nhan'] >= $maxSlots);

                return $row;
            })
            ->values();
    }

    /**
     * 1. ĐỒNG BỘ DỮ LIỆU CHO NHÂN VIÊN Y TẾ (GỒM LỊCH TRỰC CA HIỆN TẠI, SUẤT TRỐNG & CỜ ƯU TIÊN)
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
                ->get()
                ->map(function ($row) {
                    $row->uu_tien = $this->isPriorityText($row->trieu_chung_ban_dau);
                    return $row;
                })
                ->values();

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
                ->orderByRaw("CASE WHEN hs.trieu_chung_lam_sang LIKE '%[ƯU TIÊN%' THEN 0 ELSE 1 END ASC")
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
                    $row->uu_tien = $this->isPriorityText($row->trieu_chung_lam_sang);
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

            $caTrucHienTai = $this->getCurrentActiveShiftInfo();
            $lichTrucBacSiHienTai = $this->getActiveDutyDoctors(
                $caTrucHienTai['ngay_lam_viec'],
                $caTrucHienTai['ca_truc']
            );

            $phongKhamDangTruc = $lichTrucBacSiHienTai
                ->groupBy('ma_phong')
                ->map(function ($group) {
                    $first = $group->first();
                    $availableDocsCount = $group->filter(fn ($d) => empty($d->da_kin_lich))->count();
                    return [
                        'ma_phong'          => $first->ma_phong,
                        'so_phong'          => $first->so_phong,
                        'ten_phong'         => $first->ten_phong,
                        'ma_khoa'           => $first->ma_khoa,
                        'ten_khoa'          => $first->ten_khoa,
                        'gia_kham'          => $first->gia_kham,
                        'so_bac_si_truc'    => $group->count(),
                        'so_bac_si_con_cho' => $availableDocsCount,
                        'da_kin_lich'       => ($availableDocsCount === 0),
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
     * 1b. LẤY LỊCH TRỰC SẮP TỚI CỦA BÁC SĨ (CHIỀU HÔM NAY / NGÀY MAI / NGÀY KIA...) ĐỂ ĐO SINH HIỆU HẸN LẠI
     */
    public function getDoctorUpcomingShifts(string $maBacSi)
    {
        try {
            $maBacSiNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', trim($maBacSi))->value('ma_nhan_vien')
                ?: DB::table('NHAN_VIEN')->where('ma_nguoi_dung', trim($maBacSi))->value('ma_nhan_vien');

            if (!$maBacSiNv) {
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy thông tin Bác sĩ!'], 404);
            }

            $now = Carbon::now('Asia/Ho_Chi_Minh');
            $todayYmd = $now->format('Y-m-d');
            $endYmd = $now->copy()->addDays(14)->format('Y-m-d');
            $activeShift = $this->getCurrentActiveShiftInfo();
            $activeRank = $this->getShiftOrderRank($activeShift['ca_truc']);

            $rawShifts = DB::table('LICH_LAM_VIEC as llv')
                ->join('NHAN_VIEN as nv', 'llv.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->join('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
                ->join('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->where('llv.ma_nhan_vien', $maBacSiNv)
                ->whereDate('llv.ngay_lam_viec', '>=', $todayYmd)
                ->whereDate('llv.ngay_lam_viec', '<=', $endYmd)
                ->where('p.loai_phong', 'PhongKhamBS')
                ->orderBy('llv.ngay_lam_viec', 'asc')
                ->orderByRaw("FIELD(llv.ca_truc, 'Sang', 'Chieu', 'Toi', 'Dem')")
                ->select(
                    'llv.ma_lich_lam',
                    'llv.ma_nhan_vien',
                    'llv.ma_phong',
                    'llv.ngay_lam_viec',
                    'llv.ca_truc',
                    'llv.so_luong_bn_toi_da',
                    'nd.ho_ten as ten_bac_si',
                    'p.so_phong',
                    'p.ten_phong',
                    'k.ma_khoa',
                    'k.ten_khoa'
                )
                ->get();

            $dayNames = [
                0 => 'Chủ Nhật', 1 => 'Thứ 2', 2 => 'Thứ 3', 3 => 'Thứ 4',
                4 => 'Thứ 5', 5 => 'Thứ 6', 6 => 'Thứ 7'
            ];

            $upcomingShifts = [];
            foreach ($rawShifts as $sh) {
                $dateYmd = substr((string) $sh->ngay_lam_viec, 0, 10);
                $caNorm = $this->normalizeShiftCode($sh->ca_truc);
                $caRank = $this->getShiftOrderRank($caNorm);

                // Bỏ qua ca hiện tại đang bận hoặc ca đã qua trong ngày hôm nay
                if ($dateYmd < $activeShift['ngay_lam_viec']) {
                    continue;
                }
                if ($dateYmd === $activeShift['ngay_lam_viec'] && $caRank <= $activeRank) {
                    continue;
                }

                $diffDays = Carbon::parse($todayYmd)->diffInDays(Carbon::parse($dateYmd), false);
                $dayOfWeekLabel = $dayNames[Carbon::parse($dateYmd)->dayOfWeek] ?? '';

                if ($diffDays === 0) {
                    $nhomNgay = ($caNorm === 'Chieu') ? 'Buổi chiều hôm nay' : 'Ca tối/đêm hôm nay';
                } elseif ($diffDays === 1) {
                    $nhomNgay = 'Ngày mai';
                } elseif ($diffDays === 2) {
                    $nhomNgay = 'Ngày kia';
                } else {
                    $nhomNgay = "{$dayOfWeekLabel} (" . Carbon::parse($dateYmd)->format('d/m/Y') . ')';
                }

                $maxSlots = max(1, (int) ($sh->so_luong_bn_toi_da ?: 30));
                $usage = $this->calculateShiftUsage($sh->ma_lich_lam, $maBacSiNv, $dateYmd, $caNorm);

                $sh->ngay_lam_viec = $dateYmd;
                $sh->ca_truc = $caNorm;
                $sh->ten_ca_truc = $this->getShiftDisplayName($caNorm);
                $sh->nhom_ngay = $nhomNgay;
                $sh->thu_trong_tuan = $dayOfWeekLabel;
                $sh->diff_days = $diffDays;
                $sh->so_luong_bn_toi_da = $maxSlots;
                $sh->so_da_nhan = $usage['so_da_nhan'];
                $sh->so_con_lai = max(0, $maxSlots - $usage['so_da_nhan']);
                $sh->da_kin_lich = ($usage['so_da_nhan'] >= $maxSlots);

                $upcomingShifts[] = $sh;
            }

            return response()->json([
                'status'          => 'success',
                'ma_bac_si'       => $maBacSiNv,
                'ca_truc_hien_tai' => $activeShift,
                'shifts'          => $upcomingShifts
            ]);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * 1c. HẸN LẠI BỆNH NHÂN TỪ PHÒNG ĐO SINH HIỆU KHI BÁC SĨ BẬN
     * - Tạo lịch hẹn mới (LICH_HEN_KHAM) theo lịch trực của Bác sĩ (chiều hôm nay / ngày mai / ngày kia...)
     * - Gắn nhãn [ƯU TIÊN KHÁM TRƯỚC] để khi bệnh nhân quay lại sẽ bắt đầu lại từ Tiếp nhận và được ưu tiên khám trước.
     * - Xóa hồ sơ HO_SO_KHAM_BENH chưa đo sinh hiệu của lượt hiện tại để tránh trùng lặp & giải phóng lượt ca hiện tại.
     */
    public function rescheduleFromVitals(Request $request)
    {
        $maHoSo    = trim((string) $request->input('ma_ho_so_kham', ''));
        $maLichLam = trim((string) $request->input('ma_lich_lam', ''));
        $lyDo      = trim((string) ($request->input('ly_do') ?: 'Bác sĩ đang bận, hẹn lại từ phòng Đo sinh hiệu'));

        if ($maHoSo === '' || $maLichLam === '') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Thiếu mã hồ sơ khám hoặc lịch trực mới của Bác sĩ!'
            ], 400);
        }

        DB::beginTransaction();
        try {
            $hoSo = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->where('hs.ma_ho_so_kham', $maHoSo)
                ->select('hs.*', 'bn.ma_nguoi_dung as ma_nd_bn', 'nd_bn.ho_ten as ten_benh_nhan')
                ->first();

            if (!$hoSo) {
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy hồ sơ khám bệnh!'], 404);
            }

            $hasVitals = DB::table('CHI_SO_SINH_HIEU')->where('ma_ho_so_kham', $maHoSo)->exists();
            $hasCls    = DB::table('CHI_DINH_CAN_LAM_SANG')->where('ma_ho_so_kham', $maHoSo)->exists();
            $hasDon    = DB::table('DON_THUOC')->where('ma_ho_so_kham', $maHoSo)->exists();
            $hasHd     = DB::table('HOA_DON_VIEN_PHI')->where('ma_ho_so_kham', $maHoSo)->exists();

            if ($hoSo->trang_thai_hang_doi !== 'ChoSinhHieu' || $hasVitals || $hasCls || $hasDon || $hasHd) {
                DB::rollBack();
                return response()->json([
                    'status'  => 'error',
                    'message' => 'Chỉ có thể hẹn lại từ phòng Đo sinh hiệu đối với hồ sơ đang chờ đo sinh hiệu (chưa đo và chưa phát sinh chỉ định/hóa đơn)!'
                ], 400);
            }

            $targetShift = DB::table('LICH_LAM_VIEC as llv')
                ->join('NHAN_VIEN as nv', 'llv.ma_nhan_vien', '=', 'nv.ma_nhan_vien')
                ->join('NGUOI_DUNG as nd', 'nv.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
                ->join('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
                ->join('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
                ->where('llv.ma_lich_lam', $maLichLam)
                ->select('llv.*', 'nd.ho_ten as ten_bac_si', 'p.so_phong', 'p.ten_phong', 'k.ten_khoa')
                ->first();

            if (!$targetShift) {
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy lịch trực đã chọn của Bác sĩ!'], 404);
            }

            $now = Carbon::now('Asia/Ho_Chi_Minh');
            $shiftDate = substr((string) $targetShift->ngay_lam_viec, 0, 10);
            $caNorm = $this->normalizeShiftCode($targetShift->ca_truc);
            $khungGioMoi = $this->getShiftDisplayName($caNorm);

            $baseSymptom = $this->stripPriorityPrefix($hoSo->trieu_chung_lam_sang ?: 'Khám lâm sàng');
            $prioritySymptom = mb_substr(
                "[ƯU TIÊN KHÁM TRƯỚC - Hẹn lại từ ĐSH] {$baseSymptom} (Lý do: {$lyDo})",
                0,
                250,
                'UTF-8'
            );

            // 1. Tạo lịch hẹn ưu tiên mới trong LICH_HEN_KHAM (bệnh nhân quay lại sẽ bắt đầu từ Tiếp nhận)
            $maLichHenMoi = $this->generateNextCode('LICH_HEN_KHAM', 'ma_lich_hen', 'LH', 3);
            DB::table('LICH_HEN_KHAM')->insert($this->filterValidColumns('LICH_HEN_KHAM', [
                'ma_lich_hen'         => $maLichHenMoi,
                'ma_benh_nhan'        => $hoSo->ma_benh_nhan,
                'ma_lich_lam'         => $targetShift->ma_lich_lam,
                'ngay_hen_kham'       => $shiftDate,
                'khung_gio_hen'       => $khungGioMoi,
                'trieu_chung_ban_dau' => $prioritySymptom,
                'trang_thai_hen'      => 'ChoTiepNhan'
            ]));

            // 2. Nếu hồ sơ cũ có gắn lịch hẹn cũ -> đánh dấu hủy lịch hẹn cũ để giải phóng suất ca hiện tại
            if (!empty($hoSo->ma_lich_hen)) {
                DB::table('LICH_HEN_KHAM')
                    ->where('ma_lich_hen', $hoSo->ma_lich_hen)
                    ->update($this->filterValidColumns('LICH_HEN_KHAM', [
                        'trang_thai_hen' => 'DaHuy',
                        'ly_do_huy'      => "Bác sĩ bận - Đã chuyển sang lịch hẹn ưu tiên #{$maLichHenMoi}",
                        'thoi_gian_huy'  => $now
                    ]));
            }

            // 3. Xóa hồ sơ chưa đo sinh hiệu của lượt cũ để khi quay lại bệnh nhân bắt đầu lại từ Tiếp nhận
            DB::table('HO_SO_KHAM_BENH')->where('ma_ho_so_kham', $maHoSo)->delete();

            // 4. Ghi thêm thông báo cho bệnh nhân trên cổng web (nếu có tài khoản web)
            if (!empty($hoSo->ma_nd_bn) && Schema::hasTable('THONG_BAO')) {
                try {
                    $maTb = $this->generateNextCode('THONG_BAO', 'ma_thong_bao', 'TB', 3);
                    DB::table('THONG_BAO')->insert($this->filterValidColumns('THONG_BAO', [
                        'ma_thong_bao'   => $maTb,
                        'ma_nguoi_dung'  => $hoSo->ma_nd_bn,
                        'tieu_de'        => "Hẹn lịch khám ưu tiên #{$maLichHenMoi} ({$shiftDate} - {$khungGioMoi})",
                        'noi_dung'       => "Do {$targetShift->ten_bac_si} hiện đang bận, phòng Đo sinh hiệu đã hẹn lại lịch khám ƯU TIÊN cho bạn vào {$khungGioMoi} ngày {$shiftDate} tại Phòng {$targetShift->so_phong} ({$targetShift->ten_khoa}). Khi quay lại, vui lòng ghé Quầy Tiếp nhận P101 để làm thủ tục và được ưu tiên khám trước.",
                        'loai_thong_bao' => 'NhacLichHen',
                        'ngay_tao'       => $now
                    ]));
                } catch (\Throwable $tbErr) {
                }
            }

            DB::commit();

            return response()->json([
                'status'        => 'success',
                'ma_lich_hen'   => $maLichHenMoi,
                'ma_benh_nhan'  => $hoSo->ma_benh_nhan,
                'ten_benh_nhan' => $hoSo->ten_benh_nhan,
                'ngay_hen_kham' => $shiftDate,
                'khung_gio_hen' => $khungGioMoi,
                'ten_bac_si'    => $targetShift->ten_bac_si,
                'so_phong'      => $targetShift->so_phong,
                'ten_khoa'      => $targetShift->ten_khoa,
                'message'       => "Đã hẹn lại lịch khám ƯU TIÊN (#{$maLichHenMoi}) cho bệnh nhân {$hoSo->ten_benh_nhan} vào {$khungGioMoi} ngày {$shiftDate} ({$targetShift->ten_bac_si} - Phòng {$targetShift->so_phong}). Khi bệnh nhân quay lại sẽ bắt đầu lại từ Quầy Tiếp nhận và được ưu tiên khám trước!"
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi hẹn lịch lại: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 1d. TRA CỨU NHANH HỒ SƠ BỆNH NHÂN CŨ THEO CCCD/VNeID, MÃ THẺ BHYT HOẶC SĐT (SAU KHI QUÉT AI OCR)
     */
    public function lookupPatientByIdentity(Request $request)
    {
        try {
            $vneidRaw = $request->input('vneid') ?: $request->input('so_cccd') ?: '';
            $vneid    = preg_replace('/\s+/', '', trim((string) $vneidRaw));
            $soBhyt   = strtoupper(trim((string) $request->input('so_the_bhyt', '')));
            $sdt      = trim((string) $request->input('so_dien_thoai', ''));

            if ($vneid === '' && $soBhyt === '' && $sdt === '') {
                return response()->json(['status' => 'success', 'patient' => null]);
            }

            $bn = null;
            $nd = null;

            if ($vneid !== '') {
                $nd = DB::table('NGUOI_DUNG')->where('vneid', $vneid)->first();
                if ($nd) {
                    $bn = DB::table('BENH_NHAN')->where('ma_nguoi_dung', $nd->ma_nguoi_dung)->first();
                }
                if (!$bn && Schema::hasColumn('BENH_NHAN', 'so_cccd')) {
                    $bn = DB::table('BENH_NHAN')->where('so_cccd', $vneid)->first();
                    if ($bn && $bn->ma_nguoi_dung) {
                        $nd = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $bn->ma_nguoi_dung)->first();
                    }
                }
            }

            if (!$bn && $soBhyt !== '') {
                $bn = DB::table('BENH_NHAN')->where('so_the_bhyt', $soBhyt)->first();
                if ($bn && $bn->ma_nguoi_dung) {
                    $nd = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $bn->ma_nguoi_dung)->first();
                }
            }

            if (!$bn && $sdt !== '') {
                $nd = DB::table('NGUOI_DUNG')
                    ->where('so_dien_thoai', $sdt)
                    ->where('vai_tro', 'BenhNhan')
                    ->first();
                if ($nd) {
                    $bn = DB::table('BENH_NHAN')->where('ma_nguoi_dung', $nd->ma_nguoi_dung)->first();
                }
            }

            if (!$bn) {
                return response()->json(['status' => 'success', 'patient' => null]);
            }

            return response()->json([
                'status'  => 'success',
                'patient' => [
                    'ma_benh_nhan'            => $bn->ma_benh_nhan,
                    'ma_nguoi_dung'           => $bn->ma_nguoi_dung,
                    'ho_ten'                  => $nd->ho_ten ?? '',
                    'so_dien_thoai'           => $nd->so_dien_thoai ?? '',
                    'vneid'                   => $nd->vneid ?? ($bn->so_cccd ?? ''),
                    'ngay_sinh'               => $bn->ngay_sinh ?? null,
                    'gioi_tinh'               => $bn->gioi_tinh ?? 'Nam',
                    'dia_chi'                 => $bn->dia_chi ?? '',
                    'so_the_bhyt'             => $bn->so_the_bhyt ?? '',
                    'han_the_bhyt'            => $bn->han_the_bhyt ?? null,
                    'noi_dang_ky_bhyt'        => $bn->noi_dang_ky_bhyt ?? 'TTYT Phường Hải Châu',
                    'tien_su_di_ung_benh_nen' => $bn->tien_su_di_ung_benh_nen ?? 'Không có',
                    'stk_ngan_hang'           => $bn->stk_ngan_hang ?? '',
                ]
            ]);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * 2. TIẾP NHẬN BỆNH NHÂN & CẤP SỐ THỨ TỰ KHÁM SÀNG LỌC
     * - Kiểm tra Phòng khám & Bác sĩ phải có lịch trực ca hiện tại.
     * - Nếu là khách khám trực tiếp (không có ma_lich_hen) và bác sĩ đã kín lịch trong ca -> chặn tiếp nhận & báo rõ.
     * - Nếu bệnh nhân quay lại theo lịch hẹn ưu tiên -> giữ cờ [ƯU TIÊN KHÁM TRƯỚC] để xếp đầu hàng đợi Đo sinh hiệu & Bác sĩ.
     */
    public function receivePatient(Request $request)
    {
        $maPhongKham  = trim((string) ($request->ma_phong_kham ?? $request->ma_phong ?? ''));
        $maBacSiInput = $request->filled('ma_bac_si') ? trim((string) $request->ma_bac_si) : '';
        $maLichHenVal = $request->filled('ma_lich_hen') ? trim((string) $request->ma_lich_hen) : '';
        $isWalkIn     = ($maLichHenVal === '');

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

        if ($maBacSiInput === '' || strtoupper($maBacSiInput) === 'ANY') {
            $matchedDuty = $docsInSelectedRoom->first(fn ($d) => empty($d->da_kin_lich))
                ?: $docsInSelectedRoom->first();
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
        }

        if ($isWalkIn && !empty($matchedDuty->da_kin_lich)) {
            return response()->json([
                'status'             => 'error',
                'is_full'            => true,
                'so_da_nhan'         => $matchedDuty->so_da_nhan,
                'so_luong_bn_toi_da' => $matchedDuty->so_luong_bn_toi_da,
                'message'            => "{$matchedDuty->ho_ten} (Phòng {$matchedDuty->so_phong}) đã kín lịch / đủ lượt khám tối đa ({$matchedDuty->so_da_nhan}/{$matchedDuty->so_luong_bn_toi_da} bệnh nhân) trong {$caTrucHienTai['ten_ca_truc']} ngày {$caTrucHienTai['ngay_lam_viec']}. Vui lòng chọn bác sĩ khác hoặc hẹn bệnh nhân sang ca sau!"
            ], 400);
        }

        $maBacSi = $matchedDuty->ma_nhan_vien;

        DB::beginTransaction();
        try {
            $maBenhNhanInput = $request->filled('ma_benh_nhan') ? trim((string) $request->ma_benh_nhan) : '';
            $hoTen           = mb_strtoupper(trim((string) $request->ho_ten), 'UTF-8');
            $sdt             = trim((string) $request->so_dien_thoai);
            $vneidInput      = $request->filled('vneid') ? $request->vneid : ($request->filled('so_cccd') ? $request->so_cccd : null);
            $vneid           = $vneidInput ? preg_replace('/\s+/', '', trim((string) $vneidInput)) : null;
            $soTheBhyt       = $request->filled('so_the_bhyt') ? strtoupper(trim((string) $request->so_the_bhyt)) : null;

            $existingBn   = null;
            $existingUser = null;

            if ($maBenhNhanInput !== '') {
                $existingBn = DB::table('BENH_NHAN')->where('ma_benh_nhan', $maBenhNhanInput)->first();
                if ($existingBn && $existingBn->ma_nguoi_dung) {
                    $existingUser = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $existingBn->ma_nguoi_dung)->first();
                }
            }

            if (!$existingBn && $vneid) {
                $userByVneid = DB::table('NGUOI_DUNG')->where('vneid', $vneid)->first();
                if ($userByVneid) {
                    $existingUser = $userByVneid;
                    $existingBn = DB::table('BENH_NHAN')->where('ma_nguoi_dung', $userByVneid->ma_nguoi_dung)->first();
                }
            }

            if (!$existingBn && $vneid && Schema::hasColumn('BENH_NHAN', 'so_cccd')) {
                $bnByCccd = DB::table('BENH_NHAN')->where('so_cccd', $vneid)->first();
                if ($bnByCccd) {
                    $existingBn = $bnByCccd;
                    if ($bnByCccd->ma_nguoi_dung) {
                        $existingUser = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $bnByCccd->ma_nguoi_dung)->first();
                    }
                }
            }

            if (!$existingBn && $soTheBhyt) {
                $bnByBhyt = DB::table('BENH_NHAN')->where('so_the_bhyt', $soTheBhyt)->first();
                if ($bnByBhyt) {
                    $existingBn = $bnByBhyt;
                    if ($bnByBhyt->ma_nguoi_dung) {
                        $existingUser = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $bnByBhyt->ma_nguoi_dung)->first();
                    }
                }
            }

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
                        'so_cccd'                 => $vneid ?: ($existingBn->so_cccd ?? null),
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
                    'so_cccd'                 => $vneid,
                    'stk_ngan_hang'           => $request->stk_ngan_hang ?: null
                ]));
            }

            $isPriority = $this->isPriorityText($request->trieu_chung_ban_dau);

            if ($maLichHenVal !== '') {
                $bookingRow = DB::table('LICH_HEN_KHAM')->where('ma_lich_hen', $maLichHenVal)->first();
                if ($bookingRow && $this->isPriorityText($bookingRow->trieu_chung_ban_dau)) {
                    $isPriority = true;
                }

                DB::table('LICH_HEN_KHAM')
                    ->where('ma_lich_hen', $maLichHenVal)
                    ->update(['trang_thai_hen' => 'DaTiepNhan']);
            }

            $symptomText = trim((string) ($request->trieu_chung_ban_dau ?: 'Khám lâm sàng'));
            if ($isPriority && !$this->isPriorityText($symptomText)) {
                $symptomText = "[ƯU TIÊN KHÁM TRƯỚC] {$symptomText}";
            }

            $stt = DB::table('HO_SO_KHAM_BENH')
                ->whereDate('thoi_gian_tiep_nhan', Carbon::now('Asia/Ho_Chi_Minh')->toDateString())
                ->count() + 1;

            $maHoSo = $this->generateNextCode('HO_SO_KHAM_BENH', 'ma_ho_so_kham', 'HS', 3);

            DB::table('HO_SO_KHAM_BENH')->insert($this->filterValidColumns('HO_SO_KHAM_BENH', [
                'ma_ho_so_kham'        => $maHoSo,
                'ma_lich_hen'          => $maLichHenVal !== '' ? $maLichHenVal : null,
                'ma_benh_nhan'         => $maBenhNhan,
                'ma_nhan_vien'         => $maBacSi,
                'so_thu_tu_kham'       => $stt,
                'trang_thai_hang_doi'  => 'ChoSinhHieu',
                'trieu_chung_lam_sang' => mb_substr($symptomText, 0, 250, 'UTF-8'),
                'thoi_gian_tiep_nhan'  => Carbon::now('Asia/Ho_Chi_Minh')
            ]));

            DB::commit();

            return response()->json([
                'status'         => 'success',
                'uu_tien'        => $isPriority,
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