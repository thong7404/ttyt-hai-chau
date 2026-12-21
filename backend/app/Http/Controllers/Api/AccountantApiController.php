<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Carbon\Carbon;

class AccountantApiController extends Controller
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
     * Tự động sinh mã khóa chính Chữ + Số tiếp theo (HD006, CTHD008...)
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
     * Tìm mã nhân viên Kế toán (VD: NV26112004) từ ma_nhan_vien hoặc ma_nguoi_dung
     */
    private function resolveMaNhanVien($idOrUserId, $default = 'NV26112004')
    {
        if (!$idOrUserId) {
            return DB::table('NHAN_VIEN')->where('chuc_vu', 'KeToan')->value('ma_nhan_vien')
                ?: (DB::table('NHAN_VIEN')->value('ma_nhan_vien') ?: $default);
        }
        $val = trim((string) $idOrUserId);
        $byNv = DB::table('NHAN_VIEN')->where('ma_nhan_vien', $val)->value('ma_nhan_vien');
        if ($byNv) return $byNv;

        $byNd = DB::table('NHAN_VIEN')->where('ma_nguoi_dung', $val)->value('ma_nhan_vien');
        if ($byNd) return $byNd;

        return DB::table('NHAN_VIEN')->where('chuc_vu', 'KeToan')->value('ma_nhan_vien')
            ?: (DB::table('NHAN_VIEN')->value('ma_nhan_vien') ?: $default);
    }

    /**
     * Đảm bảo giá trị phuong_thuc_thanh_toan tương thích cả cột VARCHAR lẫn ENUM trong MySQL
     */
    private function resolvePaymentMethodForDb(string $method): string
    {
        $clean = trim($method) ?: 'VNPay';
        try {
            $col = DB::select("SHOW COLUMNS FROM HOA_DON_VIEN_PHI LIKE 'phuong_thuc_thanh_toan'");
            if (!empty($col)) {
                $type = strtolower((string) ($col[0]->Type ?? ''));
                if (str_starts_with($type, 'enum(')) {
                    $needle = "'" . strtolower($clean) . "'";
                    if (!str_contains($type, $needle)) {
                        if (str_contains($type, "'chuyenkhoan_vietqr'")) {
                            return 'ChuyenKhoan_VietQR';
                        }
                        if (str_contains($type, "'tienmat'")) {
                            return 'TienMat';
                        }
                    }
                }
            }
        } catch (\Throwable $e) {
        }
        return $clean;
    }

    /**
     * Chuyển chuỗi tiếng Việt có dấu sang không dấu cho vnp_OrderInfo
     */
    private function toAsciiOrderInfo(string $str): string
    {
        $map = [
            'à'=>'a','á'=>'a','ạ'=>'a','ả'=>'a','ã'=>'a','â'=>'a','ầ'=>'a','ấ'=>'a','ậ'=>'a','ẩ'=>'a','ẫ'=>'a','ă'=>'a','ằ'=>'a','ắ'=>'a','ặ'=>'a','ẳ'=>'a','ẵ'=>'a',
            'è'=>'e','é'=>'e','ẹ'=>'e','ẻ'=>'e','ẽ'=>'e','ê'=>'e','ề'=>'e','ế'=>'e','ệ'=>'e','ể'=>'e','ễ'=>'e',
            'ì'=>'i','í'=>'i','ị'=>'i','ỉ'=>'i','ĩ'=>'i',
            'ò'=>'o','ó'=>'o','ọ'=>'o','ỏ'=>'o','õ'=>'o','ô'=>'o','ồ'=>'o','ố'=>'o','ộ'=>'o','ổ'=>'o','ỗ'=>'o','ơ'=>'o','ờ'=>'o','ớ'=>'o','ợ'=>'o','ở'=>'o','ỡ'=>'o',
            'ù'=>'u','ú'=>'u','ụ'=>'u','ủ'=>'u','ũ'=>'u','ư'=>'u','ừ'=>'u','ứ'=>'u','ự'=>'u','ử'=>'u','ữ'=>'u',
            'ỳ'=>'y','ý'=>'y','ỵ'=>'y','ỷ'=>'y','ỹ'=>'y','đ'=>'d',
            'À'=>'A','Á'=>'A','Ạ'=>'A','Ả'=>'A','Ã'=>'A','Â'=>'A','Ầ'=>'A','Ấ'=>'A','Ậ'=>'A','Ẩ'=>'A','Ẫ'=>'A','Ă'=>'A','Ằ'=>'A','Ắ'=>'A','Ặ'=>'A','Ẳ'=>'A','Ẵ'=>'A',
            'È'=>'E','É'=>'E','Ẹ'=>'E','Ẻ'=>'E','Ẽ'=>'E','Ê'=>'E','Ề'=>'E','Ế'=>'E','Ệ'=>'E','Ể'=>'E','Ễ'=>'E',
            'Ì'=>'I','Í'=>'I','Ị'=>'I','Ỉ'=>'I','Ĩ'=>'I',
            'Ò'=>'O','Ó'=>'O','Ọ'=>'O','Ỏ'=>'O','Õ'=>'O','Ô'=>'O','Ồ'=>'O','Ố'=>'O','Ộ'=>'O','Ổ'=>'O','Ỗ'=>'O','Ơ'=>'O','Ờ'=>'O','Ớ'=>'O','Ợ'=>'O','Ở'=>'O','Ỡ'=>'O',
            'Ù'=>'U','Ú'=>'U','Ụ'=>'U','Ủ'=>'U','Ũ'=>'U','Ư'=>'U','Ừ'=>'U','Ứ'=>'U','Ự'=>'U','Ử'=>'U','Ữ'=>'U',
            'Ỳ'=>'Y','Ý'=>'Y','Ỵ'=>'Y','Ỷ'=>'Y','Ỹ'=>'Y','Đ'=>'D'
        ];
        $ascii = strtr($str, $map);
        $ascii = preg_replace('/[^A-Za-z0-9\s\-_#]/', '', $ascii);
        $ascii = trim((string) preg_replace('/\s+/', ' ', (string) $ascii));
        return substr($ascii !== '' ? $ascii : 'TTYT Hai Chau thu vien phi', 0, 200);
    }

    /**
     * Lấy danh sách thuốc hết kho (0đ - Cần mua ngoài) gắn với 1 hồ sơ khám
     */
    private function getOutsideMedicinesForRecord(string $maHoSoKham)
    {
        if (trim($maHoSoKham) === '') {
            return collect([]);
        }

        $don = DB::table('DON_THUOC')->where('ma_ho_so_kham', $maHoSoKham)->first();
        if (!$don) {
            return collect([]);
        }

        return DB::table('CHI_TIET_DON_THUOC as ct')
            ->leftJoin('DANH_MUC_THUOC as t', 'ct.ma_thuoc', '=', 't.ma_thuoc')
            ->where('ct.ma_don_thuoc', $don->ma_don_thuoc)
            ->where(function ($q) {
                $q->where('ct.don_gia_luc_ke', '<=', 0)
                  ->orWhere('ct.lieu_dung_huong_dan', 'like', '%mua ngoài%');
            })
            ->select(
                'ct.ma_thuoc',
                'ct.so_luong',
                'ct.lieu_dung_huong_dan',
                'ct.don_gia_luc_ke',
                't.ten_thuoc',
                't.hoat_chat',
                't.don_vi_tinh'
            )
            ->get();
    }

    /**
     * 1. TẢI DỮ LIỆU KẾ TOÁN & THU NGÂN VIỆN PHÍ (PHÒNG P104)
     */
    public function getDashboardData()
    {
        try {
            $clsOrders = DB::table('CHI_DINH_CAN_LAM_SANG as cd')
                ->join('HO_SO_KHAM_BENH as hs', 'cd.ma_ho_so_kham', '=', 'hs.ma_ho_so_kham')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->join('DANH_MUC_CAN_LAM_SANG as dm', 'cd.ma_dich_vu_cls', '=', 'dm.ma_dich_vu_cls')
                ->leftJoin('PHONG as pcls', 'dm.ma_phong', '=', 'pcls.ma_phong')
                ->orderByRaw("FIELD(cd.trang_thai_nop_tien, 'ChuaNop', 'DaNop')")
                ->orderByDesc('cd.ma_chi_dinh_cls')
                ->select(
                    'cd.*',
                    'dm.ten_dich_vu_cls',
                    'dm.don_gia_cls',
                    'pcls.so_phong as phong_thuc_hien',
                    'hs.so_thu_tu_kham',
                    'hs.thoi_gian_tiep_nhan',
                    'bn.ma_benh_nhan',
                    'bn.so_the_bhyt',
                    'bn.stk_ngan_hang',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten as ten_benh_nhan',
                    'nd_bn.email as email_benh_nhan',
                    'nd_bn.so_dien_thoai'
                )
                ->get();

            $invoices = DB::table('HOA_DON_VIEN_PHI as hd')
                ->join('HO_SO_KHAM_BENH as hs', 'hd.ma_ho_so_kham', '=', 'hs.ma_ho_so_kham')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->leftJoin('NGUOI_DUNG as nd_bn', 'bn.ma_nguoi_dung', '=', 'nd_bn.ma_nguoi_dung')
                ->leftJoin('NHAN_VIEN as nv_bs', 'hs.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
                ->leftJoin('NGUOI_DUNG as nd_bs', 'nv_bs.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
                ->leftJoin('KHOA as k', 'nv_bs.ma_khoa', '=', 'k.ma_khoa')
                ->leftJoin('PHONG as p', function ($join) {
                    $join->on('k.ma_khoa', '=', 'p.ma_khoa')->where('p.loai_phong', '=', 'PhongKhamBS');
                })
                ->orderByRaw("FIELD(hd.trang_thai_thu, 'ChuaThu', 'DaThu')")
                ->orderByDesc('hd.ma_hoa_don')
                ->select(
                    'hd.*',
                    'hs.so_thu_tu_kham',
                    'hs.ket_luan_chan_doan',
                    'hs.thoi_gian_tiep_nhan',
                    'p.so_phong',
                    'k.ten_khoa',
                    'nd_bs.ho_ten as ten_bac_si',
                    'bn.ma_benh_nhan',
                    'bn.so_the_bhyt',
                    'bn.stk_ngan_hang',
                    'nd_bn.vneid',
                    'nd_bn.ho_ten as ten_benh_nhan',
                    'nd_bn.email as email_benh_nhan',
                    'nd_bn.so_dien_thoai'
                )
                ->get();

            foreach ($invoices as $inv) {
                $inv->items = DB::table('CHI_TIET_HOA_DON')
                    ->where('ma_hoa_don', $inv->ma_hoa_don)
                    ->get();

                $inv->outside_medicines = ($inv->loai_hoa_don === 'Dot2_ThuTienKhamVaThuoc' && !empty($inv->ma_ho_so_kham))
                    ? $this->getOutsideMedicinesForRecord((string) $inv->ma_ho_so_kham)->values()
                    : [];
            }

            return response()->json([
                'status'     => 'success',
                'cls_orders' => $clsOrders,
                'invoices'   => $invoices
            ], 200);
        } catch (\Throwable $e) {
            return response()->json(['status' => 'error', 'message' => $e->getMessage()], 500);
        }
    }

    /**
     * 2. THU PHÍ DỊCH VỤ CẬN LÂM SÀNG (ĐỢT 1) -> ĐẨY SANG PHÒNG CLS & GỬI HÓA ĐƠN VỀ GMAIL BN
     */
    public function collectClsPayment(Request $request)
    {
        $maChiDinh = trim((string) ($request->ma_chi_dinh_cls ?? ''));
        $maHoSo = trim((string) ($request->ma_ho_so_kham ?? ''));
        $maKeToanNv = $this->resolveMaNhanVien($request->ma_ke_toan, 'NV26112004');
        $phuongThuc = $this->resolvePaymentMethodForDb(trim((string) ($request->phuong_thuc_thanh_toan ?: 'VNPay')));
        $stkBenhVien = trim((string) ($request->stk_benh_vien ?: '0041000888999 - Vietcombank (TTYT Phường Hải Châu)'));
        $maGiaoDich = trim((string) ($request->ma_giao_dich_ngan_hang ?: ('VCB-FT' . date('YmdHis'))));

        DB::beginTransaction();
        try {
            $query = DB::table('CHI_DINH_CAN_LAM_SANG as cd')
                ->join('DANH_MUC_CAN_LAM_SANG as dm', 'cd.ma_dich_vu_cls', '=', 'dm.ma_dich_vu_cls')
                ->where('cd.trang_thai_nop_tien', 'ChuaNop');

            if ($maChiDinh !== '') {
                $query->where('cd.ma_chi_dinh_cls', $maChiDinh);
            } elseif ($maHoSo !== '') {
                $query->where('cd.ma_ho_so_kham', $maHoSo);
            } else {
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Thiếu mã chỉ định CLS hoặc mã hồ sơ khám!'], 400);
            }

            $unpaidList = $query->select('cd.*', 'dm.ten_dich_vu_cls', 'dm.don_gia_cls')->get();
            if ($unpaidList->isEmpty()) {
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Chỉ định CLS này đã được thu phí trước đó!'], 400);
            }

            $targetHoSoId = $unpaidList[0]->ma_ho_so_kham;
            $hoSo = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->where('hs.ma_ho_so_kham', $targetHoSoId)
                ->select('hs.*', 'bn.so_the_bhyt')
                ->first();

            if ($hoSo && $request->filled('stk_ngan_hang')) {
                DB::table('BENH_NHAN')
                    ->where('ma_benh_nhan', $hoSo->ma_benh_nhan)
                    ->update($this->filterValidColumns('BENH_NHAN', [
                        'stk_ngan_hang' => trim((string) $request->stk_ngan_hang)
                    ]));
            }

            $tyLeBhyt = ($hoSo && !empty($hoSo->so_the_bhyt)) ? 0.8 : 0.0;
            $tongTienGoc = 0;

            foreach ($unpaidList as $item) {
                $tongTienGoc += (float) $item->don_gia_cls;
                DB::table('CHI_DINH_CAN_LAM_SANG')
                    ->where('ma_chi_dinh_cls', $item->ma_chi_dinh_cls)
                    ->update($this->filterValidColumns('CHI_DINH_CAN_LAM_SANG', [
                        'trang_thai_nop_tien' => 'DaNop'
                    ]));
            }

            $tienBhyt = round($tongTienGoc * $tyLeBhyt);
            $tienBn = $tongTienGoc - $tienBhyt;

            $maHoaDon = $this->generateNextCode('HOA_DON_VIEN_PHI', 'ma_hoa_don', 'HD', 3);
            DB::table('HOA_DON_VIEN_PHI')->insert($this->filterValidColumns('HOA_DON_VIEN_PHI', [
                'ma_hoa_don'             => $maHoaDon,
                'ma_ho_so_kham'          => $targetHoSoId,
                'ma_nhan_vien'           => $maKeToanNv,
                'loai_hoa_don'           => 'Dot1_ThuTienCLS',
                'tong_tien_goc'          => $tongTienGoc,
                'tien_bhyt_chi_tra'      => $tienBhyt,
                'tien_benh_nhan_tra'     => $tienBn,
                'phuong_thuc_thanh_toan' => $phuongThuc,
                'trang_thai_thu'         => 'DaThu',
                'thoi_gian_thu'          => Carbon::now('Asia/Ho_Chi_Minh'),
                'stk_benh_vien'          => $stkBenhVien,
                'ma_giao_dich_ngan_hang' => $maGiaoDich
            ]));

            $cthdCols = Schema::getColumnListing('CHI_TIET_HOA_DON');
            $cthdPk = in_array('ma_chi_tiet_hd', $cthdCols)
                ? 'ma_chi_tiet_hd'
                : (in_array('ma_ct_hoa_don', $cthdCols) ? 'ma_ct_hoa_don' : null);

            foreach ($unpaidList as $item) {
                $gia = (float) $item->don_gia_cls;
                $rowCthd = [
                    'ma_hoa_don'    => $maHoaDon,
                    'loai_hang_muc' => 'DichVuCLS',
                    'ten_hang_muc'  => $item->ten_dich_vu_cls,
                    'so_luong'      => 1,
                    'don_gia'       => $gia,
                    'thanh_tien'    => $gia
                ];
                if ($cthdPk) {
                    $rowCthd[$cthdPk] = $this->generateNextCode('CHI_TIET_HOA_DON', $cthdPk, 'CTHD', 3);
                }
                DB::table('CHI_TIET_HOA_DON')->insert($this->filterValidColumns('CHI_TIET_HOA_DON', $rowCthd));
            }

            DB::table('HO_SO_KHAM_BENH')
                ->where('ma_ho_so_kham', $targetHoSoId)
                ->update($this->filterValidColumns('HO_SO_KHAM_BENH', [
                    'trang_thai_hang_doi' => 'ChoLamCLS'
                ]));

            DB::commit();

            $mailResult = (new NotificationApiController())->sendPaymentInvoiceEmail($maHoaDon);

            return response()->json([
                'status'     => 'success',
                'ma_hoa_don' => $maHoaDon,
                'email_sent' => $mailResult['email_sent'],
                'email'      => $mailResult['email'],
                'email_note' => $mailResult['note'],
                'message'    => "Đã xác nhận thu phí Cận lâm sàng (Mã hóa đơn: #{$maHoaDon}) và chuyển bệnh nhân sang Phòng Cận lâm sàng! " . $mailResult['note']
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi thu phí CLS: ' . $e->getMessage()], 400);
        }
    }

    /**
     * 3. THU VIỆN PHÍ KHÁM LÂM SÀNG & ĐƠN THUỐC (ĐỢT 2) -> MỞ KHÓA QUẦY DƯỢC P105 & GỬI HÓA ĐƠN VỀ GMAIL BN
     */
    public function collectInvoicePayment(Request $request)
    {
        $maHoaDon = trim((string) $request->ma_hoa_don);
        $maKeToanNv = $this->resolveMaNhanVien($request->ma_ke_toan, 'NV26112004');
        $phuongThuc = $this->resolvePaymentMethodForDb(trim((string) ($request->phuong_thuc_thanh_toan ?: 'VNPay')));
        $stkBenhVien = trim((string) ($request->stk_benh_vien ?: '0041000888999 - Vietcombank (TTYT Phường Hải Châu)'));
        $maGiaoDich = trim((string) ($request->ma_giao_dich_ngan_hang ?: ('VCB-FT' . date('YmdHis'))));

        DB::beginTransaction();
        try {
            $hoaDon = DB::table('HOA_DON_VIEN_PHI')->where('ma_hoa_don', $maHoaDon)->first();
            if (!$hoaDon) {
                DB::rollBack();
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy hóa đơn viện phí!'], 404);
            }

            if ($request->filled('stk_ngan_hang') && $hoaDon->ma_ho_so_kham) {
                $hs = DB::table('HO_SO_KHAM_BENH')->where('ma_ho_so_kham', $hoaDon->ma_ho_so_kham)->first();
                if ($hs) {
                    DB::table('BENH_NHAN')
                        ->where('ma_benh_nhan', $hs->ma_benh_nhan)
                        ->update($this->filterValidColumns('BENH_NHAN', [
                            'stk_ngan_hang' => trim((string) $request->stk_ngan_hang)
                        ]));
                }
            }

            DB::table('HOA_DON_VIEN_PHI')
                ->where('ma_hoa_don', $maHoaDon)
                ->update($this->filterValidColumns('HOA_DON_VIEN_PHI', [
                    'ma_nhan_vien'           => $maKeToanNv,
                    'phuong_thuc_thanh_toan' => $phuongThuc,
                    'trang_thai_thu'         => 'DaThu',
                    'thoi_gian_thu'          => Carbon::now('Asia/Ho_Chi_Minh'),
                    'stk_benh_vien'          => $stkBenhVien,
                    'ma_giao_dich_ngan_hang' => $maGiaoDich
                ]));

            if ($hoaDon->ma_ho_so_kham) {
                DB::table('DON_THUOC')
                    ->where('ma_ho_so_kham', $hoaDon->ma_ho_so_kham)
                    ->update($this->filterValidColumns('DON_THUOC', [
                        'trang_thai_thanh_toan' => 'DaThu'
                    ]));
            }

            DB::commit();

            $outsideMeds = ($hoaDon->loai_hoa_don === 'Dot2_ThuTienKhamVaThuoc' && !empty($hoaDon->ma_ho_so_kham))
                ? $this->getOutsideMedicinesForRecord((string) $hoaDon->ma_ho_so_kham)
                : collect([]);

            $mailResult = (new NotificationApiController())->sendPaymentInvoiceEmail($maHoaDon);

            $outsideNote = '';
            if ($outsideMeds->isNotEmpty()) {
                $names = $outsideMeds->pluck('ten_thuoc')->filter()->implode(', ');
                $outsideNote = " Lưu ý: Hóa đơn không tính tiền các thuốc hết kho cần mua ngoài ({$names}).";
            }

            return response()->json([
                'status'            => 'success',
                'ma_hoa_don'        => $maHoaDon,
                'outside_medicines' => $outsideMeds->values(),
                'email_sent'        => $mailResult['email_sent'],
                'email'             => $mailResult['email'],
                'email_note'        => $mailResult['note'],
                'message'           => "Đã xác nhận thu viện phí Hóa đơn #{$maHoaDon} ({$phuongThuc}) và mở khóa cấp phát thuốc tại Quầy Dược P105!{$outsideNote} " . $mailResult['note']
            ]);
        } catch (\Throwable $e) {
            DB::rollBack();
            return response()->json(['status' => 'error', 'message' => 'Lỗi thu viện phí: ' . $e->getMessage()], 400);
        }
    }

    /**
     * Xác định cấu hình VNPay (tự động chuyển sang Cổng VNPay Sandbox nội bộ nếu chưa điền key thật trong .env)
     */
    private function getVnpayConfig(): array
    {
        $rawTmn    = trim((string) env('VNP_TMN_CODE', ''));
        $rawSecret = trim((string) env('VNP_HASH_SECRET', ''));
        $demoFlag  = filter_var(env('VNP_DEMO_MODE', false), FILTER_VALIDATE_BOOLEAN);

        $isPlaceholder = ($rawTmn === '' || $rawSecret === '' || $rawTmn === 'YOUR_TMN_CODE' || $rawSecret === 'YOUR_HASH_SECRET');
        $useLocalSim   = $demoFlag || $isPlaceholder;

        $baseApiUrl = rtrim((string) env('VNP_RETURN_URL', 'http://127.0.0.1:8000/api/accountant/vnpay-return'), '/');
        $simUrl     = preg_replace('#/vnpay-return$#', '/vnpay-sandbox-sim', $baseApiUrl);
        if (!$simUrl || $simUrl === $baseApiUrl) {
            $simUrl = 'http://127.0.0.1:8000/api/accountant/vnpay-sandbox-sim';
        }

        if ($useLocalSim) {
            return [
                'is_local_sim' => true,
                'tmn_code'     => 'TTYT_SANDBOX',
                'hash_secret'  => hash('sha256', (string) config('app.key', 'ttyt_haichau_vnpay_demo_secret_2026')),
                'vnp_url'      => $simUrl,
                'return_url'   => $baseApiUrl,
            ];
        }

        return [
            'is_local_sim' => false,
            'tmn_code'     => $rawTmn,
            'hash_secret'  => $rawSecret,
            'vnp_url'      => trim((string) env('VNP_URL', 'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html')),
            'return_url'   => $baseApiUrl,
        ];
    }

    /**
     * Ký HMAC-SHA512 theo đúng chuẩn VNPay 2.1.0
     */
    private function signVnpayParams(array $params, string $secret): array
    {
        ksort($params);
        $queryStr = '';
        $hashData = '';
        $i = 0;
        foreach ($params as $key => $value) {
            if ($i === 1) {
                $hashData .= '&' . urlencode((string) $key) . '=' . urlencode((string) $value);
            } else {
                $hashData .= urlencode((string) $key) . '=' . urlencode((string) $value);
                $i = 1;
            }
            $queryStr .= urlencode((string) $key) . '=' . urlencode((string) $value) . '&';
        }
        $secureHash = hash_hmac('sha512', $hashData, $secret);
        return [$queryStr, $secureHash];
    }

    /**
     * 4. TẠO URL THANH TOÁN VNPAY (HỖ TRỢ ĐỢT 1 THU PHÍ CLS & ĐỢT 2 THU TIỀN KHÁM/THUỐC)
     */
    public function createVnpayPayment(Request $request)
    {
        $cfg = $this->getVnpayConfig();

        $paymentType  = strtolower(trim((string) $request->input('payment_type', 'cls')));
        $maChiDinhCls = trim((string) $request->input('ma_chi_dinh_cls', ''));
        $maHoaDon     = trim((string) $request->input('ma_hoa_don', ''));
        $maHoSoKham   = trim((string) $request->input('ma_ho_so_kham', ''));
        $maKeToanNv   = $this->resolveMaNhanVien($request->input('ma_ke_toan') ?: $request->input('ma_nhan_vien'), 'NV26112004');
        $stkBenhVien  = trim((string) ($request->input('stk_benh_vien') ?: '0041000888999 - Vietcombank (TTYT Phường Hải Châu)'));
        $stkNganHang  = trim((string) $request->input('stk_ngan_hang', ''));
        $returnPage   = trim((string) $request->input('return_page_url', ''));

        if ($returnPage === '' || !preg_match('/^https?:\/\//i', $returnPage)) {
            $returnPage = trim((string) env('FRONTEND_ACCOUNTANT_URL', 'http://127.0.0.1:5500/frontend/html/accountant.html'));
        }

        $amount = (int) round((float) $request->input('amount', 0));
        $targetId = '';

        if ($paymentType === 'invoice') {
            if ($maHoaDon === '') {
                return response()->json(['status' => 'error', 'message' => 'Thiếu mã hóa đơn cần thanh toán VNPay!'], 400);
            }
            $hoaDon = DB::table('HOA_DON_VIEN_PHI')->where('ma_hoa_don', $maHoaDon)->first();
            if (!$hoaDon) {
                return response()->json(['status' => 'error', 'message' => 'Không tìm thấy hóa đơn viện phí!'], 404);
            }
            if ($hoaDon->trang_thai_thu === 'DaThu') {
                return response()->json(['status' => 'error', 'message' => "Hóa đơn #{$maHoaDon} đã được thanh toán trước đó!"], 400);
            }
            $targetId   = $maHoaDon;
            $maHoSoKham = $maHoSoKham ?: (string) ($hoaDon->ma_ho_so_kham ?? '');
            $amount     = (int) round((float) ($hoaDon->tien_benh_nhan_tra ?? $amount));
        } else {
            $paymentType = 'cls';
            $query = DB::table('CHI_DINH_CAN_LAM_SANG as cd')
                ->join('DANH_MUC_CAN_LAM_SANG as dm', 'cd.ma_dich_vu_cls', '=', 'dm.ma_dich_vu_cls')
                ->where('cd.trang_thai_nop_tien', 'ChuaNop');

            if ($maChiDinhCls !== '') {
                $query->where('cd.ma_chi_dinh_cls', $maChiDinhCls);
                $targetId = $maChiDinhCls;
            } elseif ($maHoSoKham !== '') {
                $query->where('cd.ma_ho_so_kham', $maHoSoKham);
                $targetId = $maHoSoKham;
            } else {
                return response()->json(['status' => 'error', 'message' => 'Thiếu mã chỉ định CLS cần thanh toán VNPay!'], 400);
            }

            $unpaidList = $query->select('cd.*', 'dm.don_gia_cls')->get();
            if ($unpaidList->isEmpty()) {
                return response()->json(['status' => 'error', 'message' => 'Chỉ định CLS này đã được thu phí trước đó!'], 400);
            }

            $targetHoSoId = (string) $unpaidList[0]->ma_ho_so_kham;
            $maHoSoKham   = $targetHoSoId;
            $hoSo = DB::table('HO_SO_KHAM_BENH as hs')
                ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
                ->where('hs.ma_ho_so_kham', $targetHoSoId)
                ->select('bn.so_the_bhyt')
                ->first();

            $tyLeBhyt    = ($hoSo && !empty($hoSo->so_the_bhyt)) ? 0.8 : 0.0;
            $tongTienGoc = $unpaidList->sum(fn ($item) => (float) $item->don_gia_cls);
            $tienBhyt    = round($tongTienGoc * $tyLeBhyt);
            $amount      = (int) round($tongTienGoc - $tienBhyt);
        }

        if ($amount <= 0) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Khoản viện phí này có số tiền bệnh nhân phải trả là 0đ nên không cần thanh toán qua VNPay. Vui lòng chọn "Tiền mặt tại Quầy" để xác nhận xuất hóa đơn!'
            ], 400);
        }

        if ($amount < 5000) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Cổng thanh toán VNPay yêu cầu giá trị giao dịch tối thiểu từ 5.000đ trở lên. Với số tiền nhỏ hơn 5.000đ, vui lòng chọn "Tiền mặt tại Quầy"!'
            ], 400);
        }

        $now = Carbon::now('Asia/Ho_Chi_Minh');
        $prefix = ($paymentType === 'invoice') ? 'HD' : 'CLS';
        $safeTarget = preg_replace('/[^A-Za-z0-9]/', '', $targetId) ?: 'ITEM';
        $vnpTxnRef = "{$prefix}_{$safeTarget}_" . $now->format('YmdHis') . random_int(10, 99);

        Cache::put("vnpay_txn_{$vnpTxnRef}", [
            'payment_type'    => $paymentType,
            'prefix'          => $prefix,
            'ma_chi_dinh_cls' => $maChiDinhCls,
            'ma_hoa_don'      => $maHoaDon,
            'ma_ho_so_kham'   => $maHoSoKham,
            'ma_ke_toan'      => $maKeToanNv,
            'stk_benh_vien'   => $stkBenhVien,
            'stk_ngan_hang'   => $stkNganHang,
            'return_page_url' => $returnPage,
            'amount'          => $amount,
        ], $now->copy()->addMinutes(45));

        $orderInfo = $this->toAsciiOrderInfo(
            (string) ($request->input('order_info') ?: "TTYT Hai Chau thu vien phi {$prefix} {$targetId}")
        );

        $ipAddr = (string) ($request->ip() ?: '127.0.0.1');
        if ($ipAddr === '::1' || str_contains($ipAddr, ':')) {
            $ipAddr = '127.0.0.1';
        }

        $inputData = [
            'vnp_Version'    => '2.1.0',
            'vnp_TmnCode'    => $cfg['tmn_code'],
            'vnp_Amount'     => $amount * 100,
            'vnp_Command'    => 'pay',
            'vnp_CreateDate' => $now->format('YmdHis'),
            'vnp_CurrCode'   => 'VND',
            'vnp_IpAddr'     => $ipAddr,
            'vnp_Locale'     => 'vn',
            'vnp_OrderInfo'  => $orderInfo,
            'vnp_OrderType'  => 'billpayment',
            'vnp_ReturnUrl'  => $cfg['return_url'],
            'vnp_TxnRef'     => $vnpTxnRef,
            'vnp_ExpireDate' => $now->copy()->addMinutes(15)->format('YmdHis'),
        ];

        [$queryStr, $vnpSecureHash] = $this->signVnpayParams($inputData, $cfg['hash_secret']);
        $paymentUrl = $cfg['vnp_url'] . '?' . $queryStr . 'vnp_SecureHash=' . $vnpSecureHash;

        return response()->json([
            'status'       => 'success',
            'payment_url'  => $paymentUrl,
            'txn_ref'      => $vnpTxnRef,
            'amount'       => $amount,
            'is_local_sim' => $cfg['is_local_sim'],
        ]);
    }

    /**
     * 4b. CỔNG THANH TOÁN VNPAY SANDBOX NỘI BỘ (TỰ ĐỘNG CHẠY KHI CHƯA ĐIỀN KEY THẬT TRONG .env)
     *     Ký lại phản hồi bằng HMAC-SHA512 và điều hướng về đúng /api/accountant/vnpay-return
     */
    public function vnpaySandboxSimulator(Request $request)
    {
        $cfg = $this->getVnpayConfig();

        $vnpAmount    = (int) $request->query('vnp_Amount', 0);
        $amountVnd    = (int) round($vnpAmount / 100);
        $vnpTxnRef    = (string) $request->query('vnp_TxnRef', '');
        $vnpOrderInfo = (string) $request->query('vnp_OrderInfo', 'TTYT Hai Chau thu vien phi');
        $vnpTmnCode   = (string) $request->query('vnp_TmnCode', $cfg['tmn_code']);
        $vnpReturnUrl = (string) $request->query('vnp_ReturnUrl', $cfg['return_url']);
        $now          = Carbon::now('Asia/Ho_Chi_Minh');

        // Tạo sẵn 2 URL callback đã ký chuẩn HMAC-SHA512: Thành công (00) và Hủy giao dịch (24)
        $buildCallbackUrl = function (string $respCode, string $bankCode) use ($vnpAmount, $vnpOrderInfo, $vnpTmnCode, $vnpTxnRef, $vnpReturnUrl, $now, $cfg) {
            $params = [
                'vnp_Amount'            => $vnpAmount,
                'vnp_BankCode'          => $bankCode,
                'vnp_BankTranNo'        => $bankCode . $now->format('YmdHis'),
                'vnp_CardType'          => 'ATM',
                'vnp_OrderInfo'         => $vnpOrderInfo,
                'vnp_PayDate'           => $now->format('YmdHis'),
                'vnp_ResponseCode'      => $respCode,
                'vnp_TmnCode'           => $vnpTmnCode,
                'vnp_TransactionNo'     => $now->format('ymdHis') . random_int(10, 99),
                'vnp_TransactionStatus' => $respCode,
                'vnp_TxnRef'            => $vnpTxnRef,
            ];
            [$qStr, $hash] = $this->signVnpayParams($params, $cfg['hash_secret']);
            return $vnpReturnUrl . '?' . $qStr . 'vnp_SecureHash=' . $hash;
        };

        $successUrl = $buildCallbackUrl('00', 'NCB');
        $cancelUrl  = $buildCallbackUrl('24', 'NCB');

        $safeOrderInfo = htmlspecialchars($vnpOrderInfo, ENT_QUOTES, 'UTF-8');
        $safeTxnRef    = htmlspecialchars($vnpTxnRef, ENT_QUOTES, 'UTF-8');
        $safeAmount    = number_format($amountVnd, 0, ',', '.') . ' VND';
        $jsSuccessUrl  = json_encode($successUrl, JSON_UNESCAPED_SLASHES | JSON_HEX_TAG);
        $safeCancel    = htmlspecialchars($cancelUrl, ENT_QUOTES, 'UTF-8');

        $html = <<<HTML
<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Cổng Thanh Toán VNPAY Sandbox - TTYT Phường Hải Châu</title>
<style>
  * { box-sizing: border-box; font-family: 'Segoe UI', Arial, sans-serif; }
  body { margin: 0; background: #f1f5f9; color: #0f172a; min-height: 100vh; display: flex; flex-direction: column; }
  .topbar { background: #fff; border-bottom: 1px solid #e2e8f0; padding: 14px 24px; display: flex; align-items: center; justify-content: space-between; }
  .logo { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 20px; letter-spacing: .5px; }
  .logo .vn { color: #e11d48; } .logo .pay { color: #0284c7; }
  .badge { background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; padding: 4px 10px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .wrap { max-width: 860px; width: 100%; margin: 28px auto; padding: 0 16px; display: grid; grid-template-columns: 1fr 1.25fr; gap: 20px; }
  @media (max-width: 720px) { .wrap { grid-template-columns: 1fr; } }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 16px; padding: 22px; box-shadow: 0 8px 24px rgba(15,23,42,.06); }
  .card h3 { margin: 0 0 14px; font-size: 15px; color: #0f172a; border-bottom: 1px solid #f1f5f9; padding-bottom: 10px; }
  .row { display: flex; justify-content: space-between; gap: 10px; padding: 8px 0; font-size: 13px; border-bottom: 1px dashed #e2e8f0; }
  .row:last-child { border-bottom: none; }
  .row .lbl { color: #64748b; } .row .val { font-weight: 700; text-align: right; }
  .amount { font-size: 22px; font-weight: 800; color: #0284c7; margin-top: 6px; }
  .field { margin-bottom: 12px; }
  .field label { display: block; font-size: 12px; font-weight: 700; color: #334155; margin-bottom: 5px; }
  .field input, .field select { width: 100%; height: 40px; padding: 0 12px; border: 1px solid #cbd5e1; border-radius: 10px; font-size: 13px; font-weight: 600; color: #0f172a; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .hint { background: #f0f9ff; border: 1px solid #bae6fd; border-radius: 10px; padding: 10px 12px; font-size: 11.5px; color: #0c4a6e; margin-bottom: 14px; line-height: 1.5; }
  .actions { display: flex; gap: 10px; margin-top: 16px; }
  .btn { flex: 1; height: 44px; border-radius: 10px; font-weight: 800; font-size: 13px; border: 0; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }
  .btn-cancel { background: #f1f5f9; color: #475569; }
  .btn-cancel:hover { background: #e2e8f0; }
  .btn-pay { background: linear-gradient(90deg, #0284c7, #0369a1); color: #fff; box-shadow: 0 6px 16px rgba(2,132,199,.28); }
  .btn-pay:hover { filter: brightness(1.06); }
  .err { color: #dc2626; font-size: 12px; font-weight: 700; margin-top: 6px; display: none; }
</style>
</head>
<body>
  <div class="topbar">
    <div class="logo"><span class="vn">VN</span><span class="pay">PAY</span> <span style="font-size:13px;color:#64748b;font-weight:600;">Cổng Thanh Toán Viện Phí</span></div>
    <span class="badge">SANDBOX TEST MODE</span>
  </div>

  <div class="wrap">
    <div class="card">
      <h3>Thông tin đơn hàng</h3>
      <div class="row"><span class="lbl">Đơn vị thụ hưởng</span><span class="val">TTYT Phường Hải Châu</span></div>
      <div class="row"><span class="lbl">Mã giao dịch</span><span class="val" style="font-family:monospace;font-size:12px;">{$safeTxnRef}</span></div>
      <div class="row"><span class="lbl">Nội dung</span><span class="val">{$safeOrderInfo}</span></div>
      <div class="row"><span class="lbl">Tiền tệ</span><span class="val">VND</span></div>
      <div style="margin-top:12px;padding-top:12px;border-top:2px solid #e2e8f0;">
        <div style="font-size:12px;color:#64748b;font-weight:700;">Tổng số tiền thanh toán</div>
        <div class="amount">{$safeAmount}</div>
      </div>
    </div>

    <div class="card">
      <h3>Thanh toán qua Thẻ nội địa / Tài khoản ngân hàng</h3>
      <div class="hint">
        Môi trường <b>VNPAY Sandbox Test</b> đã điền sẵn thẻ thử nghiệm <b>NCB</b> (OTP: <b>123456</b>). Điền <code>VNP_TMN_CODE</code> và <code>VNP_HASH_SECRET</code> thật vào <code>backend/.env</code> khi muốn kết nối trực tiếp máy chủ sandbox.vnpayment.vn.
      </div>
      <form id="vnp-sim-form">
        <div class="field">
          <label>Ngân hàng thanh toán</label>
          <select id="sim-bank">
            <option value="NCB" selected>Ngân hàng Quốc Dân (NCB - Thẻ Test Sandbox)</option>
            <option value="VCB">Vietcombank (VCB)</option>
            <option value="MB">MB Bank</option>
            <option value="STB">Sacombank</option>
          </select>
        </div>
        <div class="field">
          <label>Số thẻ *</label>
          <input id="sim-card" type="text" value="9704198526191432198" required/>
        </div>
        <div class="grid2">
          <div class="field">
            <label>Tên chủ thẻ *</label>
            <input id="sim-holder" type="text" value="NGUYEN VAN A" required/>
          </div>
          <div class="field">
            <label>Ngày phát hành *</label>
            <input id="sim-date" type="text" value="07/15" required/>
          </div>
        </div>
        <div class="field">
          <label>Mã xác thực OTP (Mặc định: 123456) *</label>
          <input id="sim-otp" type="text" value="123456" required/>
          <div id="sim-err" class="err">Mã OTP không đúng! Vui lòng nhập 123456.</div>
        </div>
        <div class="actions">
          <a href="{$safeCancel}" class="btn btn-cancel">Hủy thanh toán</a>
          <button type="submit" class="btn btn-pay">Xác nhận thanh toán</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    document.getElementById('vnp-sim-form').addEventListener('submit', function(e) {
      e.preventDefault();
      var otp = (document.getElementById('sim-otp').value || '').trim();
      var err = document.getElementById('sim-err');
      if (otp !== '123456') {
        err.style.display = 'block';
        return;
      }
      err.style.display = 'none';
      window.location.href = {$jsSuccessUrl};
    });
  </script>
</body>
</html>
HTML;

        return response($html, 200)->header('Content-Type', 'text/html; charset=UTF-8');
    }

    /**
     * 5. NHẬN KẾT QUẢ VNPAY TRẢ VỀ, XÁC THỰC CHỮ KÝ HMAC-SHA512 & CHỐT THU TIỀN TRONG MYSQL
     */
    public function vnpayReturn(Request $request)
    {
        $cfg = $this->getVnpayConfig();
        $defaultFrontend = trim((string) env('FRONTEND_ACCOUNTANT_URL', 'http://127.0.0.1:5500/frontend/html/accountant.html'));
        $vnpHashSecret   = $cfg['hash_secret'];

        $inputData = [];
        foreach ($request->query() as $key => $value) {
            if (str_starts_with((string) $key, 'vnp_')) {
                $inputData[$key] = $value;
            }
        }

        $vnpSecureHash = (string) ($inputData['vnp_SecureHash'] ?? '');
        unset($inputData['vnp_SecureHash'], $inputData['vnp_SecureHashType']);
        [, $calculatedHash] = $this->signVnpayParams($inputData, $vnpHashSecret);

        $txnRef            = (string) ($inputData['vnp_TxnRef'] ?? '');
        $responseCode      = (string) ($inputData['vnp_ResponseCode'] ?? '99');
        $transactionStatus = (string) ($inputData['vnp_TransactionStatus'] ?? '00');
        $bankTransNo       = (string) ($inputData['vnp_TransactionNo'] ?? date('YmdHis'));
        $paidAmount        = isset($inputData['vnp_Amount']) ? (int) round(((int) $inputData['vnp_Amount']) / 100) : 0;

        $meta = $txnRef !== '' ? Cache::get("vnpay_txn_{$txnRef}") : null;
        $frontendUrl = (is_array($meta) && !empty($meta['return_page_url']))
            ? (string) $meta['return_page_url']
            : $defaultFrontend;

        if ($vnpHashSecret === '' || $vnpSecureHash === '' || !hash_equals(strtolower($calculatedHash), strtolower($vnpSecureHash))) {
            $q = http_build_query([
                'vnpay_status' => 'invalid_signature',
                'code'         => '97',
            ]);
            return redirect()->away("{$frontendUrl}?{$q}");
        }

        if ($responseCode !== '00' || ($transactionStatus !== '' && $transactionStatus !== '00')) {
            $q = http_build_query([
                'vnpay_status' => 'failed',
                'code'         => $responseCode,
                'txn_ref'      => $txnRef,
            ]);
            return redirect()->away("{$frontendUrl}?{$q}");
        }

        $parts        = explode('_', $txnRef);
        $prefix       = is_array($meta) ? ($meta['prefix'] ?? 'CLS') : ($parts[0] ?? 'CLS');
        $paymentType  = is_array($meta) ? ($meta['payment_type'] ?? ($prefix === 'HD' ? 'invoice' : 'cls')) : ($prefix === 'HD' ? 'invoice' : 'cls');
        $maChiDinhCls = is_array($meta) ? (string) ($meta['ma_chi_dinh_cls'] ?? '') : ($prefix === 'CLS' ? ($parts[1] ?? '') : '');
        $maHoaDon     = is_array($meta) ? (string) ($meta['ma_hoa_don'] ?? '') : ($prefix === 'HD' ? ($parts[1] ?? '') : '');
        $maHoSoKham   = is_array($meta) ? (string) ($meta['ma_ho_so_kham'] ?? '') : '';
        $maKeToan     = is_array($meta) ? (string) ($meta['ma_ke_toan'] ?? 'NV26112004') : 'NV26112004';
        $stkBenhVien  = is_array($meta) ? (string) ($meta['stk_benh_vien'] ?? '0041000888999 - Vietcombank (TTYT Phường Hải Châu)') : '0041000888999 - Vietcombank (TTYT Phường Hải Châu)';
        $stkNganHang  = is_array($meta) ? (string) ($meta['stk_ngan_hang'] ?? '') : '';

        $vnpTxCode = 'VNP-' . $bankTransNo;
        $resultMaHoaDon = $maHoaDon;
        $emailSent = false;
        $emailNote = '';

        try {
            if ($paymentType === 'invoice' && $maHoaDon !== '') {
                $existingHd = DB::table('HOA_DON_VIEN_PHI')->where('ma_hoa_don', $maHoaDon)->first();
                if ($existingHd && $existingHd->trang_thai_thu === 'DaThu') {
                    $resultMaHoaDon = $maHoaDon;
                    $emailNote = 'Giao dịch VNPay đã được ghi nhận trước đó.';
                } else {
                    $subReq = Request::create('/api/accountant/collect-invoice', 'POST', [
                        'ma_hoa_don'             => $maHoaDon,
                        'ma_ke_toan'             => $maKeToan,
                        'phuong_thuc_thanh_toan' => 'VNPay',
                        'stk_benh_vien'          => $stkBenhVien,
                        'stk_ngan_hang'          => $stkNganHang,
                        'ma_giao_dich_ngan_hang' => $vnpTxCode,
                    ]);
                    $resp = $this->collectInvoicePayment($subReq);
                    $respData = $resp->getData(true);
                    if (($respData['status'] ?? '') !== 'success') {
                        $q = http_build_query([
                            'vnpay_status' => 'error',
                            'msg'          => $respData['message'] ?? 'Lỗi cập nhật hóa đơn sau khi thanh toán VNPay!',
                        ]);
                        return redirect()->away("{$frontendUrl}?{$q}");
                    }
                    $resultMaHoaDon = (string) ($respData['ma_hoa_don'] ?? $maHoaDon);
                    $emailSent = !empty($respData['email_sent']);
                    $emailNote = (string) ($respData['email_note'] ?? '');
                }
            } elseif ($maChiDinhCls !== '' || $maHoSoKham !== '') {
                $alreadyPaidCls = $maChiDinhCls !== ''
                    ? DB::table('CHI_DINH_CAN_LAM_SANG')
                        ->where('ma_chi_dinh_cls', $maChiDinhCls)
                        ->where('trang_thai_nop_tien', 'DaNop')
                        ->first()
                    : null;

                if ($alreadyPaidCls) {
                    $existingInv = DB::table('HOA_DON_VIEN_PHI')
                        ->where('ma_ho_so_kham', $alreadyPaidCls->ma_ho_so_kham)
                        ->where('loai_hoa_don', 'Dot1_ThuTienCLS')
                        ->orderByDesc('ma_hoa_don')
                        ->first();
                    $resultMaHoaDon = $existingInv ? (string) $existingInv->ma_hoa_don : '';
                    $maHoSoKham = (string) $alreadyPaidCls->ma_ho_so_kham;
                    $emailNote = 'Giao dịch VNPay đã được ghi nhận trước đó.';
                } else {
                    $subReq = Request::create('/api/accountant/collect-cls', 'POST', [
                        'ma_chi_dinh_cls'        => $maChiDinhCls,
                        'ma_ho_so_kham'          => $maHoSoKham,
                        'ma_ke_toan'             => $maKeToan,
                        'phuong_thuc_thanh_toan' => 'VNPay',
                        'stk_benh_vien'          => $stkBenhVien,
                        'stk_ngan_hang'          => $stkNganHang,
                        'ma_giao_dich_ngan_hang' => $vnpTxCode,
                    ]);
                    $resp = $this->collectClsPayment($subReq);
                    $respData = $resp->getData(true);
                    if (($respData['status'] ?? '') !== 'success') {
                        $q = http_build_query([
                            'vnpay_status' => 'error',
                            'msg'          => $respData['message'] ?? 'Lỗi cập nhật phí CLS sau khi thanh toán VNPay!',
                        ]);
                        return redirect()->away("{$frontendUrl}?{$q}");
                    }
                    $resultMaHoaDon = (string) ($respData['ma_hoa_don'] ?? '');
                    $emailSent = !empty($respData['email_sent']);
                    $emailNote = (string) ($respData['email_note'] ?? '');
                }
            }

            if ($txnRef !== '') {
                Cache::forget("vnpay_txn_{$txnRef}");
            }

            $q = http_build_query([
                'vnpay_status'    => 'success',
                'type'            => $prefix,
                'ma_hoa_don'      => $resultMaHoaDon,
                'ma_chi_dinh_cls' => $maChiDinhCls,
                'ma_ho_so_kham'   => $maHoSoKham,
                'txn_no'          => $vnpTxCode,
                'amount'          => $paidAmount,
                'email_sent'      => $emailSent ? '1' : '0',
                'email_note'      => $emailNote,
            ]);

            return redirect()->away("{$frontendUrl}?{$q}");
        } catch (\Throwable $e) {
            $q = http_build_query([
                'vnpay_status' => 'error',
                'msg'          => 'Lỗi xử lý kết quả VNPay: ' . $e->getMessage(),
            ]);
            return redirect()->away("{$frontendUrl}?{$q}");
        }
    }
}