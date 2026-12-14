<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Schema;
use Carbon\Carbon;

class NotificationApiController extends Controller
{
    /**
     * Tự động sinh mã khóa chính Chữ + Số tiếp theo (TB001, TB002, TB003...)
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
     * Tự động khởi tạo bảng THONG_BAO với ma_thong_bao và ma_nguoi_dung nếu chưa có
     */
    private function ensureNotificationTableExists(): void
    {
        if (!Schema::hasTable('THONG_BAO')) {
            DB::statement("
                CREATE TABLE IF NOT EXISTS THONG_BAO (
                    ma_thong_bao VARCHAR(20) PRIMARY KEY,
                    ma_nguoi_dung VARCHAR(20) NOT NULL,
                    loai_thong_bao VARCHAR(50) DEFAULT 'NhacLichHen',
                    tieu_de VARCHAR(255) NOT NULL,
                    noi_dung TEXT NOT NULL,
                    ngay_tao DATETIME DEFAULT CURRENT_TIMESTAMP,
                    CONSTRAINT fk_thongbao_nguoidung
                        FOREIGN KEY (ma_nguoi_dung) REFERENCES NGUOI_DUNG(ma_nguoi_dung)
                        ON DELETE CASCADE ON UPDATE CASCADE
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            ");
        }
    }

    /**
     * Hàm dùng chung: Lưu thông báo vào bảng THONG_BAO (ma_thong_bao, ma_nguoi_dung) và gửi về Gmail
     */
    private function createAndSendEmailNotification(
        string $maNguoiDung,
        string $loaiThongBao,
        string $tieuDe,
        string $noiDungText,
        ?string $emailNguoiNhan = null,
        ?string $hoTenNguoiNhan = null
    ): array {
        $this->ensureNotificationTableExists();

        if (!$emailNguoiNhan || !$hoTenNguoiNhan) {
            $user = DB::table('NGUOI_DUNG')->where('ma_nguoi_dung', $maNguoiDung)->first();
            if ($user) {
                $emailNguoiNhan = $emailNguoiNhan ?: $user->email;
                $hoTenNguoiNhan = $hoTenNguoiNhan ?: $user->ho_ten;
            }
        }

        $emailSent = false;
        $emailError = null;

        if (!empty($emailNguoiNhan) && filter_var($emailNguoiNhan, FILTER_VALIDATE_EMAIL)) {
            try {
                $badgeTitle = $loaiThongBao === 'UuDai'
                    ? '🎁 CHƯƠNG TRÌNH ƯU ĐÃI & CHĂM SÓC SỨC KHỎE'
                    : '⏰ NHẮC NHỞ LỊCH HẸN KHÁM BỆNH';

                $headerBg = $loaiThongBao === 'UuDai'
                    ? 'linear-gradient(135deg, #0284c7 0%, #0d9488 100%)'
                    : 'linear-gradient(135deg, #0d9488 0%, #059669 100%)';

                $htmlBody = "
                <div style='font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #cbe4ec; border-radius: 16px; overflow: hidden; background: #ffffff;'>
                    <div style='background: {$headerBg}; color: #ffffff; padding: 24px; text-align: center;'>
                        <div style='font-size: 11px; font-weight: bold; letter-spacing: 1px; opacity: 0.9;'>{$badgeTitle}</div>
                        <h2 style='margin: 8px 0 4px; font-size: 20px;'>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</h2>
                        <p style='margin: 0; font-size: 12px; opacity: 0.9;'>Sở Y Tế TP. Đà Nẵng • Đường dây nóng 24/7: (0236) 3822 292</p>
                    </div>
                    <div style='padding: 24px; color: #334155; font-size: 14px; line-height: 1.6;'>
                        <p style='margin-top: 0;'>Xin chào Quý bệnh nhân <b>" . htmlspecialchars($hoTenNguoiNhan ?: 'Quý khách') . "</b>,</p>
                        <div style='padding: 16px; border-radius: 12px; background: #f0fdfa; border-left: 4px solid #0d9488; margin: 16px 0;'>
                            <h3 style='margin: 0 0 8px; color: #0f766e; font-size: 16px;'>" . htmlspecialchars($tieuDe) . "</h3>
                            <div style='white-space: pre-line; color: #1e293b;'>" . nl2br(htmlspecialchars($noiDungText)) . "</div>
                        </div>
                        <p style='font-size: 13px; color: #64748b;'>
                            📍 <b>Địa điểm tiếp đón:</b> Quầy Tiếp Nhận & Khám Sàng Lọc P101 – Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng.<br/>
                            🪪 <b>Lưu ý khi đi khám:</b> Vui lòng mang theo Thẻ CCCD gắn chip (hoặc ứng dụng VNeID) và Thẻ BHYT (nếu có) để được ưu tiên lấy số nhanh.
                        </p>
                        <hr style='border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;'/>
                        <p style='font-size: 12px; color: #94a3b8; text-align: center; margin-bottom: 0;'>
                            Email này được gửi tự động từ Hệ thống Quản lý Khám chữa bệnh (HIS) - TTYT Phường Hải Châu.
                        </p>
                    </div>
                </div>";

                Mail::html($htmlBody, function ($message) use ($emailNguoiNhan, $hoTenNguoiNhan, $tieuDe) {
                    $message->to($emailNguoiNhan, $hoTenNguoiNhan ?: 'Bệnh nhân')
                            ->subject('[TTYT Phường Hải Châu] ' . $tieuDe);
                });

                $emailSent = true;
            } catch (\Throwable $e) {
                $emailError = $e->getMessage();
            }
        }

        $maThongBao = $this->generateNextCode('THONG_BAO', 'ma_thong_bao', 'TB', 3);

        DB::table('THONG_BAO')->insert([
            'ma_thong_bao'   => $maThongBao,
            'ma_nguoi_dung'  => $maNguoiDung,
            'loai_thong_bao' => $loaiThongBao,
            'tieu_de'        => $tieuDe,
            'noi_dung'       => $noiDungText,
            'ngay_tao'       => Carbon::now('Asia/Ho_Chi_Minh')
        ]);

        return [
            'ma_thong_bao' => $maThongBao,
            'email_sent'   => $emailSent,
            'email'        => $emailNguoiNhan,
            'email_error'  => $emailError
        ];
    }

    /**
     * 0. GỬI HÓA ĐƠN THANH TOÁN VIỆN PHÍ (CLS ĐỢT 1 / PHÍ KHÁM & THUỐC ĐỢT 2) VỀ GMAIL BỆNH NHÂN
     */
    public function sendPaymentInvoiceEmail(string $maHoaDon): array
    {
        $this->ensureNotificationTableExists();

        $hd = DB::table('HOA_DON_VIEN_PHI as hd')
            ->join('HO_SO_KHAM_BENH as hs', 'hd.ma_ho_so_kham', '=', 'hs.ma_ho_so_kham')
            ->join('BENH_NHAN as bn', 'hs.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
            ->leftJoin('NGUOI_DUNG as nd', 'bn.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
            ->leftJoin('NHAN_VIEN as nv_bs', 'hs.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
            ->leftJoin('KHOA as k', 'nv_bs.ma_khoa', '=', 'k.ma_khoa')
            ->where('hd.ma_hoa_don', trim($maHoaDon))
            ->select(
                'hd.*',
                'hs.ma_benh_nhan',
                'hs.ket_luan_chan_doan',
                'bn.so_the_bhyt',
                'bn.stk_ngan_hang',
                'nd.ma_nguoi_dung',
                'nd.ho_ten as ten_benh_nhan',
                'nd.email as email_benh_nhan',
                'nd.vneid',
                'k.ten_khoa'
            )
            ->first();

        if (!$hd) {
            return [
                'email_sent' => false,
                'email'      => null,
                'note'       => 'Không tìm thấy dữ liệu hóa đơn để gửi Gmail.'
            ];
        }

        $isCls = $hd->loai_hoa_don === 'Dot1_ThuTienCLS';
        $loaiLabel = $isCls
            ? 'Cận lâm sàng (Đợt 1)'
            : 'Phí khám & Đơn thuốc (Đợt 2)';

        $ptttMap = [
            'ChuyenKhoan_VietQR' => 'Chuyển khoản VietQR',
            'ViDienTu_VNeID'     => 'Ví điện tử VNeID',
            'TienMat'            => 'Tiền mặt tại Quầy P104',
        ];
        $ptttLabel = $ptttMap[$hd->phuong_thuc_thanh_toan ?? ''] ?? ($hd->phuong_thuc_thanh_toan ?: 'Chuyển khoản VietQR');

        $items = DB::table('CHI_TIET_HOA_DON')
            ->where('ma_hoa_don', $hd->ma_hoa_don)
            ->get();

        // Nếu là Đợt 2 (Phí khám & Thuốc), lấy thêm danh sách chi tiết từng loại thuốc trong đơn
        $prescriptionItems = collect([]);
        if (!$isCls) {
            $donThuoc = DB::table('DON_THUOC')->where('ma_ho_so_kham', $hd->ma_ho_so_kham)->first();
            if ($donThuoc) {
                $prescriptionItems = DB::table('CHI_TIET_DON_THUOC as ct')
                    ->join('DANH_MUC_THUOC as t', 'ct.ma_thuoc', '=', 't.ma_thuoc')
                    ->where('ct.ma_don_thuoc', $donThuoc->ma_don_thuoc)
                    ->select('ct.*', 't.ten_thuoc', 't.don_vi_tinh')
                    ->get();
            }
        }

        $fmt = fn($num) => number_format((float) $num, 0, ',', '.') . 'đ';
        $esc = fn($str) => htmlspecialchars((string) ($str ?? ''), ENT_QUOTES, 'UTF-8');

        $tenBn = $hd->ten_benh_nhan ?: 'Quý bệnh nhân';
        $email = trim((string) ($hd->email_benh_nhan ?? ''));
        $thoiGianThu = $hd->thoi_gian_thu ?: Carbon::now('Asia/Ho_Chi_Minh')->format('Y-m-d H:i:s');
        $hasBhyt = !empty($hd->so_the_bhyt);
        $bhytText = $hasBhyt ? ($hd->so_the_bhyt . ' (Hưởng 80%)') : 'Không áp dụng BHYT';
        $stkVien = $hd->stk_benh_vien ?: '0041000888999 - Vietcombank (TTYT Phường Hải Châu)';

        // Dựng các dòng bảng Chi tiết hạng mục thanh toán
        $itemsHtml = '';
        if ($items->isNotEmpty()) {
            foreach ($items as $idx => $it) {
                $stt = $idx + 1;
                $itemsHtml .= "
                    <tr>
                        <td style='padding:8px; border:1px solid #e2e8f0; text-align:center;'>{$stt}</td>
                        <td style='padding:8px; border:1px solid #e2e8f0; font-weight:bold; color:#0f172a;'>{$esc($it->ten_hang_muc)}</td>
                        <td style='padding:8px; border:1px solid #e2e8f0; text-align:center;'>" . (int) $it->so_luong . "</td>
                        <td style='padding:8px; border:1px solid #e2e8f0; text-align:right;'>{$fmt($it->don_gia)}</td>
                        <td style='padding:8px; border:1px solid #e2e8f0; text-align:right; font-weight:bold; color:#0f766e;'>{$fmt($it->thanh_tien)}</td>
                    </tr>";
            }
        } else {
            $fallbackName = $isCls ? 'Dịch vụ Cận lâm sàng chỉ định' : ('Công khám & Đơn thuốc ' . ($hd->ten_khoa ?: 'Chuyên khoa'));
            $itemsHtml = "
                <tr>
                    <td style='padding:8px; border:1px solid #e2e8f0; text-align:center;'>1</td>
                    <td style='padding:8px; border:1px solid #e2e8f0; font-weight:bold; color:#0f172a;'>{$esc($fallbackName)}</td>
                    <td style='padding:8px; border:1px solid #e2e8f0; text-align:center;'>1</td>
                    <td style='padding:8px; border:1px solid #e2e8f0; text-align:right;'>{$fmt($hd->tong_tien_goc)}</td>
                    <td style='padding:8px; border:1px solid #e2e8f0; text-align:right; font-weight:bold; color:#0f766e;'>{$fmt($hd->tong_tien_goc)}</td>
                </tr>";
        }

        // Dựng bảng Chi tiết đơn thuốc (chỉ hiện ở Đợt 2 khi có thuốc kê đơn)
        $presBlockHtml = '';
        if ($prescriptionItems->isNotEmpty()) {
            $presRows = '';
            foreach ($prescriptionItems as $med) {
                $medTotal = (float) $med->so_luong * (float) $med->don_gia_luc_ke;
                $presRows .= "
                    <tr>
                        <td style='padding:7px 8px; border:1px solid #ccfbf1;'>
                            <b style='color:#0f172a;'>{$esc($med->ten_thuoc)}</b><br/>
                            <span style='font-size:11px; color:#64748b;'>{$esc($med->lieu_dung_huong_dan)}</span>
                        </td>
                        <td style='padding:7px 8px; border:1px solid #ccfbf1; text-align:center;'>" . (int) $med->so_luong . " {$esc($med->don_vi_tinh)}</td>
                        <td style='padding:7px 8px; border:1px solid #ccfbf1; text-align:right;'>{$fmt($med->don_gia_luc_ke)}</td>
                        <td style='padding:7px 8px; border:1px solid #ccfbf1; text-align:right; font-weight:bold; color:#0f766e;'>{$fmt($medTotal)}</td>
                    </tr>";
            }

            $presBlockHtml = "
                <h3 style='margin:18px 0 8px; font-size:14px; color:#0f766e;'>Chi tiết đơn thuốc điều trị ngoại trú</h3>
                <table width='100%' cellpadding='0' cellspacing='0' style='border-collapse:collapse; font-size:12px; margin-bottom:16px;'>
                    <thead>
                        <tr style='background:#f0fdfa; color:#115e59;'>
                            <th style='padding:8px; border:1px solid #99f6e4; text-align:left;'>Tên thuốc & Liều dùng</th>
                            <th style='padding:8px; border:1px solid #99f6e4; text-align:center;' width='16%'>Số lượng</th>
                            <th style='padding:8px; border:1px solid #99f6e4; text-align:right;' width='20%'>Đơn giá</th>
                            <th style='padding:8px; border:1px solid #99f6e4; text-align:right;' width='22%'>Thành tiền</th>
                        </tr>
                    </thead>
                    <tbody>{$presRows}</tbody>
                </table>";
        }

        $nextStepNote = $isCls
            ? "Quý bệnh nhân vui lòng mang mã hóa đơn này đến khu <b>Cận lâm sàng (Phòng P201–P206)</b> để thực hiện kỹ thuật theo chỉ định của Bác sĩ."
            : "Quý bệnh nhân vui lòng đến <b>Quầy Dược (Phòng P105)</b> để lĩnh thuốc theo đơn. Chúc Quý bệnh nhân mau chóng bình phục!";

        $tieuDe = "Hóa đơn thanh toán {$loaiLabel} [#{$hd->ma_hoa_don}]";

        $htmlBody = "
        <div style='font-family: Arial, Helvetica, sans-serif; max-width: 650px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 14px; overflow: hidden; background: #ffffff; color: #1e293b;'>
            <div style='background: linear-gradient(135deg, #0d9488 0%, #0284c7 100%); color: #ffffff; padding: 22px 24px;'>
                <div style='font-size: 11px; font-weight: bold; letter-spacing: 1px; opacity: 0.9;'>SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                <h2 style='margin: 4px 0 0; font-size: 20px;'>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</h2>
                <p style='margin: 6px 0 0; font-size: 13px; opacity: 0.95;'>HÓA ĐƠN THANH TOÁN ĐIỆN TỬ • " . mb_strtoupper($loaiLabel, 'UTF-8') . "</p>
            </div>

            <div style='padding: 22px 24px; font-size: 13px; line-height: 1.6;'>
                <p style='margin: 0 0 14px;'>
                    Xin chào <b>{$esc($tenBn)}</b>,<br/>
                    Quầy Thu Ngân Viện Phí (P104) xác nhận đã thu tiền thành công cho giao dịch của bạn:
                </p>

                <table width='100%' cellpadding='6' cellspacing='0' style='background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; font-size:13px; margin-bottom:16px;'>
                    <tr>
                        <td width='38%' style='color:#64748b;'>Mã hóa đơn / Hồ sơ:</td>
                        <td><b style='color:#0f766e;'>#{$esc($hd->ma_hoa_don)}</b> • Hồ sơ <b>#{$esc($hd->ma_ho_so_kham)}</b></td>
                    </tr>
                    <tr>
                        <td style='color:#64748b;'>Mã bệnh nhân / VNeID:</td>
                        <td><b>#{$esc($hd->ma_benh_nhan)}</b>" . (!empty($hd->vneid) ? " • VNeID: <b>{$esc($hd->vneid)}</b>" : "") . "</td>
                    </tr>
                    <tr>
                        <td style='color:#64748b;'>Thẻ BHYT:</td>
                        <td><b style='color:#047857;'>{$esc($bhytText)}</b></td>
                    </tr>
                    <tr>
                        <td style='color:#64748b;'>Thời gian thanh toán:</td>
                        <td><b>{$esc($thoiGianThu)}</b></td>
                    </tr>
                    <tr>
                        <td style='color:#64748b;'>Hình thức / Mã GD:</td>
                        <td><b>{$esc($ptttLabel)}</b>" . (!empty($hd->ma_giao_dich_ngan_hang) ? " ({$esc($hd->ma_giao_dich_ngan_hang)})" : "") . "</td>
                    </tr>
                    <tr>
                        <td style='color:#64748b;'>STK Bệnh viện nhận:</td>
                        <td>{$esc($stkVien)}</td>
                    </tr>
                </table>

                <h3 style='margin:0 0 8px; font-size:14px; color:#0f172a;'>Chi tiết hạng mục thanh toán</h3>
                <table width='100%' cellpadding='0' cellspacing='0' style='border-collapse:collapse; font-size:13px; margin-bottom:16px;'>
                    <thead>
                        <tr style='background:#0d9488; color:#ffffff;'>
                            <th style='padding:8px; border:1px solid #0f766e; text-align:center;' width='8%'>STT</th>
                            <th style='padding:8px; border:1px solid #0f766e; text-align:left;'>Hạng mục thanh toán</th>
                            <th style='padding:8px; border:1px solid #0f766e; text-align:center;' width='10%'>SL</th>
                            <th style='padding:8px; border:1px solid #0f766e; text-align:right;' width='20%'>Đơn giá</th>
                            <th style='padding:8px; border:1px solid #0f766e; text-align:right;' width='22%'>Thành tiền</th>
                        </tr>
                    </thead>
                    <tbody>{$itemsHtml}</tbody>
                </table>

                {$presBlockHtml}

                <table width='100%' cellpadding='6' cellspacing='0' style='background:#f0fdf4; border:1px solid #bbf7d0; border-radius:8px; font-size:13px;'>
                    <tr>
                        <td style='color:#334155;'>1. Tổng chi phí gốc:</td>
                        <td style='text-align:right; font-weight:bold;'>{$fmt($hd->tong_tien_goc)}</td>
                    </tr>
                    <tr>
                        <td style='color:#15803d;'>2. Quỹ Bảo hiểm Y tế (BHYT) chi trả:</td>
                        <td style='text-align:right; font-weight:bold; color:#15803d;'>- {$fmt($hd->tien_bhyt_chi_tra)}</td>
                    </tr>
                    <tr>
                        <td style='font-size:14px; font-weight:bold; color:#0f766e; border-top:1px solid #86efac; padding-top:8px;'>
                            3. SỐ TIỀN BỆNH NHÂN ĐÃ THANH TOÁN:
                        </td>
                        <td style='text-align:right; font-size:16px; font-weight:bold; color:#e11d48; border-top:1px solid #86efac; padding-top:8px;'>
                            {$fmt($hd->tien_benh_nhan_tra)}
                        </td>
                    </tr>
                </table>

                <p style='margin:16px 0 0; padding:12px; background:#f8fafc; border-left:4px solid #0284c7; font-size:12px; color:#334155;'>
                    {$nextStepNote}
                </p>
            </div>

            <div style='background:#f8fafc; border-top:1px solid #e2e8f0; padding:14px 24px; font-size:11px; color:#64748b; text-align:center;'>
                Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng • Đường dây nóng 24/7: (0236) 3822 292<br/>
                Email hóa đơn điện tử gửi tự động từ Hệ thống Quản lý Khám chữa bệnh (HIS).
            </div>
        </div>";

        $emailSent = false;
        $note = '';

        if ($email !== '' && filter_var($email, FILTER_VALIDATE_EMAIL)) {
            try {
                Mail::html($htmlBody, function ($message) use ($email, $tenBn, $tieuDe) {
                    $message->to($email, $tenBn)
                            ->subject('[TTYT Phường Hải Châu] ' . $tieuDe);
                });
                $emailSent = true;
                $note = "Đã gửi hóa đơn thanh toán về Gmail: {$email}";
            } catch (\Throwable $e) {
                $note = "Đã lưu thanh toán nhưng chưa gửi được Gmail ({$email}): " . $e->getMessage();
            }
        } else {
            $note = 'Bệnh nhân chưa cập nhật địa chỉ Gmail nên không gửi được email hóa đơn.';
        }

        // Lưu thêm 1 dòng thông báo vào bảng THONG_BAO để bệnh nhân xem lại trên website
        if (!empty($hd->ma_nguoi_dung)) {
            $marker = "[#{$hd->ma_hoa_don}]";
            $existsTb = DB::table('THONG_BAO')
                ->where('ma_nguoi_dung', $hd->ma_nguoi_dung)
                ->where('tieu_de', 'like', '%' . $marker . '%')
                ->exists();

            if (!$existsTb) {
                $maThongBao = $this->generateNextCode('THONG_BAO', 'ma_thong_bao', 'TB', 3);
                $noiDungTb = "Xác nhận thanh toán thành công {$loaiLabel} (Hồ sơ #{$hd->ma_ho_so_kham}):\n"
                    . "• Mã hóa đơn: #{$hd->ma_hoa_don}\n"
                    . "• Tổng chi phí gốc: {$fmt($hd->tong_tien_goc)}\n"
                    . "• Quỹ BHYT chi trả: {$fmt($hd->tien_bhyt_chi_tra)}\n"
                    . "• Bệnh nhân đã thanh toán: {$fmt($hd->tien_benh_nhan_tra)}\n"
                    . "• Hình thức: {$ptttLabel}" . (!empty($hd->ma_giao_dich_ngan_hang) ? " ({$hd->ma_giao_dich_ngan_hang})" : "") . "\n"
                    . ($emailSent ? "• Hóa đơn điện tử chi tiết đã được gửi về Gmail: {$email}." : "");

                DB::table('THONG_BAO')->insert([
                    'ma_thong_bao'   => $maThongBao,
                    'ma_nguoi_dung'  => $hd->ma_nguoi_dung,
                    'loai_thong_bao' => 'HoaDonThanhToan',
                    'tieu_de'        => $tieuDe,
                    'noi_dung'       => $noiDungTb,
                    'ngay_tao'       => Carbon::now('Asia/Ho_Chi_Minh')
                ]);
            }
        }

        return [
            'email_sent' => $emailSent,
            'email'      => $email !== '' ? $email : null,
            'note'       => $note
        ];
    }

    /**
     * 1. LẤY DANH SÁCH THÔNG BÁO CỦA NGƯỜI DÙNG (VÀ TỰ ĐỘNG QUÉT NHẮC LỊCH HẸN TRƯỚC 1 NGÀY)
     */
    public function getUserNotifications(Request $request, $maNguoiDung)
    {
        $this->ensureNotificationTableExists();

        $this->scanAndRemindTomorrowAppointments($maNguoiDung);

        $notifications = DB::table('THONG_BAO')
            ->where('ma_nguoi_dung', trim((string) $maNguoiDung))
            ->orderByDesc('ngay_tao')
            ->orderByDesc('ma_thong_bao')
            ->limit(50)
            ->get();

        return response()->json([
            'status'        => 'success',
            'total_count'   => $notifications->count(),
            'notifications' => $notifications
        ]);
    }

    /**
     * 2. QUÉT TẤT CẢ LỊCH HẸN NGÀY MAI (TRƯỚC 1 NGÀY) ĐỂ GỬI GMAIL NHẮC LỊCH HẸN TỰ ĐỘNG
     */
    public function scanAndSendAppointmentReminders(Request $request)
    {
        $this->ensureNotificationTableExists();
        $sentList = $this->scanAndRemindTomorrowAppointments(null);

        return response()->json([
            'status'     => 'success',
            'sent_count' => count($sentList),
            'details'    => $sentList,
            'message'    => 'Đã quét lịch hẹn trước 1 ngày và gửi thông báo nhắc lịch qua Gmail thành công!'
        ]);
    }

    private function scanAndRemindTomorrowAppointments(?string $onlyMaNguoiDung = null): array
    {
        $tomorrowYmd = Carbon::now('Asia/Ho_Chi_Minh')->addDay()->format('Y-m-d');
        $todayYmd = Carbon::now('Asia/Ho_Chi_Minh')->format('Y-m-d');

        $query = DB::table('LICH_HEN_KHAM as lh')
            ->join('BENH_NHAN as bn', 'lh.ma_benh_nhan', '=', 'bn.ma_benh_nhan')
            ->join('NGUOI_DUNG as nd', 'bn.ma_nguoi_dung', '=', 'nd.ma_nguoi_dung')
            ->leftJoin('LICH_LAM_VIEC as llv', 'lh.ma_lich_lam', '=', 'llv.ma_lich_lam')
            ->leftJoin('NHAN_VIEN as nv_bs', 'llv.ma_nhan_vien', '=', 'nv_bs.ma_nhan_vien')
            ->leftJoin('NGUOI_DUNG as nd_bs', 'nv_bs.ma_nguoi_dung', '=', 'nd_bs.ma_nguoi_dung')
            ->leftJoin('PHONG as p', 'llv.ma_phong', '=', 'p.ma_phong')
            ->leftJoin('KHOA as k', 'p.ma_khoa', '=', 'k.ma_khoa')
            ->where('lh.trang_thai_hen', 'ChoTiepNhan')
            ->whereIn(DB::raw('DATE(lh.ngay_hen_kham)'), [$tomorrowYmd, $todayYmd]);

        if ($onlyMaNguoiDung) {
            $query->where('nd.ma_nguoi_dung', trim($onlyMaNguoiDung));
        }

        $appointments = $query->select(
            'lh.*',
            'nd.ma_nguoi_dung',
            'nd.ho_ten as ten_benh_nhan',
            'nd.email',
            'nd_bs.ho_ten as ten_bac_si',
            'p.so_phong',
            'k.ten_khoa'
        )->get();

        $results = [];
        foreach ($appointments as $app) {
            $ngayHen = substr((string) $app->ngay_hen_kham, 0, 10);
            $markerCode = "[#" . $app->ma_lich_hen . "]";

            $alreadyReminded = DB::table('THONG_BAO')
                ->where('ma_nguoi_dung', $app->ma_nguoi_dung)
                ->where('loai_thong_bao', 'NhacLichHen')
                ->where('tieu_de', 'like', '%' . $markerCode . '%')
                ->exists();

            if ($alreadyReminded) {
                continue;
            }

            $isTomorrow = ($ngayHen === $tomorrowYmd);
            $tieuDe = ($isTomorrow ? "Nhắc lịch hẹn khám ngày mai ({$ngayHen}) " : "Nhắc lịch hẹn khám hôm nay ({$ngayHen}) ") . $markerCode;
            $tenKhoa = $app->ten_khoa ?: 'Chuyên khoa';
            $soPhong = $app->so_phong ?: 'P102';
            $tenBacSi = $app->ten_bac_si ?: 'Bác sĩ chuyên khoa';

            $noiDung = "Trung tâm Y tế Phường Hải Châu trân trọng nhắc lịch hẹn khám bệnh của bạn:\n"
                . "• Mã lịch hẹn: #{$app->ma_lich_hen}\n"
                . "• Ngày hẹn khám: {$ngayHen} ({$app->khung_gio_hen})\n"
                . "• Chuyên khoa: {$tenKhoa} (Phòng {$soPhong})\n"
                . "• Bác sĩ phụ trách: {$tenBacSi}\n"
                . "• Triệu chứng đăng ký: " . ($app->trieu_chung_ban_dau ?: 'Khám lâm sàng') . "\n\n"
                . "Quý bệnh nhân vui lòng đến trước giờ hẹn 15 phút tại Quầy Tiếp Nhận P101 để được ưu tiên cấp số thứ tự khám.";

            $res = $this->createAndSendEmailNotification(
                $app->ma_nguoi_dung,
                'NhacLichHen',
                $tieuDe,
                $noiDung,
                $app->email,
                $app->ten_benh_nhan
            );

            $results[] = $res;
        }

        return $results;
    }

    /**
     * 3. GỬI THÔNG BÁO ƯU ĐÃI / CHƯƠNG TRÌNH SỨC KHỎE QUA GMAIL
     */
    public function sendCustomOrPromoNotification(Request $request)
    {
        $this->ensureNotificationTableExists();

        $target = trim((string) ($request->ma_nguoi_dung ?? $request->id_nguoi_dung ?? 'ALL'));
        $loaiThongBao = trim((string) ($request->loai_thong_bao ?: 'UuDai'));
        $tieuDe = trim((string) $request->tieu_de);
        $noiDung = trim((string) $request->noi_dung);

        if ($tieuDe === '' || $noiDung === '') {
            return response()->json([
                'status'  => 'error',
                'message' => 'Vui lòng nhập đầy đủ Tiêu đề và Nội dung thông báo!'
            ], 400);
        }

        $usersQuery = DB::table('NGUOI_DUNG');
        if ($target !== 'ALL') {
            $usersQuery->where('ma_nguoi_dung', $target);
        } else {
            $usersQuery->where('vai_tro', 'BenhNhan');
        }

        $users = $usersQuery->get();
        if ($users->isEmpty()) {
            return response()->json([
                'status'  => 'error',
                'message' => 'Không tìm thấy người dùng nhận thông báo!'
            ], 404);
        }

        $sentCount = 0;
        $emailCount = 0;

        foreach ($users as $u) {
            $res = $this->createAndSendEmailNotification(
                $u->ma_nguoi_dung,
                $loaiThongBao,
                $tieuDe,
                $noiDung,
                $u->email,
                $u->ho_ten
            );
            $sentCount++;
            if ($res['email_sent']) {
                $emailCount++;
            }
        }

        return response()->json([
            'status'      => 'success',
            'sent_count'  => $sentCount,
            'email_count' => $emailCount,
            'message'     => "Đã lưu {$sentCount} thông báo vào bảng THONG_BAO và gửi thành công {$emailCount} email về Gmail người dùng!"
        ]);
    }
}