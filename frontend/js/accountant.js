const ACCOUNTANT_API_BASE = "http://127.0.0.1:8000/api/accountant";

const ACCOUNTANT_PAGE_SIZE = 10;

let cachedAccountantData = null;
let pendingPaymentData = null;
let accModalCloseCallback = null;
let currentExportedInvoice = null;

let accClsCurrentPage = 1;
let accExamCurrentPage = 1;
let accLedgerCurrentPage = 1;

function getCurrentUser() {
    try {
        const raw = localStorage.getItem("current_user");
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function getInitials(name) {
    if (!name) return "KT";
    const clean = name.replace(/^(CN\.|KT\.|BS\.|ThS\.|ĐD\.|DS\.)\s*/i, "").trim();
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) {
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return clean.substring(0, 2).toUpperCase();
}

function escapeAccHtml(str) {
    const div = document.createElement("div");
    div.textContent = String(str ?? "");
    return div.innerHTML;
}

function resolveInvoiceMethodCode(inv) {
    if (!inv) return "VNPay";
    const tx = String(inv.ma_giao_dich_ngan_hang || "").toUpperCase();
    const raw = String(inv.phuong_thuc_thanh_toan || "").trim();
    if (raw === "VNPay" || tx.startsWith("VNP-")) return "VNPay";
    return raw || "ChuyenKhoan_VietQR";
}

function formatPaymentMethodLabel(methodCode, txCode = "") {
    const tx = String(txCode || "").toUpperCase();
    if (methodCode === "VNPay" || tx.startsWith("VNP-")) {
        return "Thanh toán VNPay";
    }
    const map = {
        VNPay: "Thanh toán VNPay",
        ChuyenKhoan_VietQR: "Chuyển khoản VietQR",
        ViDienTu_VNeID: "Ví điện tử VNeID",
        TienMat: "Tiền mặt tại Quầy P104"
    };
    return map[methodCode] || methodCode || "Thanh toán VNPay";
}

function getVnpayResponseMessage(code) {
    const map = {
        "00": "Giao dịch VNPay thành công",
        "07": "Trừ tiền thành công nhưng giao dịch bị nghi ngờ (liên quan tới lừa đảo hoặc giao dịch bất thường).",
        "09": "Thẻ/Tài khoản của khách hàng chưa đăng ký dịch vụ InternetBanking tại ngân hàng.",
        "10": "Khách hàng xác thực thông tin thẻ/tài khoản không đúng quá 3 lần.",
        "11": "Đã hết hạn chờ thanh toán trên cổng VNPay. Vui lòng thực hiện lại giao dịch.",
        "12": "Thẻ/Tài khoản của khách hàng đang bị khóa.",
        "13": "Nhập sai mật khẩu xác thực giao dịch (OTP). Vui lòng thử lại.",
        "24": "Khách hàng đã hủy giao dịch thanh toán trên cổng VNPay.",
        "51": "Tài khoản không đủ số dư để thực hiện giao dịch.",
        "65": "Tài khoản đã vượt quá hạn mức giao dịch trong ngày.",
        "75": "Ngân hàng thanh toán đang bảo trì.",
        "79": "Nhập sai mật khẩu thanh toán quá số lần quy định.",
        "97": "Chữ ký xác thực VNPay không hợp lệ (kiểm tra lại VNP_HASH_SECRET trong file .env)."
    };
    return map[String(code || "")] || `Giao dịch VNPay không thành công (Mã lỗi: ${code || "99"}).`;
}

function formatVnd(amount) {
    return Number(amount || 0).toLocaleString("vi-VN") + "đ";
}

function formatOutsideMedicinesListText(outsideMeds) {
    if (!Array.isArray(outsideMeds) || outsideMeds.length === 0) return "";
    return outsideMeds.map(m => {
        const name = m.ten_thuoc || m.ma_thuoc || "Thuốc";
        const qty = m.so_luong ? ` (${m.so_luong} ${m.don_vi_tinh || "Viên"})` : "";
        return `${name}${qty}`;
    }).join(", ");
}

function buildOutsideMedicinesNoticeHtml(outsideMeds, compact = false) {
    if (!Array.isArray(outsideMeds) || outsideMeds.length === 0) return "";
    const listText = escapeAccHtml(formatOutsideMedicinesListText(outsideMeds));
    if (compact) {
        return `
            <div class="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-semibold leading-relaxed">
                <b class="text-amber-950">Lưu ý thuốc hết kho (0đ — không tính vào hóa đơn):</b>
                Nhắc bệnh nhân tự mua ngoài: <b>${listText}</b>.
            </div>
        `;
    }
    return `
        <div class="p-3 rounded-xl bg-amber-50/90 border border-amber-300 text-amber-950 text-xs space-y-1">
            <div class="font-extrabold text-amber-900 flex items-center gap-1.5">
                <span class="material-symbols-outlined text-base text-amber-700">shopping_bag</span>
                <span>Thuốc hết trong kho — Không tính vào hóa đơn viện phí (0đ), nhắc bệnh nhân tự mua ngoài:</span>
            </div>
            <div class="font-semibold text-amber-900 pl-6">${listText}</div>
        </div>
    `;
}

function formatYmdLocal(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function formatDmyFromYmd(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "";
    const [y, m, d] = ymd.substring(0, 10).split("-");
    return `${d}/${m}/${y}`;
}

function getWeekRangeFromYmd(ymdStr) {
    const base = ymdStr ? new Date(ymdStr + "T00:00:00") : new Date();
    const day = base.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(base);
    monday.setDate(base.getDate() + diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return {
        start: formatYmdLocal(monday),
        end: formatYmdLocal(sunday)
    };
}

function extractInvoiceDateYmd(inv) {
    const raw = inv?.thoi_gian_thu || inv?.thoi_gian_tiep_nhan || "";
    return String(raw).substring(0, 10);
}

function extractClsDateYmd(cls) {
    const raw = cls?.thoi_gian_tiep_nhan || cls?.thoi_gian_co_ket_qua || "";
    return String(raw).substring(0, 10);
}

/**
 * Vẽ thanh phân trang dùng chung (10 dòng / trang) cho cả 3 danh sách Kế toán
 */
function renderAccountantPagination(targetId, paginationId, totalItems, currentPage, pageSize, pageFnName, options = {}) {
    const targetEl = document.getElementById(targetId);
    if (!targetEl) return;

    const isCardList = Boolean(options.isCardList);
    const itemLabel = options.itemLabel || "dòng";
    const anchorEl = isCardList
        ? targetEl
        : (targetEl.closest(".overflow-x-auto") || targetEl.closest("table") || targetEl);

    let pagerEl = document.getElementById(paginationId);
    if (!pagerEl) {
        pagerEl = document.createElement("div");
        pagerEl.id = paginationId;
        anchorEl.insertAdjacentElement("afterend", pagerEl);
    }

    if (totalItems === 0) {
        pagerEl.className = "hidden";
        pagerEl.innerHTML = "";
        return;
    }

    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const safePage = Math.min(Math.max(1, currentPage), totalPages);
    const startItem = (safePage - 1) * pageSize + 1;
    const endItem = Math.min(safePage * pageSize, totalItems);

    const pages = [];
    for (let p = 1; p <= totalPages; p++) {
        if (p === 1 || p === totalPages || (p >= safePage - 1 && p <= safePage + 1)) {
            pages.push(p);
        } else if (pages[pages.length - 1] !== "...") {
            pages.push("...");
        }
    }

    const pageBtnsHtml = pages.map(p => {
        if (p === "...") {
            return `<span class="px-2 py-1 text-slate-400 font-bold">...</span>`;
        }
        const isActive = p === safePage;
        return `
            <button type="button" onclick="${pageFnName}(${p})"
                    class="min-w-[32px] h-8 px-2.5 rounded-lg text-xs font-bold transition ${
                        isActive
                            ? "bg-teal-600 text-white shadow-2xs"
                            : "bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 border border-slate-200"
                    }">
                ${p}
            </button>
        `;
    }).join("");

    pagerEl.className = isCardList
        ? "hospital-card rounded-2xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
        : "pt-3 mt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs";

    pagerEl.innerHTML = `
        <div class="text-slate-500 font-semibold">
            Hiển thị <b class="text-slate-800">${startItem}–${endItem}</b> / <b class="text-slate-800">${totalItems}</b> ${itemLabel} (Trang ${safePage}/${totalPages})
        </div>
        ${totalPages > 1 ? `
            <div class="flex items-center gap-1.5">
                <button type="button" onclick="${pageFnName}(${safePage - 1})" ${safePage <= 1 ? "disabled" : ""}
                        class="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition">
                    Trang trước
                </button>
                ${pageBtnsHtml}
                <button type="button" onclick="${pageFnName}(${safePage + 1})" ${safePage >= totalPages ? "disabled" : ""}
                        class="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition">
                    Trang sau
                </button>
            </div>
        ` : ""}
    `;
}

function getActiveLedgerPeriodFilter() {
    const type = document.getElementById("acc-ledger-period-type")?.value || "ALL";
    const today = new Date();
    const todayYmd = formatYmdLocal(today);

    if (type === "DAY") {
        const dayVal = document.getElementById("acc-ledger-day-val")?.value || todayYmd;
        return {
            type: "DAY",
            day: dayVal,
            label: `Theo ngày (${formatDmyFromYmd(dayVal)})`
        };
    }

    if (type === "WEEK") {
        const weekDate = document.getElementById("acc-ledger-week-date")?.value || todayYmd;
        const range = getWeekRangeFromYmd(weekDate);
        return {
            type: "WEEK",
            start: range.start,
            end: range.end,
            label: `Theo tuần (${formatDmyFromYmd(range.start)} – ${formatDmyFromYmd(range.end)})`
        };
    }

    if (type === "MONTH") {
        const defaultMonth = todayYmd.substring(0, 7);
        const monthVal = document.getElementById("acc-ledger-month-val")?.value || defaultMonth;
        const [y, m] = monthVal.split("-");
        return {
            type: "MONTH",
            month: monthVal,
            label: `Theo tháng (Tháng ${m}/${y})`
        };
    }

    if (type === "YEAR") {
        const yearVal = document.getElementById("acc-ledger-year-val")?.value || String(today.getFullYear());
        return {
            type: "YEAR",
            year: yearVal,
            label: `Theo năm (Năm ${yearVal})`
        };
    }

    return {
        type: "ALL",
        label: "Tất cả thời gian"
    };
}

function isYmdInPeriod(ymd, period) {
    if (!period || period.type === "ALL") return true;
    if (!ymd || ymd.length < 10) return false;
    if (period.type === "DAY") {
        return ymd === period.day;
    }
    if (period.type === "WEEK") {
        return ymd >= period.start && ymd <= period.end;
    }
    if (period.type === "MONTH") {
        return ymd.substring(0, 7) === period.month;
    }
    if (period.type === "YEAR") {
        return ymd.substring(0, 4) === String(period.year);
    }
    return true;
}

function updateRevenueExportButtonLabel() {
    document.querySelectorAll('button[onclick*="exportInvoicesCsv"]').forEach(btn => {
        btn.innerHTML = `
            <span class="material-symbols-outlined text-base">download</span>
            <span>Xuất Báo Cáo Doanh Thu (Excel / PDF)</span>
        `;
    });
}

document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("acc-calling-banner")?.remove();
    updateRevenueExportButtonLabel();

    const user = getCurrentUser();
    if (user) {
        const nameEl = document.getElementById("acc-sidebar-name");
        const dropNameEl = document.getElementById("acc-dropdown-name");
        const emailEl = document.getElementById("acc-sidebar-email");
        const initialsEl = document.getElementById("acc-sidebar-initials");
        const subEl = document.getElementById("acc-header-sub");
        const deptEl = document.getElementById("acc-dropdown-dept");

        const maNv = user.ma_nhan_vien || user.ma_nguoi_dung || "NV26112004";
        const tenKhoa = user.ten_khoa || "Phòng Tài Chính - Kế Toán";

        if (nameEl && user.ho_ten) nameEl.textContent = user.ho_ten;
        if (dropNameEl && user.ho_ten) dropNameEl.textContent = user.ho_ten;
        if (emailEl && user.email) emailEl.textContent = user.email;
        if (initialsEl && user.ho_ten) initialsEl.textContent = getInitials(user.ho_ten);
        if (subEl) subEl.textContent = `Mã NV: #${maNv} • P104`;
        if (deptEl) deptEl.textContent = `Mã NV: #${maNv} • ${tenKhoa}`;
    }

    // Mặc định lọc theo ngày hiện tại cho Thu phí CLS (Đợt 1) và Thu tiền Khám & Thuốc (Đợt 2)
    const todayYmd = formatYmdLocal(new Date());
    ["acc-cls-date-filter", "acc-inv-date-filter"].forEach(id => {
        const el = document.getElementById(id);
        if (el && !el.value) el.value = todayYmd;
    });

    ensureAccountantConfirmModalDOM();
    ensureInvoiceExportModalDOM();
    ensureRevenueReportModalDOM();
    ensureLedgerSummaryAndFilterDOM();
    loadAccountantDashboard().then(() => {
        handleVnpayReturnFromUrl();
    });
});

function handleVnpayReturnFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const status = params.get("vnpay_status");
    if (!status) return;

    window.history.replaceState({}, document.title, window.location.pathname);

    if (status === "success") {
        const type = params.get("type") || "CLS";
        const maHoaDon = params.get("ma_hoa_don") || "";
        const maChiDinhCls = params.get("ma_chi_dinh_cls") || "";
        const maHoSoKham = params.get("ma_ho_so_kham") || "";
        const txnNo = params.get("txn_no") || "";
        const amount = Number(params.get("amount") || 0);
        const emailSent = params.get("email_sent") === "1";
        const emailNote = params.get("email_note") || `Đã thanh toán VNPay thành công (Mã GD: ${txnNo} • Số tiền: ${amount.toLocaleString("vi-VN")}đ).`;

        switchAccountantView(type === "HD" ? "exam" : "cls");

        const allInvoices = cachedAccountantData?.invoices || [];
        let exportedInv = null;
        if (maHoaDon) {
            exportedInv = allInvoices.find(i => String(i.ma_hoa_don) === String(maHoaDon));
        }
        if (!exportedInv && maHoSoKham) {
            exportedInv = allInvoices.find(i => String(i.ma_ho_so_kham) === String(maHoSoKham));
        }

        const emailStatus = {
            sent: emailSent,
            email: null,
            note: `Thanh toán VNPay thành công (Mã GD: ${txnNo}). ${emailNote}`
        };

        if (exportedInv) {
            showAndExportHospitalInvoiceModal(exportedInv, emailStatus);
        } else if (type === "CLS" && maChiDinhCls) {
            openInvoiceExportByClsOrder(maChiDinhCls, maHoSoKham);
        } else {
            showAccountantNoticeModal(
                "Thanh Toán VNPay Thành Công",
                `Đã ghi nhận thanh toán VNPay thành công!<br/>Mã giao dịch: <b>${escapeAccHtml(txnNo)}</b> • Số tiền: <b>${amount.toLocaleString("vi-VN")}đ</b>.`,
                false
            );
        }
        return;
    }

    if (status === "invalid_signature") {
        showAccountantNoticeModal("Lỗi Xác Thực Chữ Ký VNPay", getVnpayResponseMessage("97"), true);
        return;
    }

    if (status === "error") {
        const msg = params.get("msg") || "Có lỗi khi cập nhật dữ liệu sau khi thanh toán VNPay!";
        showAccountantNoticeModal("Lỗi Xử Lý Thanh Toán VNPay", escapeAccHtml(msg), true);
        return;
    }

    const code = params.get("code") || "99";
    showAccountantNoticeModal("Giao Dịch VNPay Chưa Hoàn Tất", escapeAccHtml(getVnpayResponseMessage(code)), true);
}

function logoutAccountant() {
    localStorage.removeItem("current_user");
    localStorage.removeItem("demo_role");
    window.location.href = "login.html";
}

function switchAccountantView(viewName) {
    const views = ["cls", "exam", "ledger"];
    const titleEl = document.getElementById("current-acc-workspace-title");

    const titleMap = {
        cls: "THU PHÍ DỊCH VỤ CẬN LÂM SÀNG (ĐỢT 1)",
        exam: "THU VIỆN PHÍ KHÁM LÂM SÀNG & ĐƠN THUỐC NGOẠI TRÚ (ĐỢT 2)",
        ledger: "SỔ QUẢN LÝ HÓA ĐƠN VIỆN PHÍ & QUYẾT TOÁN QUỸ BHYT"
    };
    if (titleEl && titleMap[viewName]) {
        titleEl.textContent = titleMap[viewName];
    }

    const badgeConfig = {
        cls: { id: "badge-acc-cls", idleCls: "bg-amber-500 text-white" },
        exam: { id: "badge-acc-exam", idleCls: "bg-rose-500 text-white" },
        ledger: { id: "badge-acc-ledger", idleCls: "bg-sky-600 text-white" }
    };

    views.forEach(v => {
        const panel = document.getElementById(`acc-view-${v}`);
        const btn = document.getElementById(`acc-nav-${v}`);
        const badge = document.getElementById(badgeConfig[v].id);
        if (!panel || !btn) return;

        if (v === viewName) {
            panel.classList.remove("hidden");
            btn.className = "px-3.5 py-2 rounded-xl font-bold text-xs sm:text-sm text-white bg-teal-600 shadow-xs flex items-center gap-1.5 whitespace-nowrap transition";
            if (badge) badge.className = "px-1.5 py-0.2 rounded-full bg-white/25 text-white text-[10px] font-extrabold";
        } else {
            panel.classList.add("hidden");
            btn.className = "px-3.5 py-2 rounded-xl font-bold text-xs sm:text-sm text-slate-700 hover:bg-teal-50 hover:text-teal-700 flex items-center gap-1.5 whitespace-nowrap transition";
            if (badge) badge.className = `px-1.5 py-0.2 rounded-full ${badgeConfig[v].idleCls} text-[10px] font-extrabold`;
        }
    });

    if (viewName === "ledger" && cachedAccountantData) {
        updateRevenueExportButtonLabel();
        renderAccountantLedgerTable(false);
    }
}

// =========================================================================
// HỘP THOẠI THÔNG BÁO
// =========================================================================
function ensureAccountantConfirmModalDOM() {
    if (document.getElementById("accountant-confirm-modal")) return;
    const modal = document.createElement("div");
    modal.id = "accountant-confirm-modal";
    modal.className = "fixed inset-0 z-[90] bg-slate-900/50 backdrop-blur-sm hidden items-center justify-center p-4";
    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-teal-200 animate-[fadeIn_0.18s_ease-out]">
            <div id="acm-header" class="bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative">
                <button type="button" onclick="closeAccountantConfirmModal()"
                        class="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
                <div class="w-14 h-14 rounded-full bg-white text-teal-600 flex items-center justify-center mx-auto mb-2 shadow-md">
                    <span id="acm-icon" class="material-symbols-outlined text-3xl">verified</span>
                </div>
                <h3 id="acm-title" class="font-heading font-extrabold text-lg">Thông Báo Hệ Thống</h3>
                <p id="acm-subtitle" class="text-xs text-teal-50 mt-0.5">Quầy Thu Ngân Viện Phí P104</p>
            </div>
            <div class="p-6 space-y-4 text-xs sm:text-sm">
                <div id="acm-body"></div>
                <button type="button" onclick="closeAccountantConfirmModal()"
                        class="w-full py-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs sm:text-sm uppercase tracking-wider shadow-md transition flex items-center justify-center gap-1.5">
                    <span class="material-symbols-outlined text-base">check</span>
                    <span>Đóng</span>
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function showAccountantNoticeModal(title, messageHtml, isError = false, onClose = null) {
    ensureAccountantConfirmModalDOM();
    accModalCloseCallback = onClose;

    document.getElementById("acm-header").className = isError
        ? "bg-gradient-to-r from-rose-600 to-amber-600 text-white px-6 py-5 text-center relative"
        : "bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative";
    document.getElementById("acm-icon").textContent = isError ? "warning" : "verified";
    document.getElementById("acm-title").textContent = title;
    document.getElementById("acm-subtitle").textContent = isError
        ? "Vui lòng kiểm tra lại thông tin"
        : "Quầy Thu Ngân Viện Phí P104 • TTYT Phường Hải Châu";

    document.getElementById("acm-body").innerHTML = `
        <div class="p-4 rounded-xl ${isError ? 'bg-rose-50 border-rose-200 text-rose-900' : 'bg-teal-50/70 border-teal-200 text-slate-800'} border font-semibold text-center leading-relaxed">
            ${messageHtml}
        </div>
    `;

    const modal = document.getElementById("accountant-confirm-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeAccountantConfirmModal() {
    const modal = document.getElementById("accountant-confirm-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
    if (typeof accModalCloseCallback === "function") {
        const cb = accModalCloseCallback;
        accModalCloseCallback = null;
        cb();
    }
}

// =========================================================================
// HỆ THỐNG XUẤT HÓA ĐƠN VIỆN PHÍ CÁ NHÂN RA EXCEL (.XLS) & PDF
// =========================================================================
function ensureInvoiceExportModalDOM() {
    if (document.getElementById("hospital-invoice-export-modal")) return;

    const modal = document.createElement("div");
    modal.id = "hospital-invoice-export-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm hidden items-center justify-center p-4 overflow-y-auto";
    modal.innerHTML = `
        <div class="bg-white rounded-3xl max-w-2xl w-full overflow-hidden shadow-2xl border-2 border-teal-500 my-auto animate-[fadeIn_0.18s_ease-out]">
            <div class="bg-gradient-to-r from-teal-700 via-teal-600 to-emerald-600 text-white px-6 py-4 flex items-center justify-between">
                <div class="flex items-center gap-2.5">
                    <span class="material-symbols-outlined text-2xl">receipt_long</span>
                    <div>
                        <h3 class="font-heading font-extrabold text-sm sm:text-base uppercase tracking-wide">
                            Đã Thu Tiền & Xuất Hóa Đơn Viện Phí Điện Tử
                        </h3>
                        <p class="text-[11px] text-teal-100">Chứng từ thu ngân Quầy P104 • Xuất Excel & PDF</p>
                    </div>
                </div>
                <button type="button" onclick="closeInvoiceExportModal()"
                        class="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
            </div>

            <div id="invoice-email-status-bar" class="hidden px-6 py-2.5 text-xs font-bold border-b flex items-center gap-2"></div>

            <div id="printable-invoice-area" class="p-6 space-y-4 text-xs text-slate-800 bg-white max-h-[70vh] overflow-y-auto"></div>

            <div class="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2.5">
                <button type="button" onclick="closeInvoiceExportModal()"
                        class="px-4 py-2.5 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-xs transition">
                    Đóng cửa sổ
                </button>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="downloadCurrentInvoiceExcel()"
                            class="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs flex items-center gap-1.5 shadow-sm transition">
                        <span class="material-symbols-outlined text-base">table_view</span>
                        <span>Xuất Excel (.xls)</span>
                    </button>
                    <button type="button" onclick="printCurrentHospitalInvoice()"
                            class="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs flex items-center gap-1.5 shadow-md transition">
                        <span class="material-symbols-outlined text-base">picture_as_pdf</span>
                        <span>Xuất PDF / In Hóa Đơn</span>
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function closeInvoiceExportModal() {
    const modal = document.getElementById("hospital-invoice-export-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

function normalizeInvoiceForExport(inv) {
    const user = getCurrentUser();
    const cashierName = (user && user.ho_ten) ? user.ho_ten : "CN. Lê Thị Thu Ngân";
    const isCls = inv.loai_hoa_don === "Dot1_ThuTienCLS";
    const resolvedRoom = inv.so_phong || (isCls ? "P201" : "P102");

    let items = Array.isArray(inv.items) && inv.items.length > 0 ? inv.items : [];
    if (items.length === 0) {
        items = [
            {
                ten_hang_muc: isCls
                    ? (inv.ten_dich_vu_cls || "Dịch vụ Cận lâm sàng chỉ định")
                    : `Công khám lâm sàng & Đơn thuốc ngoại trú (${inv.ten_khoa || "Chuyên khoa"})`,
                loai_hang_muc: isCls ? "DichVuCLS" : "PhiKhamVaThuoc",
                so_luong: 1,
                don_gia: Number(inv.tong_tien_goc || 0),
                thanh_tien: Number(inv.tong_tien_goc || 0)
            }
        ];
    }

    const cleanDiag = String(inv.ket_luan_chan_doan || "Khám lâm sàng & Cận lâm sàng").replace(/^\[[A-Za-z0-9.]+\]\s*/, "");

    return {
        ma_hoa_don: inv.ma_hoa_don || "HD---",
        ma_ho_so_kham: inv.ma_ho_so_kham || "HS---",
        so_thu_tu_kham: inv.so_thu_tu_kham || "1",
        ten_benh_nhan: inv.ten_benh_nhan || "BỆNH NHÂN",
        ma_benh_nhan: inv.ma_benh_nhan || "BN---",
        vneid: inv.vneid || "Chưa cập nhật",
        so_dien_thoai: inv.so_dien_thoai || "-",
        so_the_bhyt: inv.so_the_bhyt || "",
        stk_ngan_hang: inv.stk_ngan_hang || "Chưa cập nhật",
        ten_khoa: inv.ten_khoa || (isCls ? "Khoa Cận Lâm Sàng" : "Khoa Khám Bệnh"),
        so_phong: resolvedRoom,
        ket_luan_chan_doan: cleanDiag,
        loai_hoa_don: inv.loai_hoa_don || "Dot2_ThuTienKhamVaThuoc",
        loai_hoa_don_label: isCls
            ? `Đợt 1: Thu Phí Dịch Vụ Cận Lâm Sàng (Chuyển Phòng ${resolvedRoom})`
            : "Đợt 2: Thu Viện Phí Khám Lâm Sàng & Đơn Thuốc BHYT (Mở khóa Quầy Dược P105)",
        tong_tien_goc: Number(inv.tong_tien_goc || 0),
        tien_bhyt_chi_tra: Number(inv.tien_bhyt_chi_tra || 0),
        tien_benh_nhan_tra: Number(inv.tien_benh_nhan_tra || 0),
        phuong_thuc_thanh_toan: formatPaymentMethodLabel(inv.phuong_thuc_thanh_toan, inv.ma_giao_dich_ngan_hang),
        stk_benh_vien: inv.stk_benh_vien || "0041000888999 - Vietcombank (TTYT Phường Hải Châu)",
        ma_giao_dich_ngan_hang: inv.ma_giao_dich_ngan_hang || ("VCB-FT" + new Date().getTime().toString().slice(-8)),
        thoi_gian_thu: inv.thoi_gian_thu || new Date().toLocaleString("vi-VN"),
        nguoi_thu_tien: cashierName,
        items: items,
        outside_medicines: Array.isArray(inv.outside_medicines) ? inv.outside_medicines : []
    };
}

function showAndExportHospitalInvoiceModal(rawInvoice, emailStatus = null) {
    if (!rawInvoice) return;
    ensureInvoiceExportModalDOM();

    const emailBar = document.getElementById("invoice-email-status-bar");
    if (emailBar) {
        if (emailStatus && emailStatus.note) {
            emailBar.className = emailStatus.sent
                ? "px-6 py-2.5 text-xs font-bold border-b border-emerald-200 bg-emerald-50 text-emerald-800 flex items-center gap-2"
                : "px-6 py-2.5 text-xs font-bold border-b border-amber-200 bg-amber-50 text-amber-800 flex items-center gap-2";
            emailBar.innerHTML = `
                <span class="material-symbols-outlined text-base shrink-0">${emailStatus.sent ? "mark_email_read" : "mail_off"}</span>
                <span>${emailStatus.note}</span>
            `;
        } else {
            emailBar.className = "hidden";
            emailBar.innerHTML = "";
        }
    }

    const inv = normalizeInvoiceForExport(rawInvoice);
    currentExportedInvoice = inv;

    const hasBhyt = Boolean(inv.so_the_bhyt);
    const itemsRowsHtml = inv.items.map((it, idx) => `
        <tr class="border-b border-slate-200">
            <td class="py-2 px-2.5 text-center font-semibold text-slate-600">${idx + 1}</td>
            <td class="py-2 px-2.5 font-bold text-slate-800">
                ${escapeAccHtml(it.ten_hang_muc)}
                <span class="block text-[10px] font-normal text-slate-500">Phân loại: ${escapeAccHtml(it.loai_hang_muc || "Viện phí")}</span>
            </td>
            <td class="py-2 px-2.5 text-center font-semibold">${it.so_luong || 1}</td>
            <td class="py-2 px-2.5 text-right font-medium">${Number(it.don_gia || 0).toLocaleString("vi-VN")}đ</td>
            <td class="py-2 px-2.5 text-right font-bold text-teal-800">${Number(it.thanh_tien || 0).toLocaleString("vi-VN")}đ</td>
        </tr>
    `).join("");

    const outsideNoteHtml = buildOutsideMedicinesNoticeHtml(inv.outside_medicines, false);

    const invoiceBox = document.getElementById("printable-invoice-area");
    invoiceBox.innerHTML = `
        <div class="flex flex-wrap items-start justify-between gap-4 border-b-2 border-teal-600 pb-3">
            <div>
                <div class="font-extrabold text-teal-900 text-xs uppercase">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                <div class="font-heading font-extrabold text-teal-700 text-sm sm:text-base uppercase">
                    TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU
                </div>
                <div class="text-[11px] text-slate-500">
                    Địa chỉ: Phường Hải Châu, TP. Đà Nẵng • ĐT: (0236) 3822 292
                </div>
            </div>
            <div class="text-right">
                <span class="inline-block px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 font-extrabold text-xs border border-emerald-300">
                    ĐÃ THU TIỀN VIỆN PHÍ
                </span>
                <div class="font-mono font-bold text-teal-800 text-xs mt-1">
                    Số HĐ: #${escapeAccHtml(inv.ma_hoa_don)} • Hồ sơ: #${escapeAccHtml(inv.ma_ho_so_kham)}
                </div>
            </div>
        </div>

        <div class="text-center py-1">
            <h2 class="font-heading font-extrabold text-lg sm:text-xl text-slate-900 uppercase tracking-tight">
                HÓA ĐƠN THU TIỀN VIỆN PHÍ & BẢO HIỂM Y TẾ
            </h2>
            <p class="text-[11px] font-bold text-teal-700 mt-0.5">${escapeAccHtml(inv.loai_hoa_don_label)}</p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3.5 rounded-2xl bg-slate-50 border border-slate-200 text-xs">
            <div>
                <span class="text-slate-500">Họ và tên người bệnh:</span>
                <b class="text-slate-900 uppercase ml-1">${escapeAccHtml(inv.ten_benh_nhan)}</b>
                <span class="text-teal-700 font-bold">(#${escapeAccHtml(inv.ma_benh_nhan)})</span>
            </div>
            <div>
                <span class="text-slate-500">Số định danh VNeID:</span>
                <b class="font-mono text-indigo-700 ml-1">${escapeAccHtml(inv.vneid)}</b>
            </div>
            <div>
                <span class="text-slate-500">Mã thẻ BHYT:</span>
                <b class="${hasBhyt ? 'text-emerald-700' : 'text-slate-500'} ml-1">
                    ${hasBhyt ? `${escapeAccHtml(inv.so_the_bhyt)} (Quỹ BHYT hưởng 80%)` : "Không có BHYT (Viện phí 100%)"}
                </b>
            </div>
            <div>
                <span class="text-slate-500">Khoa / Phòng chỉ định:</span>
                <b class="text-slate-800 ml-1">${escapeAccHtml(inv.ten_khoa)} (Phòng ${escapeAccHtml(inv.so_phong)})</b>
            </div>
            <div class="sm:col-span-2">
                <span class="text-slate-500">Chẩn đoán / Nội dung:</span>
                <b class="text-slate-800 ml-1">${escapeAccHtml(inv.ket_luan_chan_doan)}</b>
            </div>
        </div>

        <div>
            <div class="font-bold text-slate-700 uppercase text-[11px] mb-1.5">
                Chi tiết hạng mục viện phí:
            </div>
            <div class="overflow-hidden rounded-xl border border-slate-300">
                <table class="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr class="bg-teal-600 text-white uppercase text-[11px] font-bold">
                            <th class="py-2 px-2.5 text-center w-10">STT</th>
                            <th class="py-2 px-2.5">Tên dịch vụ khám / Cận lâm sàng / Thuốc</th>
                            <th class="py-2 px-2.5 text-center w-16">SL</th>
                            <th class="py-2 px-2.5 text-right w-28">Đơn giá</th>
                            <th class="py-2 px-2.5 text-right w-28">Thành tiền</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${itemsRowsHtml}
                    </tbody>
                </table>
            </div>
        </div>

        ${outsideNoteHtml}

        <div class="p-4 rounded-2xl bg-teal-50/80 border border-teal-200 space-y-2">
            <div class="flex items-center justify-between text-xs">
                <span class="font-semibold text-slate-600">1. Tổng chi phí gốc:</span>
                <b class="text-slate-900 text-sm">${inv.tong_tien_goc.toLocaleString("vi-VN")} đồng</b>
            </div>
            <div class="flex items-center justify-between text-xs">
                <span class="font-semibold text-slate-600">2. Quỹ Bảo hiểm Y tế chi trả (${hasBhyt ? '80%' : '0%'}):</span>
                <b class="text-teal-700 text-sm">- ${inv.tien_bhyt_chi_tra.toLocaleString("vi-VN")} đồng</b>
            </div>
            <div class="flex items-center justify-between pt-2 border-t border-teal-200/80">
                <span class="font-extrabold text-slate-900 uppercase text-xs sm:text-sm">3. Thực thu bệnh nhân đồng chi trả:</span>
                <span class="font-heading font-extrabold text-lg text-rose-600">${inv.tien_benh_nhan_tra.toLocaleString("vi-VN")} đồng</span>
            </div>
        </div>

        <!-- Thông tin giao dịch thanh toán -->
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
            <div>Phương thức thu: <b class="text-slate-900">${escapeAccHtml(inv.phuong_thuc_thanh_toan)}</b></div>
            <div>Mã giao dịch: <b class="font-mono text-emerald-700">${escapeAccHtml(inv.ma_giao_dich_ngan_hang)}</b></div>
            <div>STK Bệnh nhân: <b class="text-slate-800">${escapeAccHtml(inv.stk_ngan_hang)}</b></div>
            <div>Thời gian thu: <b>${escapeAccHtml(inv.thoi_gian_thu)}</b></div>
            <div class="sm:col-span-2">STK Bệnh viện nhận: <b class="text-teal-800">${escapeAccHtml(inv.stk_benh_vien)}</b></div>
        </div>

        <!-- Khu vực chữ ký xác nhận 2 bên: Bệnh nhân / Người nhà & Kế toán thu ngân -->
        <div class="grid grid-cols-2 gap-4 pt-1 text-[11px] text-slate-700">
            <div class="flex flex-col justify-between text-center p-3.5 rounded-xl bg-slate-50/70 border border-slate-200 min-h-[145px]">
                <div>
                    <div class="font-bold text-slate-900 uppercase">Bệnh Nhân / Người Nhà Bệnh Nhân</div>
                    <div class="text-[10px] text-slate-400 italic">(Ký và ghi rõ họ tên)</div>
                </div>
                <div class="h-14"></div>
                <div class="border-t border-dashed border-slate-300 pt-1 text-[10px] text-slate-400">
                    Họ tên người ký
                </div>
            </div>

            <div class="flex flex-col justify-between text-center p-3.5 rounded-xl bg-slate-50/70 border border-slate-200 min-h-[145px]">
                <div>
                    <div class="font-bold text-slate-900 uppercase">Kế Toán Thu Ngân (Quầy P104)</div>
                    <div class="text-[10px] text-slate-400 italic">(Ký, ghi rõ họ tên & đóng dấu xác nhận)</div>
                </div>
                <div class="py-3 text-emerald-600 font-extrabold text-xs">
                    ✓ Đã xác thực giao dịch điện tử
                </div>
                <div class="font-bold text-teal-900 text-xs">${escapeAccHtml(inv.nguoi_thu_tien)}</div>
            </div>
        </div>
    `;

    const modal = document.getElementById("hospital-invoice-export-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function buildSingleInvoiceExcelHtml(inv) {
    const hasBhyt = Boolean(inv.so_the_bhyt);
    const itemsRowsHtml = inv.items.map((it, idx) => `
        <tr style="background:${idx % 2 === 1 ? '#f8fafc' : '#ffffff'};">
            <td style="padding:7px; border:1px solid #cbd5e1; text-align:center;">${idx + 1}</td>
            <td style="padding:7px; border:1px solid #cbd5e1;">
                <b>${escapeAccHtml(it.ten_hang_muc)}</b><br style="mso-data-placement:same-cell;"/>
                <span style="font-size:10.5px; color:#64748b;">Phân loại: ${escapeAccHtml(it.loai_hang_muc || "Viện phí")}</span>
            </td>
            <td style="padding:7px; border:1px solid #cbd5e1; text-align:center; font-weight:bold;">${it.so_luong || 1}</td>
            <td style="padding:7px; border:1px solid #cbd5e1; text-align:right;">${Number(it.don_gia || 0).toLocaleString("vi-VN")}</td>
            <td style="padding:7px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#0f766e;">${Number(it.thanh_tien || 0).toLocaleString("vi-VN")}</td>
        </tr>
    `).join("");

    const outsideText = formatOutsideMedicinesListText(inv.outside_medicines);
    const outsideRowHtml = outsideText
        ? `
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-top:10px; margin-bottom:10px;">
                <tr>
                    <td colspan="5" style="padding:8px 10px; background:#fffbeb; border:1px solid #f59e0b; color:#92400e; font-size:11.5px;">
                        <b>Lưu ý thuốc hết kho (0đ — không tính vào hóa đơn):</b> Nhắc bệnh nhân tự mua ngoài: <b>${escapeAccHtml(outsideText)}</b>.
                    </td>
                </tr>
            </table>
        `
        : "";

    return `
        <div style="font-family: Arial, sans-serif; color: #0f172a; font-size: 12px;">
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:10px;">
                <tr>
                    <td colspan="3" style="vertical-align:top; padding:4px 0;">
                        <div style="font-size:11px; font-weight:bold; color:#334155;">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                        <div style="font-size:13.5px; font-weight:800; color:#0f766e;">TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</div>
                        <div style="font-size:10.5px; color:#64748b;">Địa chỉ: Phường Hải Châu, TP. Đà Nẵng • ĐT: (0236) 3822 292</div>
                    </td>
                    <td colspan="2" style="vertical-align:top; text-align:right; padding:4px 0; font-size:11px;">
                        <div style="font-weight:bold; color:#047857;">ĐÃ THU TIỀN VIỆN PHÍ</div>
                        <div>Số HĐ: <b>#${escapeAccHtml(inv.ma_hoa_don)}</b></div>
                        <div>Hồ sơ khám: <b>#${escapeAccHtml(inv.ma_ho_so_kham)}</b></div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:12px;">
                <tr>
                    <td colspan="5" style="text-align:center; padding:10px 6px; background:#f0fdfa; border:1px solid #99f6e4;">
                        <div style="font-size:16px; font-weight:800; text-transform:uppercase; color:#0f172a;">
                            HÓA ĐƠN THU TIỀN VIỆN PHÍ & BẢO HIỂM Y TẾ
                        </div>
                        <div style="font-size:11.5px; font-weight:bold; color:#0f766e; margin-top:3px;">
                            ${escapeAccHtml(inv.loai_hoa_don_label)}
                        </div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:12px; font-size:12px;">
                <tr>
                    <td colspan="3" style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc;">
                        <b>Họ và tên người bệnh:</b> <span style="text-transform:uppercase; font-weight:bold;">${escapeAccHtml(inv.ten_benh_nhan)}</span> (#${escapeAccHtml(inv.ma_benh_nhan)})
                    </td>
                    <td colspan="2" style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc; mso-number-format:'\\@';">
                        <b>Số VNeID:</b> ${escapeAccHtml(inv.vneid)}
                    </td>
                </tr>
                <tr>
                    <td colspan="3" style="padding:6px 8px; border:1px solid #cbd5e1;">
                        <b>Mã thẻ BHYT:</b> ${hasBhyt ? `${escapeAccHtml(inv.so_the_bhyt)} (Quỹ BHYT hưởng 80%)` : "Không có BHYT (Viện phí 100%)"}
                    </td>
                    <td colspan="2" style="padding:6px 8px; border:1px solid #cbd5e1;">
                        <b>Khoa / Phòng:</b> ${escapeAccHtml(inv.ten_khoa)} (Phòng ${escapeAccHtml(inv.so_phong)})
                    </td>
                </tr>
                <tr>
                    <td colspan="5" style="padding:6px 8px; border:1px solid #cbd5e1;">
                        <b>Chẩn đoán / Nội dung:</b> ${escapeAccHtml(inv.ket_luan_chan_doan)}
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:10px;">
                <thead>
                    <tr style="background:#0d9488; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #0f766e; width:45px; text-align:center;">STT</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:left; width:340px;">Tên Dịch Vụ Khám / Cận Lâm Sàng / Thuốc</th>
                        <th style="padding:7px; border:1px solid #0f766e; width:60px; text-align:center;">SL</th>
                        <th style="padding:7px; border:1px solid #0f766e; width:125px; text-align:right;">Đơn Giá (VNĐ)</th>
                        <th style="padding:7px; border:1px solid #0f766e; width:135px; text-align:right;">Thành Tiền (VNĐ)</th>
                    </tr>
                </thead>
                <tbody>
                    ${itemsRowsHtml}
                    <tr style="background:#f8fafc; font-weight:bold;">
                        <td colspan="4" style="padding:7px 8px; border:1px solid #cbd5e1; text-align:right;">1. Tổng chi phí gốc:</td>
                        <td style="padding:7px 8px; border:1px solid #cbd5e1; text-align:right;">${inv.tong_tien_goc.toLocaleString("vi-VN")} đ</td>
                    </tr>
                    <tr style="background:#f0fdfa; font-weight:bold; color:#0f766e;">
                        <td colspan="4" style="padding:7px 8px; border:1px solid #cbd5e1; text-align:right;">2. Quỹ Bảo hiểm Y tế chi trả (${hasBhyt ? '80%' : '0%'}):</td>
                        <td style="padding:7px 8px; border:1px solid #cbd5e1; text-align:right;">- ${inv.tien_bhyt_chi_tra.toLocaleString("vi-VN")} đ</td>
                    </tr>
                    <tr style="background:#fff1f2; font-weight:800; color:#e11d48; font-size:13px;">
                        <td colspan="4" style="padding:8px; border:1px solid #fda4af; text-align:right; text-transform:uppercase;">3. Thực thu bệnh nhân đồng chi trả:</td>
                        <td style="padding:8px; border:1px solid #fda4af; text-align:right;">${inv.tien_benh_nhan_tra.toLocaleString("vi-VN")} đ</td>
                    </tr>
                </tbody>
            </table>

            ${outsideRowHtml}

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:14px; font-size:11.5px;">
                <tr>
                    <td colspan="3" style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc;">
                        <b>Phương thức thu:</b> ${escapeAccHtml(inv.phuong_thuc_thanh_toan)}
                    </td>
                    <td colspan="2" style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc; mso-number-format:'\\@';">
                        <b>Mã giao dịch:</b> ${escapeAccHtml(inv.ma_giao_dich_ngan_hang)}
                    </td>
                </tr>
                <tr>
                    <td colspan="3" style="padding:6px 8px; border:1px solid #cbd5e1; mso-number-format:'\\@';">
                        <b>STK Bệnh nhân:</b> ${escapeAccHtml(inv.stk_ngan_hang)}
                    </td>
                    <td colspan="2" style="padding:6px 8px; border:1px solid #cbd5e1;">
                        <b>Thời gian thu:</b> ${escapeAccHtml(inv.thoi_gian_thu)}
                    </td>
                </tr>
                <tr>
                    <td colspan="5" style="padding:6px 8px; border:1px solid #cbd5e1;">
                        <b>STK Bệnh viện nhận:</b> ${escapeAccHtml(inv.stk_benh_vien)}
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-top:14px; font-size:12px;">
                <tr>
                    <td colspan="3" style="text-align:center; padding:10px; vertical-align:top;">
                        <b>BỆNH NHÂN / NGƯỜI NHÀ BỆNH NHÂN</b><br/>
                        <span style="font-size:10.5px; color:#64748b; font-style:italic;">(Ký và ghi rõ họ tên)</span><br/><br/><br/><br/>
                        <span style="color:#94a3b8;">..................................................</span>
                    </td>
                    <td colspan="2" style="text-align:center; padding:10px; vertical-align:top;">
                        <b>KẾ TOÁN THU NGÂN (QUẦY P104)</b><br/>
                        <span style="font-size:10.5px; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên & đóng dấu xác nhận)</span><br/><br/>
                        <b style="color:#059669; font-size:11px;">✓ Đã xác thực giao dịch điện tử</b><br/><br/>
                        <b style="color:#0f766e;">${escapeAccHtml(inv.nguoi_thu_tien)}</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

function downloadCurrentInvoiceExcel() {
    if (!currentExportedInvoice) return;

    const inv = currentExportedInvoice;
    const bodyHtml = buildSingleInvoiceExcelHtml(inv);
    const excelDoc = `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:x="urn:schemas-microsoft-com:office:excel"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
            <meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>
            <style>
                body { font-family: Arial, sans-serif; color: #0f172a; }
                table { border-collapse: collapse; }
                br { mso-data-placement: same-cell; }
            </style>
            <!--[if gte mso 9]>
            <xml>
                <x:ExcelWorkbook>
                    <x:ExcelWorksheets>
                        <x:ExcelWorksheet>
                            <x:Name>Hoa_Don_${inv.ma_hoa_don}</x:Name>
                            <x:WorksheetOptions>
                                <x:DisplayGridlines/>
                                <x:Print>
                                    <x:ValidPrinterInfo/>
                                    <x:HorizontalResolution>600</x:HorizontalResolution>
                                    <x:VerticalResolution>600</x:VerticalResolution>
                                </x:Print>
                            </x:WorksheetOptions>
                        </x:ExcelWorksheet>
                    </x:ExcelWorksheets>
                </x:ExcelWorkbook>
            </xml>
            <![endif]-->
        </head>
        <body>${bodyHtml}</body>
        </html>
    `;

    const blob = new Blob(["\uFEFF" + excelDoc], { type: "application/vnd.ms-excel;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Hoa_Don_Vien_Phi_${inv.ma_hoa_don}_${inv.ma_ho_so_kham}.xls`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Giữ alias để tránh lỗi nếu có nơi gọi tên cũ
function downloadCurrentInvoiceHtml() {
    downloadCurrentInvoiceExcel();
}

function openInvoiceExportById(maHoaDon) {
    if (!cachedAccountantData) return;
    const inv = (cachedAccountantData.invoices || []).find(
        i => String(i.ma_hoa_don) === String(maHoaDon)
    );
    if (!inv) {
        showAccountantNoticeModal("Không Tìm Thấy Hóa Đơn", `Không tìm thấy hóa đơn #${maHoaDon}!`, true);
        return;
    }
    showAndExportHospitalInvoiceModal(inv);
}

function openInvoiceExportByClsOrder(maChiDinhCls, maHoSoKham) {
    if (!cachedAccountantData) return;
    const invoices = cachedAccountantData.invoices || [];

    const cls = (cachedAccountantData.cls_orders || []).find(
        c => String(c.ma_chi_dinh_cls) === String(maChiDinhCls)
    );

    let matchedInv = invoices.find(
        i => String(i.ma_ho_so_kham) === String(maHoSoKham) && i.loai_hoa_don === "Dot1_ThuTienCLS"
    ) || invoices.find(i => String(i.ma_ho_so_kham) === String(maHoSoKham));

    if (matchedInv) {
        const invCopy = {
            ...matchedInv,
            so_phong: (cls && cls.phong_thuc_hien) ? cls.phong_thuc_hien : matchedInv.so_phong
        };
        showAndExportHospitalInvoiceModal(invCopy);
        return;
    }

    if (!cls) return;

    const donGia = Number(cls.don_gia_cls || 0);
    const bhytTra = cls.so_the_bhyt ? Math.round(donGia * 0.8) : 0;
    const bnTra = donGia - bhytTra;

    showAndExportHospitalInvoiceModal({
        ma_hoa_don: "HD-CLS-" + cls.ma_chi_dinh_cls,
        ma_ho_so_kham: cls.ma_ho_so_kham,
        so_thu_tu_kham: cls.so_thu_tu_kham,
        ten_benh_nhan: cls.ten_benh_nhan,
        ma_benh_nhan: cls.ma_benh_nhan,
        vneid: cls.vneid,
        so_the_bhyt: cls.so_the_bhyt,
        stk_ngan_hang: cls.stk_ngan_hang,
        ten_khoa: "Khoa Cận Lâm Sàng",
        so_phong: cls.phong_thuc_hien || "P201",
        ket_luan_chan_doan: cls.ten_dich_vu_cls,
        loai_hoa_don: "Dot1_ThuTienCLS",
        tong_tien_goc: donGia,
        tien_bhyt_chi_tra: bhytTra,
        tien_benh_nhan_tra: bnTra,
        phuong_thuc_thanh_toan: "ChuyenKhoan_VietQR",
        items: [
            {
                ten_hang_muc: cls.ten_dich_vu_cls,
                loai_hang_muc: "DichVuCLS",
                so_luong: 1,
                don_gia: donGia,
                thanh_tien: donGia
            }
        ],
        outside_medicines: []
    });
}

function printCurrentHospitalInvoice() {
    const area = document.getElementById("printable-invoice-area");
    if (!area || !currentExportedInvoice) return;

    const printWin = window.open("", "_blank", "width=880,height=760");
    if (!printWin) {
        window.print();
        return;
    }

    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="utf-8"/>
            <title>Hoa_Don_Vien_Phi_${currentExportedInvoice.ma_hoa_don} - ${escapeAccHtml(currentExportedInvoice.ten_benh_nhan)}</title>
            <script src="https://cdn.tailwindcss.com"></script>
            <style>
                @page { size: A4 portrait; margin: 12mm; }
                body { font-family: Arial, sans-serif; background: #fff; color: #0f172a; }
                @media print { .no-print { display: none !important; } }
            </style>
        </head>
        <body class="p-4">
            <div class="no-print max-w-2xl mx-auto mb-3 p-3 rounded-xl bg-teal-50 border border-teal-200 text-xs flex items-center justify-between gap-2">
                <span>Trong hộp thoại in, chọn máy in đích <b>"Lưu dưới dạng PDF / Save as PDF"</b> để xuất file PDF.</span>
                <button type="button" onclick="window.print()" class="px-3.5 py-1.5 rounded-lg bg-teal-600 text-white font-bold">Lưu PDF / In ngay</button>
            </div>
            <div class="max-w-2xl mx-auto border border-slate-300 rounded-2xl p-6 space-y-4">
                ${area.innerHTML}
            </div>
            <script>
                window.onload = function() {
                    setTimeout(function() {
                        window.print();
                    }, 350);
                };
            </script>
        </body>
        </html>
    `);
    printWin.document.close();
}

// =========================================================================
// 1. TẢI DỮ LIỆU KẾ TOÁN TỪ MYSQL
// =========================================================================
async function loadAccountantDashboard() {
    try {
        const res = await fetch(`${ACCOUNTANT_API_BASE}/dashboard-data`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success") return;

        cachedAccountantData = data;
        populateLedgerYearOptions();

        const overallStats = calculateHospitalRevenueSummary(false);

        document.getElementById("badge-acc-cls").textContent = overallStats.unpaidCls.length;
        document.getElementById("badge-acc-exam").textContent = overallStats.unpaidInv.length;
        document.getElementById("badge-acc-ledger").textContent = overallStats.allInvoices.length;

        renderAccountantClsTable(false);
        renderAccountantExamInvoices(false);
        renderAccountantLedgerTable(false);
    } catch (e) {
        console.error("Lỗi tải dữ liệu Kế toán:", e);
    }
}

/**
 * Tính toán toàn bộ số liệu Báo cáo Doanh thu Viện phí (có hỗ trợ lọc theo Ngày / Tuần / Tháng / Năm)
 */
function calculateHospitalRevenueSummary(usePeriodFilter = true) {
    const period = usePeriodFilter ? getActiveLedgerPeriodFilter() : { type: "ALL", label: "Tất cả thời gian" };

    const rawInvoices = cachedAccountantData?.invoices || [];
    const rawCls = cachedAccountantData?.cls_orders || [];

    const allInvoices = usePeriodFilter
        ? rawInvoices.filter(i => isYmdInPeriod(extractInvoiceDateYmd(i), period))
        : rawInvoices;

    const allCls = usePeriodFilter
        ? rawCls.filter(c => isYmdInPeriod(extractClsDateYmd(c), period))
        : rawCls;

    const paidInv = allInvoices.filter(i => i.trang_thai_thu === "DaThu");
    const unpaidInv = allInvoices.filter(i => i.trang_thai_thu !== "DaThu");
    const unpaidCls = allCls.filter(c => c.trang_thai_nop_tien === "ChuaNop");

    const paidGoc = paidInv.reduce((s, i) => s + Number(i.tong_tien_goc || 0), 0);
    const paidBhyt = paidInv.reduce((s, i) => s + Number(i.tien_bhyt_chi_tra || 0), 0);
    const paidPatient = paidInv.reduce((s, i) => s + Number(i.tien_benh_nhan_tra || 0), 0);

    const sumByMethod = (methodCode) => {
        const list = paidInv.filter(i => resolveInvoiceMethodCode(i) === methodCode);
        return {
            count: list.length,
            goc: list.reduce((s, i) => s + Number(i.tong_tien_goc || 0), 0),
            bhyt: list.reduce((s, i) => s + Number(i.tien_bhyt_chi_tra || 0), 0),
            bn: list.reduce((s, i) => s + Number(i.tien_benh_nhan_tra || 0), 0)
        };
    };

    const methodVnpay = sumByMethod("VNPay");
    const methodVietQr = sumByMethod("ChuyenKhoan_VietQR");
    const methodCash = sumByMethod("TienMat");
    const methodVneid = sumByMethod("ViDienTu_VNeID");

    const sumByType = (typeCode) => {
        const list = paidInv.filter(i => i.loai_hoa_don === typeCode);
        return {
            count: list.length,
            goc: list.reduce((s, i) => s + Number(i.tong_tien_goc || 0), 0),
            bhyt: list.reduce((s, i) => s + Number(i.tien_bhyt_chi_tra || 0), 0),
            bn: list.reduce((s, i) => s + Number(i.tien_benh_nhan_tra || 0), 0)
        };
    };

    const dot1ClsPaid = sumByType("Dot1_ThuTienCLS");
    const dot2ExamPaid = sumByType("Dot2_ThuTienKhamVaThuoc");

    const unpaidInvGoc = unpaidInv.reduce((s, i) => s + Number(i.tong_tien_goc || 0), 0);
    const unpaidInvBhyt = unpaidInv.reduce((s, i) => s + Number(i.tien_bhyt_chi_tra || 0), 0);
    const unpaidInvPatient = unpaidInv.reduce((s, i) => s + Number(i.tien_benh_nhan_tra || 0), 0);

    let unpaidClsGoc = 0;
    let unpaidClsBhyt = 0;
    let unpaidClsPatient = 0;
    unpaidCls.forEach(c => {
        const gia = Number(c.don_gia_cls || 0);
        const bhyt = c.so_the_bhyt ? Math.round(gia * 0.8) : 0;
        const bn = gia - bhyt;
        unpaidClsGoc += gia;
        unpaidClsBhyt += bhyt;
        unpaidClsPatient += bn;
    });

    const unpaidTotalCount = unpaidInv.length + unpaidCls.length;
    const unpaidTotalGoc = unpaidInvGoc + unpaidClsGoc;
    const unpaidTotalBhyt = unpaidInvBhyt + unpaidClsBhyt;
    const unpaidTotalPatient = unpaidInvPatient + unpaidClsPatient;

    const grandTotalCount = paidInv.length + unpaidTotalCount;
    const grandTotalGoc = paidGoc + unpaidTotalGoc;
    const grandTotalBhyt = paidBhyt + unpaidTotalBhyt;
    const grandTotalPatient = paidPatient + unpaidTotalPatient;
    const collectionRate = grandTotalGoc > 0 ? ((paidGoc / grandTotalGoc) * 100).toFixed(1) : "100.0";

    return {
        period,
        allInvoices,
        paidInv,
        unpaidInv,
        unpaidCls,
        paidGoc,
        paidBhyt,
        paidPatient,
        methodVnpay,
        methodVietQr,
        methodCash,
        methodVneid,
        dot1ClsPaid,
        dot2ExamPaid,
        unpaidInvGoc,
        unpaidInvBhyt,
        unpaidInvPatient,
        unpaidClsGoc,
        unpaidClsBhyt,
        unpaidClsPatient,
        unpaidTotalCount,
        unpaidTotalGoc,
        unpaidTotalBhyt,
        unpaidTotalPatient,
        grandTotalCount,
        grandTotalGoc,
        grandTotalBhyt,
        grandTotalPatient,
        collectionRate
    };
}

// =========================================================================
// 2. VIEW 1: THU PHÍ CẬN LÂM SÀNG (ĐỢT 1 • 10 DÒNG / TRANG)
// =========================================================================
function setAccClsToday() {
    const dtEl = document.getElementById("acc-cls-date-filter");
    if (dtEl) dtEl.value = formatYmdLocal(new Date());
    renderAccountantClsTable(true);
}

function clearAccClsFilters() {
    const kwEl = document.getElementById("acc-cls-search");
    const stEl = document.getElementById("acc-cls-status-filter");
    const dtEl = document.getElementById("acc-cls-date-filter");
    const sortEl = document.getElementById("acc-cls-sort");

    if (kwEl) kwEl.value = "";
    if (stEl) stEl.value = "ALL";
    if (dtEl) dtEl.value = "";
    if (sortEl) sortEl.value = "ASC";
    renderAccountantClsTable(true);
}

function goToAccClsPage(page) {
    accClsCurrentPage = Math.max(1, page);
    renderAccountantClsTable(false);
}

function renderAccountantClsTable(resetPage = true) {
    if (!cachedAccountantData) return;
    const tbody = document.getElementById("acc-cls-tbody");
    if (!tbody) return;

    if (resetPage) accClsCurrentPage = 1;

    const keyword = (document.getElementById("acc-cls-search")?.value || "").toLowerCase().trim();
    const statusFilter = document.getElementById("acc-cls-status-filter")?.value || "ALL";
    const dateFilter = document.getElementById("acc-cls-date-filter")?.value || "";
    const sortOrder = document.getElementById("acc-cls-sort")?.value || "ASC";

    const list = (cachedAccountantData.cls_orders || []).filter(c => {
        if (statusFilter !== "ALL" && c.trang_thai_nop_tien !== statusFilter) return false;

        if (dateFilter) {
            const ordDate = extractClsDateYmd(c);
            if (ordDate !== dateFilter) return false;
        }

        if (!keyword) return true;
        return (c.ten_benh_nhan || "").toLowerCase().includes(keyword) ||
               String(c.ma_ho_so_kham || "").toLowerCase().includes(keyword) ||
               String(c.ma_benh_nhan || "").toLowerCase().includes(keyword) ||
               String(c.ma_chi_dinh_cls || "").toLowerCase().includes(keyword) ||
               (c.vneid || "").toLowerCase().includes(keyword) ||
               (c.ten_dich_vu_cls || "").toLowerCase().includes(keyword);
    });

    list.sort((a, b) => {
        const dA = extractClsDateYmd(a);
        const dB = extractClsDateYmd(b);
        if (dA !== dB) {
            return sortOrder === "ASC" ? dA.localeCompare(dB) : dB.localeCompare(dA);
        }
        return sortOrder === "ASC"
            ? String(a.ma_chi_dinh_cls || "").localeCompare(String(b.ma_chi_dinh_cls || ""))
            : String(b.ma_chi_dinh_cls || "").localeCompare(String(a.ma_chi_dinh_cls || ""));
    });

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="p-8 text-center text-slate-400">Không có chỉ định Cận lâm sàng nào khớp với bộ lọc hiện tại.</td></tr>`;
        renderAccountantPagination("acc-cls-tbody", "acc-cls-pagination", 0, 1, ACCOUNTANT_PAGE_SIZE, "goToAccClsPage");
        return;
    }

    const totalPages = Math.max(1, Math.ceil(list.length / ACCOUNTANT_PAGE_SIZE));
    if (accClsCurrentPage > totalPages) accClsCurrentPage = totalPages;
    const startIdx = (accClsCurrentPage - 1) * ACCOUNTANT_PAGE_SIZE;
    const pageRows = list.slice(startIdx, startIdx + ACCOUNTANT_PAGE_SIZE);

    tbody.innerHTML = pageRows.map(c => {
        const isPaid = c.trang_thai_nop_tien === "DaNop";
        const hasBhyt = Boolean(c.so_the_bhyt);
        const donGia = Number(c.don_gia_cls || 0);
        const bhytTra = hasBhyt ? Math.round(donGia * 0.8) : 0;
        const bnTra = donGia - bhytTra;
        const phongCls = c.phong_thuc_hien || "P201";
        const safeName = String(c.ten_benh_nhan || "").replace(/'/g, "\\'");

        return `
            <tr class="${isPaid ? 'bg-slate-50/60' : 'bg-amber-50/30 hover:bg-amber-50/70'} transition">
                <td class="p-3.5 font-bold text-teal-700">
                    Hồ sơ #${c.ma_ho_so_kham}<br/>
                    <span class="text-[10px] px-1.5 py-0.5 rounded bg-teal-600/10 text-teal-800">STT #${c.so_thu_tu_kham || "-"} • #${c.ma_chi_dinh_cls}</span>
                </td>
                <td class="p-3.5 font-bold text-slate-900">
                    ${c.ten_benh_nhan || "-"} (Mã BN: #${c.ma_benh_nhan})<br/>
                    <span class="text-[11px] text-slate-500 font-normal">VNeID: <b>${c.vneid || "-"}</b> • STK: <b>${c.stk_ngan_hang || "-"}</b></span>
                </td>
                <td class="p-3.5">
                    ${hasBhyt
                        ? `<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[11px]">${c.so_the_bhyt} (Hưởng 80%)</span>`
                        : `<span class="text-slate-400">Viện phí 100%</span>`}
                </td>
                <td class="p-3.5">
                    <b class="text-indigo-900">${c.ten_dich_vu_cls || "-"}</b><br/>
                    <span class="text-[11px] text-slate-500">Thực hiện tại: Phòng ${phongCls}</span>
                </td>
                <td class="p-3.5 font-semibold">${donGia.toLocaleString("vi-VN")}đ</td>
                <td class="p-3.5 font-bold text-teal-700">${bhytTra.toLocaleString("vi-VN")}đ</td>
                <td class="p-3.5 font-extrabold text-rose-600 text-sm">${bnTra.toLocaleString("vi-VN")}đ</td>
                <td class="p-3.5">
                    <span class="px-2.5 py-1 rounded-full text-[11px] font-bold inline-block whitespace-nowrap ${isPaid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">
                        ${isPaid ? `Đã thu • Đã chuyển ${phongCls}` : 'Chờ thu phí CLS'}
                    </span>
                </td>
                <td class="p-3.5 text-right">
                    ${!isPaid ? `
                        <button type="button" onclick="confirmCollectCls('${c.ma_chi_dinh_cls}', '${c.ma_ho_so_kham}', '${safeName}', ${bnTra})"
                                class="px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs inline-flex items-center gap-1 shadow-sm transition whitespace-nowrap">
                            <span class="material-symbols-outlined text-sm">check_circle</span>
                            <span>Xác nhận Thu tiền</span>
                        </button>
                    ` : `
                        <button type="button" onclick="openInvoiceExportByClsOrder('${c.ma_chi_dinh_cls}', '${c.ma_ho_so_kham}')"
                                class="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-teal-600 text-teal-700 hover:text-white border border-teal-300 font-bold text-[11px] inline-flex items-center gap-1 transition whitespace-nowrap">
                            <span class="material-symbols-outlined text-xs">receipt_long</span>
                            <span>Xuất hóa đơn</span>
                        </button>
                    `}
                </td>
            </tr>
        `;
    }).join("");

    renderAccountantPagination(
        "acc-cls-tbody",
        "acc-cls-pagination",
        list.length,
        accClsCurrentPage,
        ACCOUNTANT_PAGE_SIZE,
        "goToAccClsPage",
        { itemLabel: "chỉ định" }
    );
}

// =========================================================================
// 3. VIEW 2: THU VIỆN PHÍ KHÁM & ĐƠN THUỐC (ĐỢT 2 • 10 HÓA ĐƠN / TRANG)
// =========================================================================
function setAccExamToday() {
    const dtEl = document.getElementById("acc-inv-date-filter");
    if (dtEl) dtEl.value = formatYmdLocal(new Date());
    renderAccountantExamInvoices(true);
}

function clearAccExamFilters() {
    const kwEl = document.getElementById("acc-inv-search");
    const stEl = document.getElementById("acc-inv-status-filter");
    const dtEl = document.getElementById("acc-inv-date-filter");

    if (kwEl) kwEl.value = "";
    if (stEl) stEl.value = "ALL";
    if (dtEl) dtEl.value = "";
    renderAccountantExamInvoices(true);
}

function goToAccExamPage(page) {
    accExamCurrentPage = Math.max(1, page);
    renderAccountantExamInvoices(false);
    document.getElementById("acc-view-exam")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderAccountantExamInvoices(resetPage = true) {
    if (!cachedAccountantData) return;
    const container = document.getElementById("acc-exam-invoices-list");
    if (!container) return;

    if (resetPage) accExamCurrentPage = 1;

    const keyword = (document.getElementById("acc-inv-search")?.value || "").toLowerCase().trim();
    const statusFilter = document.getElementById("acc-inv-status-filter")?.value || "ALL";
    const dateFilter = document.getElementById("acc-inv-date-filter")?.value || "";

    const list = (cachedAccountantData.invoices || []).filter(inv => {
        if (statusFilter !== "ALL" && inv.trang_thai_thu !== statusFilter) return false;

        if (dateFilter) {
            const invDate = extractInvoiceDateYmd(inv);
            if (invDate !== dateFilter) return false;
        }

        if (!keyword) return true;
        return (inv.ten_benh_nhan || "").toLowerCase().includes(keyword) ||
               String(inv.ma_hoa_don || "").toLowerCase().includes(keyword) ||
               String(inv.ma_ho_so_kham || "").toLowerCase().includes(keyword) ||
               String(inv.ma_benh_nhan || "").toLowerCase().includes(keyword) ||
               (inv.vneid || "").toLowerCase().includes(keyword);
    });

    if (list.length === 0) {
        container.innerHTML = `<div class="p-8 text-center hospital-card rounded-2xl text-xs text-slate-400">Không tìm thấy hóa đơn viện phí nào khớp với bộ lọc hiện tại.</div>`;
        renderAccountantPagination("acc-exam-invoices-list", "acc-exam-pagination", 0, 1, ACCOUNTANT_PAGE_SIZE, "goToAccExamPage", { isCardList: true, itemLabel: "hóa đơn" });
        return;
    }

    const totalPages = Math.max(1, Math.ceil(list.length / ACCOUNTANT_PAGE_SIZE));
    if (accExamCurrentPage > totalPages) accExamCurrentPage = totalPages;
    const startIdx = (accExamCurrentPage - 1) * ACCOUNTANT_PAGE_SIZE;
    const pageRows = list.slice(startIdx, startIdx + ACCOUNTANT_PAGE_SIZE);

    container.innerHTML = pageRows.map(inv => {
        const isPaid = inv.trang_thai_thu === "DaThu";
        const displayItems = (inv.items && inv.items.length > 0)
            ? inv.items
            : [
                {
                    ten_hang_muc: `Công khám lâm sàng & Đơn thuốc ngoại trú (${inv.ten_khoa || "Chuyên khoa"})`,
                    loai_hang_muc: "PhiKhamVaThuoc",
                    so_luong: 1,
                    don_gia: inv.tong_tien_goc,
                    thanh_tien: inv.tong_tien_goc
                }
            ];

        const itemsHtml = displayItems.map(it => `
            <tr class="border-b border-slate-100">
                <td class="py-1.5 font-semibold text-slate-800">${escapeAccHtml(it.ten_hang_muc)} <span class="text-[10px] text-slate-400">(${escapeAccHtml(it.loai_hang_muc || "Viện phí")})</span></td>
                <td class="py-1.5 text-center">${it.so_luong}</td>
                <td class="py-1.5 text-right">${Number(it.don_gia || 0).toLocaleString("vi-VN")}đ</td>
                <td class="py-1.5 text-right font-bold text-teal-700">${Number(it.thanh_tien || 0).toLocaleString("vi-VN")}đ</td>
            </tr>
        `).join("");

        const outsideNoteHtml = buildOutsideMedicinesNoticeHtml(inv.outside_medicines, false);
        const cleanDiag = String(inv.ket_luan_chan_doan || "Khám lâm sàng & Cận lâm sàng").replace(/^\[[A-Za-z0-9.]+\]\s*/, "");

        return `
            <div class="hospital-card rounded-2xl p-5 border ${isPaid ? 'border-slate-200' : 'border-2 border-rose-300'} space-y-3 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                    <div>
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="px-2.5 py-0.5 rounded bg-indigo-50 text-indigo-800 font-bold">Hóa đơn #${inv.ma_hoa_don}</span>
                            <span class="text-slate-500 font-semibold">Hồ sơ #${inv.ma_ho_so_kham} • Phòng ${inv.so_phong || "P102"} (${inv.ten_khoa || ""})</span>
                            ${Array.isArray(inv.outside_medicines) && inv.outside_medicines.length > 0 ? `
                                <span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px] border border-amber-300">
                                    Có ${inv.outside_medicines.length} thuốc mua ngoài (0đ)
                                </span>
                            ` : ""}
                        </div>
                        <h3 class="font-heading font-bold text-base text-slate-900 mt-1">
                            ${inv.ten_benh_nhan || "Bệnh nhân"} (Mã BN: #${inv.ma_benh_nhan} • VNeID: ${inv.vneid || "-"})
                            <span class="text-xs font-semibold text-emerald-700 ml-2">BHYT: ${inv.so_the_bhyt || "Không có"}</span>
                        </h3>
                        <p class="text-slate-600 mt-0.5">
                            Chẩn đoán: <b>${escapeAccHtml(cleanDiag)}</b>
                            • STK Bệnh nhân: <b class="text-indigo-700">${inv.stk_ngan_hang || "Chưa cập nhật"}</b>
                        </p>
                    </div>

                    <div class="flex items-center gap-2">
                        <span class="px-3 py-1 rounded-full font-bold ${isPaid ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-700'}">
                            ${isPaid ? `Đã thu (${formatPaymentMethodLabel(inv.phuong_thuc_thanh_toan, inv.ma_giao_dich_ngan_hang)})` : 'Chờ thu viện phí'}
                        </span>
                        ${!isPaid ? `
                            <button type="button" onclick="confirmCollectInvoice('${inv.ma_hoa_don}')"
                                    class="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold flex items-center gap-1.5 shadow transition">
                                <span class="material-symbols-outlined text-base">payments</span>
                                <span>Xác Nhận Thu & Xuất HĐ (${Number(inv.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}đ)</span>
                            </button>
                        ` : `
                            <button type="button" onclick="openInvoiceExportById('${inv.ma_hoa_don}')"
                                    class="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-teal-600 text-teal-800 hover:text-white border border-teal-300 font-bold flex items-center gap-1.5 transition">
                                <span class="material-symbols-outlined text-base">print</span>
                                <span>Xuất Hóa Đơn (Excel / PDF)</span>
                            </button>
                        `}
                    </div>
                </div>

                <table class="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr class="text-slate-500 border-b border-slate-200">
                            <th class="pb-1.5">Hạng mục Viện phí / Thuốc</th>
                            <th class="pb-1.5 text-center">Số lượng</th>
                            <th class="pb-1.5 text-right">Đơn giá</th>
                            <th class="pb-1.5 text-right">Thành tiền</th>
                        </tr>
                    </thead>
                    <tbody>${itemsHtml}</tbody>
                </table>

                ${outsideNoteHtml}

                <div class="pt-2 flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200">
                    <span>Tổng tiền gốc: <b>${Number(inv.tong_tien_goc || 0).toLocaleString("vi-VN")}đ</b></span>
                    <span class="text-teal-700 font-bold">BHYT chi trả: ${Number(inv.tien_bhyt_chi_tra || 0).toLocaleString("vi-VN")}đ</span>
                    <span class="text-rose-600 font-extrabold text-sm">Bệnh nhân trả: ${Number(inv.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}đ</span>
                    <span class="text-[11px] text-slate-600">STK Bệnh viện nhận: <b>${inv.stk_benh_vien || "0041000888999 - Vietcombank"}</b></span>
                </div>
            </div>
        `;
    }).join("");

    renderAccountantPagination(
        "acc-exam-invoices-list",
        "acc-exam-pagination",
        list.length,
        accExamCurrentPage,
        ACCOUNTANT_PAGE_SIZE,
        "goToAccExamPage",
        { isCardList: true, itemLabel: "hóa đơn" }
    );
}

// =========================================================================
// 4. VIEW 3: SỔ HÓA ĐƠN (LỌC THEO NGÀY / TUẦN / THÁNG / NĂM • 10 DÒNG / TRANG)
// =========================================================================
function ensureLedgerSummaryAndFilterDOM() {
    const tbody = document.getElementById("acc-ledger-tbody");
    if (!tbody || document.getElementById("acc-ledger-summary-box")) return;

    const tableEl = tbody.closest("table");
    const tableWrapper = tableEl ? tableEl.parentElement : null;
    if (!tableWrapper || !tableWrapper.parentElement) return;

    const today = new Date();
    const todayYmd = formatYmdLocal(today);
    const currentMonth = todayYmd.substring(0, 7);
    const currentYear = today.getFullYear();

    const summaryContainer = document.createElement("div");
    summaryContainer.id = "acc-ledger-summary-box";
    summaryContainer.className = "space-y-4 mb-4";
    summaryContainer.innerHTML = `
        <div class="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div class="flex flex-wrap items-center gap-2.5">
                <span class="font-extrabold text-teal-950 uppercase flex items-center gap-1.5">
                    <span class="material-symbols-outlined text-base text-teal-700">calendar_month</span>
                    <span>Kỳ thống kê:</span>
                </span>
                <select id="acc-ledger-period-type" onchange="onLedgerPeriodTypeChange()"
                        class="h-9 px-3 rounded-lg border-teal-300 bg-white text-xs font-bold text-teal-800">
                    <option value="ALL">Tất cả thời gian</option>
                    <option value="DAY">Theo ngày</option>
                    <option value="WEEK">Theo tuần</option>
                    <option value="MONTH">Theo tháng</option>
                    <option value="YEAR">Theo năm</option>
                </select>

                <div id="acc-ledger-day-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn ngày:</span>
                    <input id="acc-ledger-day-val" type="date" value="${todayYmd}" onchange="renderAccountantLedgerTable(true)"
                           class="h-9 px-2.5 rounded-lg border-teal-300 bg-white text-xs font-semibold text-slate-800"/>
                </div>

                <div id="acc-ledger-week-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn ngày trong tuần:</span>
                    <input id="acc-ledger-week-date" type="date" value="${todayYmd}" onchange="renderAccountantLedgerTable(true)"
                           class="h-9 px-2.5 rounded-lg border-teal-300 bg-white text-xs font-semibold text-slate-800"/>
                </div>

                <div id="acc-ledger-month-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn tháng:</span>
                    <input id="acc-ledger-month-val" type="month" value="${currentMonth}" onchange="renderAccountantLedgerTable(true)"
                           class="h-9 px-2.5 rounded-lg border-teal-300 bg-white text-xs font-semibold text-slate-800"/>
                </div>

                <div id="acc-ledger-year-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn năm:</span>
                    <select id="acc-ledger-year-val" onchange="renderAccountantLedgerTable(true)"
                            class="h-9 px-3 rounded-lg border-teal-300 bg-white text-xs font-bold text-slate-800">
                        <option value="${currentYear}">Năm ${currentYear}</option>
                    </select>
                </div>
            </div>

            <span id="acc-ledger-period-badge" class="px-3 py-1 rounded-full bg-white border border-teal-200 text-teal-800 font-bold text-[11px]">
                Kỳ đang xem: Tất cả thời gian
            </span>
        </div>

        <div id="acc-ledger-live-cards" class="grid grid-cols-1 md:grid-cols-3 gap-3.5 text-xs"></div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 p-3.5 rounded-xl bg-sky-50/60 border border-sky-200/80 text-xs">
            <div class="lg:col-span-4">
                <label class="font-bold text-slate-700 block mb-1">Tìm kiếm hóa đơn / bệnh nhân</label>
                <input id="acc-ledger-search" type="text" oninput="renderAccountantLedgerTable(true)"
                       placeholder="Mã HĐ (#HD...), tên BN, mã HS, VNeID, mã GD..."
                       class="w-full h-9 px-3 rounded-lg border-slate-300 bg-white text-xs"/>
            </div>
            <div class="lg:col-span-3">
                <label class="font-bold text-slate-700 block mb-1">Trạng thái quyết toán</label>
                <select id="acc-ledger-status" onchange="renderAccountantLedgerTable(true)"
                        class="w-full h-9 px-2.5 rounded-lg border-slate-300 bg-white text-xs font-semibold text-slate-700">
                    <option value="ALL">-- Tất cả (Đã thu & Chưa thu) --</option>
                    <option value="DaThu">Đã thu về STK Bệnh viện</option>
                    <option value="ChuaThu">Chưa thu viện phí</option>
                </select>
            </div>
            <div class="lg:col-span-3">
                <label class="font-bold text-slate-700 block mb-1">Phương thức thanh toán</label>
                <select id="acc-ledger-method" onchange="renderAccountantLedgerTable(true)"
                        class="w-full h-9 px-2.5 rounded-lg border-slate-300 bg-white text-xs font-semibold text-slate-700">
                    <option value="ALL">-- Tất cả phương thức --</option>
                    <option value="VNPay">Thanh toán VNPay</option>
                    <option value="ChuyenKhoan_VietQR">Chuyển khoản VietQR</option>
                    <option value="TienMat">Tiền mặt tại Quầy P104</option>
                    <option value="ViDienTu_VNeID">Ví điện tử VNeID</option>
                </select>
            </div>
            <div class="lg:col-span-2 flex items-end">
                <button type="button" onclick="resetLedgerFilters()"
                        class="w-full h-9 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs flex items-center justify-center gap-1 transition">
                    <span class="material-symbols-outlined text-sm">filter_alt_off</span>
                    <span>Đặt lại</span>
                </button>
            </div>
        </div>
    `;
    tableWrapper.parentElement.insertBefore(summaryContainer, tableWrapper);

    if (tableEl && !document.getElementById("acc-ledger-tfoot")) {
        const tfoot = document.createElement("tfoot");
        tfoot.id = "acc-ledger-tfoot";
        tfoot.className = "bg-slate-50 border-t-2 border-teal-600 text-xs";
        tableEl.appendChild(tfoot);
    }
}

function populateLedgerYearOptions() {
    const yearSelect = document.getElementById("acc-ledger-year-val");
    if (!yearSelect) return;

    const prevVal = yearSelect.value;
    const years = new Set([new Date().getFullYear()]);

    (cachedAccountantData?.invoices || []).forEach(inv => {
        const y = Number(extractInvoiceDateYmd(inv).substring(0, 4));
        if (y >= 2020 && y <= 2100) years.add(y);
    });
    (cachedAccountantData?.cls_orders || []).forEach(c => {
        const y = Number(extractClsDateYmd(c).substring(0, 4));
        if (y >= 2020 && y <= 2100) years.add(y);
    });

    const sortedYears = Array.from(years).sort((a, b) => b - a);
    yearSelect.innerHTML = sortedYears.map(y => `<option value="${y}">Năm ${y}</option>`).join("");

    if (prevVal && sortedYears.includes(Number(prevVal))) {
        yearSelect.value = prevVal;
    }
}

function onLedgerPeriodTypeChange() {
    const type = document.getElementById("acc-ledger-period-type")?.value || "ALL";
    document.getElementById("acc-ledger-day-wrap")?.classList.toggle("hidden", type !== "DAY");
    document.getElementById("acc-ledger-week-wrap")?.classList.toggle("hidden", type !== "WEEK");
    document.getElementById("acc-ledger-month-wrap")?.classList.toggle("hidden", type !== "MONTH");
    document.getElementById("acc-ledger-year-wrap")?.classList.toggle("hidden", type !== "YEAR");
    renderAccountantLedgerTable(true);
}

function resetLedgerFilters() {
    const sEl = document.getElementById("acc-ledger-search");
    const stEl = document.getElementById("acc-ledger-status");
    const mEl = document.getElementById("acc-ledger-method");
    const pType = document.getElementById("acc-ledger-period-type");
    if (sEl) sEl.value = "";
    if (stEl) stEl.value = "ALL";
    if (mEl) mEl.value = "ALL";
    if (pType) pType.value = "ALL";
    onLedgerPeriodTypeChange();
}

function goToAccLedgerPage(page) {
    accLedgerCurrentPage = Math.max(1, page);
    renderAccountantLedgerTable(false);
}

function renderAccountantLedgerTable(resetPage = true) {
    if (!cachedAccountantData) return;
    ensureLedgerSummaryAndFilterDOM();

    const tbody = document.getElementById("acc-ledger-tbody");
    if (!tbody) return;

    if (resetPage) accLedgerCurrentPage = 1;

    const stats = calculateHospitalRevenueSummary(true);

    const setKpi = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };
    setKpi("acc-stat-unpaid-cls", `${stats.unpaidCls.length} chỉ định`);
    setKpi("acc-stat-unpaid-inv", `${stats.unpaidInv.length} hóa đơn`);
    setKpi("acc-stat-bhyt-paid", formatVnd(stats.paidBhyt));
    setKpi("acc-stat-patient-paid", formatVnd(stats.paidPatient));

    const periodBadge = document.getElementById("acc-ledger-period-badge");
    if (periodBadge) {
        periodBadge.textContent = `Kỳ đang xem: ${stats.period.label}`;
    }

    const liveCards = document.getElementById("acc-ledger-live-cards");
    if (liveCards) {
        liveCards.innerHTML = `
            <div class="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                <div class="flex items-center justify-between">
                    <span class="font-extrabold text-emerald-900 uppercase">1. TỔNG TIỀN BỆNH VIỆN ĐÃ THU (${stats.paidInv.length} HĐ)</span>
                    <span class="px-2 py-0.5 rounded-full bg-emerald-600 text-white font-bold text-[10px]">Đạt ${stats.collectionRate}%</span>
                </div>
                <div class="space-y-1 text-slate-700 pt-1 border-t border-emerald-200/80">
                    <div class="flex justify-between"><span>• Tổng chi phí gốc đã thu:</span><b class="text-slate-900">${formatVnd(stats.paidGoc)}</b></div>
                    <div class="flex justify-between"><span>• Quỹ BHYT chi trả (80%):</span><b class="text-teal-700">${formatVnd(stats.paidBhyt)}</b></div>
                    <div class="flex justify-between text-sm pt-0.5"><span>• <b>Thực thu Bệnh nhân:</b></span><b class="text-emerald-700 font-extrabold">${formatVnd(stats.paidPatient)}</b></div>
                </div>
            </div>

            <div class="p-4 rounded-2xl bg-amber-50/80 border border-amber-200 space-y-2">
                <div class="flex items-center justify-between">
                    <span class="font-extrabold text-amber-900 uppercase">2. TỔNG TIỀN BỆNH VIỆN CHƯA THU (${stats.unpaidTotalCount} khoản)</span>
                    <span class="px-2 py-0.5 rounded-full bg-amber-500 text-white font-bold text-[10px]">${stats.unpaidInv.length} HĐ + ${stats.unpaidCls.length} CLS</span>
                </div>
                <div class="space-y-1 text-slate-700 pt-1 border-t border-amber-200/80">
                    <div class="flex justify-between"><span>• Tổng chi phí gốc chưa thu:</span><b class="text-slate-900">${formatVnd(stats.unpaidTotalGoc)}</b></div>
                    <div class="flex justify-between"><span>• BHYT dự kiến chi trả:</span><b class="text-teal-700">${formatVnd(stats.unpaidTotalBhyt)}</b></div>
                    <div class="flex justify-between text-sm pt-0.5"><span>• <b>Bệnh nhân còn phải nộp:</b></span><b class="text-rose-600 font-extrabold">${formatVnd(stats.unpaidTotalPatient)}</b></div>
                </div>
            </div>

            <div class="p-4 rounded-2xl bg-teal-50/70 border border-teal-200 space-y-2">
                <div class="flex items-center justify-between">
                    <span class="font-extrabold text-teal-950 uppercase">3. TỔNG PHÁT SINH TRONG KỲ (${stats.grandTotalCount} khoản)</span>
                    <span class="px-2 py-0.5 rounded-full bg-teal-700 text-white font-bold text-[10px]">Đã thu + Chưa thu</span>
                </div>
                <div class="space-y-1 text-slate-700 pt-1 border-t border-teal-200/80">
                    <div class="flex justify-between"><span>• Tổng chi phí gốc phát sinh:</span><b class="text-slate-900">${formatVnd(stats.grandTotalGoc)}</b></div>
                    <div class="flex justify-between"><span>• Tổng Quỹ BHYT chi trả:</span><b class="text-teal-700">${formatVnd(stats.grandTotalBhyt)}</b></div>
                    <div class="flex justify-between text-sm pt-0.5"><span>• <b>Tổng BN đồng chi trả:</b></span><b class="text-indigo-800 font-extrabold">${formatVnd(stats.grandTotalPatient)}</b></div>
                </div>
            </div>
        `;
    }

    const keyword = (document.getElementById("acc-ledger-search")?.value || "").toLowerCase().trim();
    const statusFilter = document.getElementById("acc-ledger-status")?.value || "ALL";
    const methodFilter = document.getElementById("acc-ledger-method")?.value || "ALL";

    const list = stats.allInvoices.filter(inv => {
        if (statusFilter !== "ALL" && inv.trang_thai_thu !== statusFilter) return false;
        if (methodFilter !== "ALL" && resolveInvoiceMethodCode(inv) !== methodFilter) return false;
        if (!keyword) return true;
        return (inv.ten_benh_nhan || "").toLowerCase().includes(keyword) ||
               String(inv.ma_hoa_don || "").toLowerCase().includes(keyword) ||
               String(inv.ma_ho_so_kham || "").toLowerCase().includes(keyword) ||
               (inv.vneid || "").toLowerCase().includes(keyword) ||
               (inv.ma_giao_dich_ngan_hang || "").toLowerCase().includes(keyword);
    });

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="8" class="p-8 text-center text-slate-400">Không có hóa đơn viện phí nào khớp với kỳ thống kê và bộ lọc hiện tại.</td></tr>`;
        renderAccountantPagination("acc-ledger-tbody", "acc-ledger-pagination", 0, 1, ACCOUNTANT_PAGE_SIZE, "goToAccLedgerPage");
    } else {
        const totalPages = Math.max(1, Math.ceil(list.length / ACCOUNTANT_PAGE_SIZE));
        if (accLedgerCurrentPage > totalPages) accLedgerCurrentPage = totalPages;
        const startIdx = (accLedgerCurrentPage - 1) * ACCOUNTANT_PAGE_SIZE;
        const pageRows = list.slice(startIdx, startIdx + ACCOUNTANT_PAGE_SIZE);

        tbody.innerHTML = pageRows.map(inv => {
            const isPaid = inv.trang_thai_thu === "DaThu";
            const outsideCount = Array.isArray(inv.outside_medicines) ? inv.outside_medicines.length : 0;
            const outsideTitle = outsideCount > 0 ? escapeAccHtml(formatOutsideMedicinesListText(inv.outside_medicines)) : "";

            return `
                <tr class="hover:bg-slate-50">
                    <td class="p-3.5 font-bold text-teal-700">
                        HĐ #${inv.ma_hoa_don}<br/>
                        <span class="text-[10px] text-emerald-700 font-mono">${inv.ma_giao_dich_ngan_hang || "-"}</span>
                    </td>
                    <td class="p-3.5 font-bold text-slate-900">
                        ${inv.ten_benh_nhan || "-"} (VNeID: ${inv.vneid || "-"})<br/>
                        <span class="text-[11px] text-slate-500 font-normal">Hồ sơ #${inv.ma_ho_so_kham} • STK BN: <b>${inv.stk_ngan_hang || "-"}</b></span>
                        ${outsideCount > 0 ? `
                            <div class="mt-1">
                                <span title="Thuốc hết kho mua ngoài (0đ): ${outsideTitle}"
                                      class="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                                    + ${outsideCount} thuốc mua ngoài (0đ)
                                </span>
                            </div>
                        ` : ""}
                    </td>
                    <td class="p-3.5">
                        <span class="font-bold text-slate-800">${formatPaymentMethodLabel(inv.phuong_thuc_thanh_toan, inv.ma_giao_dich_ngan_hang)}</span><br/>
                        <span class="text-[10px] text-teal-700 font-semibold">STK Viện: ${inv.stk_benh_vien || "0041000888999 - VCB"}</span>
                    </td>
                    <td class="p-3.5 font-semibold">${Number(inv.tong_tien_goc || 0).toLocaleString("vi-VN")}đ</td>
                    <td class="p-3.5 font-bold text-teal-700">${Number(inv.tien_bhyt_chi_tra || 0).toLocaleString("vi-VN")}đ</td>
                    <td class="p-3.5 font-bold text-rose-600">${Number(inv.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}đ</td>
                    <td class="p-3.5 text-slate-500">${inv.thoi_gian_thu || (inv.thoi_gian_tiep_nhan ? `Tiếp nhận: ${inv.thoi_gian_tiep_nhan}` : "-")}</td>
                    <td class="p-3.5">
                        <div class="flex items-center gap-2">
                            <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold inline-block whitespace-nowrap ${isPaid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">
                                ${isPaid ? 'Đã thu' : 'Chưa thu'}
                            </span>
                            ${isPaid ? `
                                <button type="button" onclick="openInvoiceExportById('${inv.ma_hoa_don}')"
                                        class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-teal-600 text-teal-800 hover:text-white border border-teal-300 font-bold text-[11px] inline-flex items-center gap-1 transition whitespace-nowrap">
                                    <span class="material-symbols-outlined text-xs">print</span>
                                    <span>Xuất HĐ</span>
                                </button>
                            ` : `
                                <button type="button" onclick="confirmCollectInvoice('${inv.ma_hoa_don}')"
                                        class="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold text-[11px] inline-flex items-center gap-1 transition whitespace-nowrap">
                                    <span class="material-symbols-outlined text-xs">payments</span>
                                    <span>Thu ngay</span>
                                </button>
                            `}
                        </div>
                    </td>
                </tr>
            `;
        }).join("");

        renderAccountantPagination(
            "acc-ledger-tbody",
            "acc-ledger-pagination",
            list.length,
            accLedgerCurrentPage,
            ACCOUNTANT_PAGE_SIZE,
            "goToAccLedgerPage",
            { itemLabel: "hóa đơn" }
        );
    }

    const tfoot = document.getElementById("acc-ledger-tfoot");
    if (tfoot) {
        tfoot.innerHTML = `
            <tr class="bg-emerald-50/90 text-emerald-950 font-bold border-b border-emerald-200">
                <td colspan="3" class="p-3 text-right uppercase">Tổng tiền Bệnh viện ĐÃ THU (${stats.paidInv.length} hóa đơn):</td>
                <td class="p-3 font-extrabold">${formatVnd(stats.paidGoc)}</td>
                <td class="p-3 font-extrabold text-teal-700">${formatVnd(stats.paidBhyt)}</td>
                <td class="p-3 font-extrabold text-emerald-700 text-sm">${formatVnd(stats.paidPatient)}</td>
                <td colspan="2" class="p-3 text-[11px] text-emerald-800">${stats.period.label}</td>
            </tr>
            <tr class="bg-amber-50/90 text-amber-950 font-bold border-b border-amber-200">
                <td colspan="3" class="p-3 text-right uppercase">Tổng tiền Bệnh viện CHƯA THU (${stats.unpaidInv.length} HĐ + ${stats.unpaidCls.length} CLS):</td>
                <td class="p-3 font-extrabold">${formatVnd(stats.unpaidTotalGoc)}</td>
                <td class="p-3 font-extrabold text-teal-700">${formatVnd(stats.unpaidTotalBhyt)}</td>
                <td class="p-3 font-extrabold text-rose-600 text-sm">${formatVnd(stats.unpaidTotalPatient)}</td>
                <td colspan="2" class="p-3 text-[11px] text-amber-800">Đang chờ bệnh nhân thanh toán</td>
            </tr>
            <tr class="bg-teal-900 text-white font-extrabold">
                <td colspan="3" class="p-3.5 text-right uppercase">TỔNG CỘNG PHÁT SINH TRONG KỲ (${stats.grandTotalCount} khoản):</td>
                <td class="p-3.5 text-sm">${formatVnd(stats.grandTotalGoc)}</td>
                <td class="p-3.5 text-sm text-teal-200">${formatVnd(stats.grandTotalBhyt)}</td>
                <td class="p-3.5 text-base text-amber-300">${formatVnd(stats.grandTotalPatient)}</td>
                <td colspan="2" class="p-3.5 text-xs text-emerald-300">Tỷ lệ đã thu: ${stats.collectionRate}%</td>
            </tr>
        `;
    }
}

// =========================================================================
// 5. HỆ THỐNG BÁO CÁO QUYẾT TOÁN DOANH THU RA EXCEL (.XLS) & PDF
// =========================================================================
function ensureRevenueReportModalDOM() {
    if (document.getElementById("revenue-report-modal")) return;

    const modal = document.createElement("div");
    modal.id = "revenue-report-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm hidden items-center justify-center p-4 overflow-y-auto";
    modal.innerHTML = `
        <div class="bg-white rounded-3xl max-w-5xl w-full overflow-hidden shadow-2xl border-2 border-teal-600 my-auto animate-[fadeIn_0.18s_ease-out]">
            <div class="bg-gradient-to-r from-teal-800 via-teal-700 to-emerald-700 text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <span class="material-symbols-outlined text-3xl">analytics</span>
                    <div>
                        <h3 class="font-heading font-extrabold text-base sm:text-lg uppercase tracking-wide">
                            Báo Cáo Quyết Toán Doanh Thu Viện Phí & Quỹ BHYT
                        </h3>
                        <p class="text-[11px] text-teal-100">
                            Tổng hợp đầy đủ theo kỳ đang chọn: Đã thu, Chưa thu, Quỹ BHYT chi trả, Thực thu bệnh nhân & Sổ chi tiết (Xuất Excel / PDF)
                        </p>
                    </div>
                </div>
                <button type="button" onclick="closeRevenueReportModal()"
                        class="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
            </div>

            <div id="revenue-report-preview-body" class="p-6 space-y-5 text-xs text-slate-800 bg-white max-h-[72vh] overflow-y-auto"></div>

            <div class="px-6 py-4 bg-slate-100 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <button type="button" onclick="closeRevenueReportModal()"
                        class="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-200 text-slate-700 border border-slate-300 font-bold text-xs transition">
                    Đóng lại
                </button>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="downloadRevenueExcelFile()"
                            class="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs flex items-center gap-1.5 shadow-md transition">
                        <span class="material-symbols-outlined text-base">table_view</span>
                        <span>Xuất Excel (.xls)</span>
                    </button>
                    <button type="button" onclick="printRevenueReport()"
                            class="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs flex items-center gap-1.5 shadow-md transition">
                        <span class="material-symbols-outlined text-base">picture_as_pdf</span>
                        <span>Xuất PDF / In Báo Cáo</span>
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function closeRevenueReportModal() {
    const modal = document.getElementById("revenue-report-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

function exportInvoicesCsv() {
    if (!cachedAccountantData) return;
    ensureRevenueReportModalDOM();

    const stats = calculateHospitalRevenueSummary(true);
    const user = getCurrentUser();
    const reporterName = (user && user.ho_ten) ? user.ho_ten : "CN. Lê Thị Thu Ngân";
    const nowStr = new Date().toLocaleString("vi-VN");

    const previewBody = document.getElementById("revenue-report-preview-body");
    if (previewBody) {
        previewBody.innerHTML = buildRevenueReportHtmlContent(stats, reporterName, nowStr);
    }

    const modal = document.getElementById("revenue-report-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function buildRevenueReportHtmlContent(stats, reporterName, nowStr) {
    const paidRowsHtml = stats.paidInv.map((inv, idx) => `
        <tr>
            <td style="text-align:center; padding:6px; border:1px solid #cbd5e1;">${idx + 1}</td>
            <td style="font-weight:bold; color:#0f766e; padding:6px; border:1px solid #cbd5e1;">#${inv.ma_hoa_don}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">#${inv.ma_ho_so_kham || "-"}</td>
            <td style="font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${inv.ten_benh_nhan || "-"} (#${inv.ma_benh_nhan || "-"})</td>
            <td style="mso-number-format:'\\@'; font-family:monospace; padding:6px; border:1px solid #cbd5e1;">${inv.vneid || "-"}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${inv.loai_hoa_don === "Dot1_ThuTienCLS" ? "Đợt 1: Thu CLS" : "Đợt 2: Khám & Thuốc"}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${formatPaymentMethodLabel(inv.phuong_thuc_thanh_toan, inv.ma_giao_dich_ngan_hang)}</td>
            <td style="mso-number-format:'\\@'; font-family:monospace; padding:6px; border:1px solid #cbd5e1;">${inv.ma_giao_dich_ngan_hang || "-"}</td>
            <td style="text-align:right; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${Number(inv.tong_tien_goc || 0).toLocaleString("vi-VN")}</td>
            <td style="text-align:right; color:#0f766e; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${Number(inv.tien_bhyt_chi_tra || 0).toLocaleString("vi-VN")}</td>
            <td style="text-align:right; color:#047857; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${Number(inv.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${inv.thoi_gian_thu || "-"}</td>
        </tr>
    `).join("");

    const unpaidCombinedRows = [
        ...stats.unpaidInv.map(inv => ({
            ma_chung_tu: `HĐ #${inv.ma_hoa_don}`,
            ma_ho_so: `#${inv.ma_ho_so_kham || "-"}`,
            benh_nhan: `${inv.ten_benh_nhan || "-"} (#${inv.ma_benh_nhan || "-"})`,
            vneid: inv.vneid || "-",
            so_the_bhyt: inv.so_the_bhyt || "Không BHYT",
            noi_dung: `Đợt 2: Viện phí Khám & Đơn thuốc (${inv.ten_khoa || "Chuyên khoa"})`,
            goc: Number(inv.tong_tien_goc || 0),
            bhyt: Number(inv.tien_bhyt_chi_tra || 0),
            bn: Number(inv.tien_benh_nhan_tra || 0),
            trang_thai: "Chờ thu Hóa đơn (Đợt 2)"
        })),
        ...stats.unpaidCls.map(c => {
            const gia = Number(c.don_gia_cls || 0);
            const bhyt = c.so_the_bhyt ? Math.round(gia * 0.8) : 0;
            const bn = gia - bhyt;
            return {
                ma_chung_tu: `CLS #${c.ma_chi_dinh_cls}`,
                ma_ho_so: `#${c.ma_ho_so_kham || "-"}`,
                benh_nhan: `${c.ten_benh_nhan || "-"} (#${c.ma_benh_nhan || "-"})`,
                vneid: c.vneid || "-",
                so_the_bhyt: c.so_the_bhyt || "Không BHYT",
                noi_dung: `Đợt 1: ${c.ten_dich_vu_cls || "Dịch vụ Cận lâm sàng"}`,
                goc: gia,
                bhyt: bhyt,
                bn: bn,
                trang_thai: "Chờ thu phí CLS (Đợt 1)"
            };
        })
    ];

    const unpaidRowsHtml = unpaidCombinedRows.length > 0
        ? unpaidCombinedRows.map((u, idx) => `
            <tr>
                <td style="text-align:center; padding:6px; border:1px solid #cbd5e1;">${idx + 1}</td>
                <td style="font-weight:bold; color:#b45309; padding:6px; border:1px solid #cbd5e1;">${u.ma_chung_tu}</td>
                <td style="padding:6px; border:1px solid #cbd5e1;">${u.ma_ho_so}</td>
                <td style="font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${u.benh_nhan}</td>
                <td style="mso-number-format:'\\@'; font-family:monospace; padding:6px; border:1px solid #cbd5e1;">${u.vneid}</td>
                <td style="padding:6px; border:1px solid #cbd5e1;">${u.so_the_bhyt}</td>
                <td style="padding:6px; border:1px solid #cbd5e1;">${u.noi_dung}</td>
                <td style="text-align:right; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${u.goc.toLocaleString("vi-VN")}</td>
                <td style="text-align:right; color:#0f766e; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${u.bhyt.toLocaleString("vi-VN")}</td>
                <td style="text-align:right; color:#e11d48; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${u.bn.toLocaleString("vi-VN")}</td>
                <td style="color:#b45309; font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${u.trang_thai}</td>
            </tr>
        `).join("")
        : `<tr><td colspan="11" style="text-align:center; padding:12px; border:1px solid #cbd5e1; color:#64748b;">Tất cả các khoản viện phí trong kỳ đều đã được thu đủ 100%!</td></tr>`;

    return `
        <div style="font-family: Arial, sans-serif; color: #0f172a;">
            <table style="width:100%; border-collapse:collapse; margin-bottom:12px;">
                <tr>
                    <td colspan="6" style="font-weight:bold; font-size:13px; color:#0f766e;">
                        SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG<br/>
                        TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU<br/>
                        <span style="font-weight:normal; font-size:11px; color:#475569;">Phòng Tài Chính - Kế Toán (Quầy Viện Phí P104) • ĐT: (0236) 3822 292</span>
                    </td>
                    <td colspan="6" style="text-align:right; font-size:11px; color:#334155;">
                        <b>Mẫu số: BC-VP01/TTYT-HC</b><br/>
                        Kỳ báo cáo: <b>${stats.period.label}</b><br/>
                        Thời gian lập báo cáo: <b>${nowStr}</b><br/>
                        STK Bệnh viện: <b>0041000888999 - Vietcombank</b>
                    </td>
                </tr>
            </table>

            <div style="text-align:center; margin: 12px 0 18px;">
                <h2 style="margin:0; font-size:18px; font-weight:800; color:#0f172a; text-transform:uppercase;">
                    BÁO CÁO QUYẾT TOÁN DOANH THU VIỆN PHÍ & QUỸ BẢO HIỂM Y TẾ
                </h2>
                <p style="margin:4px 0 0; font-size:12px; color:#0f766e; font-weight:bold;">
                    Kỳ thống kê: ${stats.period.label} • Người lập: ${reporterName} • Tỷ lệ đã thu: ${stats.collectionRate}%
                </p>
            </div>

            <h3 style="font-size:13px; font-weight:bold; color:#0f766e; text-transform:uppercase; margin: 14px 0 6px;">
                I. BẢNG TỔNG HỢP DOANH THU BỆNH VIỆN (TỔNG ĐÃ THU & TỔNG CHƯA THU)
            </h3>
            <table style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:16px;">
                <thead>
                    <tr style="background:#0d9488; color:#ffffff; font-weight:bold;">
                        <th style="padding:8px; border:1px solid #0f766e; text-align:center; width:45px;">STT</th>
                        <th style="padding:8px; border:1px solid #0f766e; text-align:left;">Chỉ Tiêu Tổng Hợp Doanh Thu Viện Phí</th>
                        <th style="padding:8px; border:1px solid #0f766e; text-align:center; width:110px;">Số Lượng Khoản</th>
                        <th style="padding:8px; border:1px solid #0f766e; text-align:right; width:150px;">Tổng Chi Phí Gốc (VNĐ)</th>
                        <th style="padding:8px; border:1px solid #0f766e; text-align:right; width:150px;">Quỹ BHYT Chi Trả (VNĐ)</th>
                        <th style="padding:8px; border:1px solid #0f766e; text-align:right; width:165px;">Bệnh Nhân Chi Trả (VNĐ)</th>
                    </tr>
                </thead>
                <tbody>
                    <tr style="background:#ecfdf5; font-weight:bold;">
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:center;">1</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; color:#065f46;">
                            TỔNG TIỀN BỆNH VIỆN ĐÃ THU (Hóa đơn Đã thu về STK Viện / Quầy P104)
                        </td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:center;">${stats.paidInv.length} hóa đơn</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:right;">${stats.paidGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:right; color:#0f766e;">${stats.paidBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:right; color:#047857; font-size:13px;">${stats.paidPatient.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr style="background:#fffbeb; font-weight:bold;">
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:center;">2</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; color:#92400e;">
                            TỔNG TIỀN BỆNH VIỆN CHƯA THU (Đang chờ bệnh nhân thanh toán)
                        </td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:center;">${stats.unpaidTotalCount} khoản</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:right;">${stats.unpaidTotalGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:right; color:#0f766e;">${stats.unpaidTotalBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #cbd5e1; text-align:right; color:#e11d48; font-size:13px;">${stats.unpaidTotalPatient.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">2.1</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; padding-left:24px; color:#475569;">
                            • Trong đó: Hóa đơn Khám lâm sàng & Đơn thuốc chưa thu (Đợt 2)
                        </td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.unpaidInv.length} hóa đơn</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.unpaidInvGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.unpaidInvBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; color:#e11d48; font-weight:bold;">${stats.unpaidInvPatient.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">2.2</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; padding-left:24px; color:#475569;">
                            • Trong đó: Chỉ định Cận lâm sàng chưa nộp phí (Đợt 1)
                        </td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.unpaidCls.length} chỉ định</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.unpaidClsGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.unpaidClsBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; color:#e11d48; font-weight:bold;">${stats.unpaidClsPatient.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr style="background:#134e4a; color:#ffffff; font-weight:800;">
                        <td style="padding:9px 8px; border:1px solid #134e4a; text-align:center;">3</td>
                        <td style="padding:9px 8px; border:1px solid #134e4a; text-transform:uppercase;">
                            TỔNG CỘNG DOANH THU PHÁT SINH TRONG KỲ (1 + 2)
                        </td>
                        <td style="padding:9px 8px; border:1px solid #134e4a; text-align:center;">${stats.grandTotalCount} khoản</td>
                        <td style="padding:9px 8px; border:1px solid #134e4a; text-align:right;">${stats.grandTotalGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:9px 8px; border:1px solid #134e4a; text-align:right; color:#99f6e4;">${stats.grandTotalBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:9px 8px; border:1px solid #134e4a; text-align:right; color:#fde047; font-size:14px;">${stats.grandTotalPatient.toLocaleString("vi-VN")}</td>
                    </tr>
                </tbody>
            </table>

            <h3 style="font-size:13px; font-weight:bold; color:#0f766e; text-transform:uppercase; margin: 14px 0 6px;">
                II. PHÂN TÍCH SỐ TIỀN ĐÃ THU THEO PHƯƠNG THỨC THANH TOÁN & ĐỢT THU NGÂN
            </h3>
            <table style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:16px;">
                <thead>
                    <tr style="background:#f1f5f9; color:#1e293b; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #cbd5e1; text-align:left;">Phân Loại Doanh Thu Đã Thu</th>
                        <th style="padding:7px; border:1px solid #cbd5e1; text-align:center; width:110px;">Số Hóa Đơn</th>
                        <th style="padding:7px; border:1px solid #cbd5e1; text-align:right; width:150px;">Tổng Chi Phí Gốc (VNĐ)</th>
                        <th style="padding:7px; border:1px solid #cbd5e1; text-align:right; width:150px;">Quỹ BHYT Chi Trả (VNĐ)</th>
                        <th style="padding:7px; border:1px solid #cbd5e1; text-align:right; width:165px;">Thực Thu Bệnh Nhân (VNĐ)</th>
                    </tr>
                </thead>
                <tbody>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1;">1. Thu qua Cổng thanh toán trực tuyến VNPay</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.methodVnpay.count} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodVnpay.goc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodVnpay.bhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#0284c7;">${stats.methodVnpay.bn.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1;">2. Thu qua Chuyển khoản Ngân hàng (VietQR)</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.methodVietQr.count} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodVietQr.goc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodVietQr.bhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${stats.methodVietQr.bn.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1;">3. Thu Tiền mặt trực tiếp tại Quầy P104</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.methodCash.count} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodCash.goc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodCash.bhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${stats.methodCash.bn.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1;">4. Thu qua Ví điện tử định danh VNeID</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.methodVneid.count} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodVneid.goc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.methodVneid.bhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${stats.methodVneid.bn.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr style="background:#f8fafc;">
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold; color:#334155;">Phân theo Đợt 1: Thu phí Cận lâm sàng</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.dot1ClsPaid.count} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.dot1ClsPaid.goc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.dot1ClsPaid.bhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold;">${stats.dot1ClsPaid.bn.toLocaleString("vi-VN")}</td>
                    </tr>
                    <tr style="background:#f8fafc;">
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold; color:#334155;">Phân theo Đợt 2: Thu tiền Khám lâm sàng & Đơn thuốc</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${stats.dot2ExamPaid.count} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.dot2ExamPaid.goc.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right;">${stats.dot2ExamPaid.bhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold;">${stats.dot2ExamPaid.bn.toLocaleString("vi-VN")}</td>
                    </tr>
                </tbody>
            </table>

            <h3 style="font-size:13px; font-weight:bold; color:#047857; text-transform:uppercase; margin: 14px 0 6px;">
                III. DANH SÁCH CHI TIẾT HÓA ĐƠN BỆNH VIỆN ĐÃ THU (${stats.paidInv.length} HÓA ĐƠN)
            </h3>
            <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:16px;">
                <thead>
                    <tr style="background:#059669; color:#ffffff; font-weight:bold;">
                        <th style="padding:6px; border:1px solid #047857;">STT</th>
                        <th style="padding:6px; border:1px solid #047857;">Mã HĐ</th>
                        <th style="padding:6px; border:1px solid #047857;">Hồ Sơ</th>
                        <th style="padding:6px; border:1px solid #047857;">Họ Tên Bệnh Nhân</th>
                        <th style="padding:6px; border:1px solid #047857;">Số VNeID</th>
                        <th style="padding:6px; border:1px solid #047857;">Loại Hóa Đơn</th>
                        <th style="padding:6px; border:1px solid #047857;">Phương Thức</th>
                        <th style="padding:6px; border:1px solid #047857;">Mã Giao Dịch NH</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:right;">Tổng Gốc (đ)</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:right;">BHYT Trả (đ)</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:right;">Thực Thu BN (đ)</th>
                        <th style="padding:6px; border:1px solid #047857;">Thời Gian Thu</th>
                    </tr>
                </thead>
                <tbody>
                    ${paidRowsHtml}
                    <tr style="background:#d1fae5; font-weight:bold; font-size:12px;">
                        <td colspan="8" style="padding:8px; border:1px solid #059669; text-align:right; text-transform:uppercase; color:#065f46;">
                            TỔNG CỘNG ĐÃ THU (${stats.paidInv.length} HÓA ĐƠN):
                        </td>
                        <td style="padding:8px; border:1px solid #059669; text-align:right;">${stats.paidGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #059669; text-align:right; color:#0f766e;">${stats.paidBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #059669; text-align:right; color:#047857;">${stats.paidPatient.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #059669;">Đã thu đủ</td>
                    </tr>
                </tbody>
            </table>

            <h3 style="font-size:13px; font-weight:bold; color:#b45309; text-transform:uppercase; margin: 14px 0 6px;">
                IV. DANH SÁCH CHI TIẾT CÁC KHOẢN BỆNH VIỆN CHƯA THU (${stats.unpaidTotalCount} KHOẢN CHỜ THU)
            </h3>
            <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:16px;">
                <thead>
                    <tr style="background:#d97706; color:#ffffff; font-weight:bold;">
                        <th style="padding:6px; border:1px solid #b45309;">STT</th>
                        <th style="padding:6px; border:1px solid #b45309;">Mã Chứng Từ</th>
                        <th style="padding:6px; border:1px solid #b45309;">Hồ Sơ</th>
                        <th style="padding:6px; border:1px solid #b45309;">Họ Tên Bệnh Nhân</th>
                        <th style="padding:6px; border:1px solid #b45309;">Số VNeID</th>
                        <th style="padding:6px; border:1px solid #b45309;">Thẻ BHYT</th>
                        <th style="padding:6px; border:1px solid #b45309;">Nội Dung Khoản Chưa Thu</th>
                        <th style="padding:6px; border:1px solid #b45309; text-align:right;">Tổng Gốc (đ)</th>
                        <th style="padding:6px; border:1px solid #b45309; text-align:right;">BHYT Hỗ Trợ (đ)</th>
                        <th style="padding:6px; border:1px solid #b45309; text-align:right;">BN Phải Nộp (đ)</th>
                        <th style="padding:6px; border:1px solid #b45309;">Trạng Thái</th>
                    </tr>
                </thead>
                <tbody>
                    ${unpaidRowsHtml}
                    <tr style="background:#fef3c7; font-weight:bold; font-size:12px;">
                        <td colspan="7" style="padding:8px; border:1px solid #d97706; text-align:right; text-transform:uppercase; color:#92400e;">
                            TỔNG CỘNG CHƯA THU (${stats.unpaidTotalCount} KHOẢN):
                        </td>
                        <td style="padding:8px; border:1px solid #d97706; text-align:right;">${stats.unpaidTotalGoc.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #d97706; text-align:right; color:#0f766e;">${stats.unpaidTotalBhyt.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #d97706; text-align:right; color:#e11d48;">${stats.unpaidTotalPatient.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #d97706; color:#92400e;">Chờ thu ngân</td>
                    </tr>
                </tbody>
            </table>

            <table style="width:100%; border-collapse:collapse; margin-top:20px; font-size:12px;">
                <tr>
                    <td colspan="6" style="text-align:center; padding:10px;">
                        <b>NGƯỜI LẬP BÁO CÁO (KẾ TOÁN THU NGÂN)</b><br/>
                        <span style="font-size:11px; color:#64748b; font-style:italic;">(Ký và ghi rõ họ tên)</span><br/><br/><br/>
                        <b style="color:#0f766e;">${reporterName}</b>
                    </td>
                    <td colspan="6" style="text-align:center; padding:10px;">
                        <b>GIÁM ĐỐC / TRƯỞNG PHÒNG TÀI CHÍNH - KẾ TOÁN</b><br/>
                        <span style="font-size:11px; color:#64748b; font-style:italic;">(Ký tên và đóng dấu xác nhận)</span><br/><br/><br/>
                        <b>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

function downloadRevenueExcelFile() {
    if (!cachedAccountantData) return;
    const stats = calculateHospitalRevenueSummary(true);
    const user = getCurrentUser();
    const reporterName = (user && user.ho_ten) ? user.ho_ten : "CN. Lê Thị Thu Ngân";
    const nowStr = new Date().toLocaleString("vi-VN");
    const dateStamp = new Date().toISOString().substring(0, 10);

    const reportHtml = buildRevenueReportHtmlContent(stats, reporterName, nowStr);

    const excelDoc = `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:x="urn:schemas-microsoft-com:office:excel"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
            <meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>
            <style>
                body { font-family: Arial, sans-serif; color: #0f172a; }
                table { border-collapse: collapse; }
                br { mso-data-placement: same-cell; }
            </style>
            <!--[if gte mso 9]>
            <xml>
                <x:ExcelWorkbook>
                    <x:ExcelWorksheets>
                        <x:ExcelWorksheet>
                            <x:Name>Bao_Cao_Doanh_Thu_TTYT</x:Name>
                            <x:WorksheetOptions>
                                <x:DisplayGridlines/>
                                <x:Print>
                                    <x:ValidPrinterInfo/>
                                    <x:HorizontalResolution>600</x:HorizontalResolution>
                                    <x:VerticalResolution>600</x:VerticalResolution>
                                </x:Print>
                            </x:WorksheetOptions>
                        </x:ExcelWorksheet>
                    </x:ExcelWorksheets>
                </x:ExcelWorkbook>
            </xml>
            <![endif]-->
        </head>
        <body>
            ${reportHtml}
        </body>
        </html>
    `;

    const blob = new Blob(["\uFEFF" + excelDoc], {
        type: "application/vnd.ms-excel;charset=utf-8;"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Bao_Cao_Quyet_Toan_Doanh_Thu_TTYT_Hai_Chau_${dateStamp}.xls`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printRevenueReport() {
    const area = document.getElementById("revenue-report-preview-body");
    if (!area) return;

    const printWin = window.open("", "_blank", "width=1100,height=780");
    if (!printWin) {
        window.print();
        return;
    }

    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="utf-8"/>
            <title>Bao_Cao_Quyet_Toan_Doanh_Thu_TTYT_Hai_Chau</title>
            <style>
                @page { size: A4 landscape; margin: 12mm; }
                body { font-family: Arial, sans-serif; background: #fff; color: #0f172a; margin: 0; padding: 12px; }
                thead { display: table-header-group; }
                tr { break-inside: avoid; page-break-inside: avoid; }
                .pdf-toolbar {
                    display: flex; align-items: center; justify-content: space-between; gap: 12px;
                    padding: 10px 14px; margin-bottom: 14px; border-radius: 10px;
                    background: #f0fdfa; border: 1px solid #99f6e4; font-size: 12px;
                }
                .pdf-toolbar button {
                    padding: 8px 16px; border-radius: 8px; border: 0; cursor: pointer;
                    background: #0d9488; color: #fff; font-weight: 700; font-size: 12px;
                }
                @media print {
                    body { padding: 0; }
                    .no-print { display: none !important; }
                }
            </style>
        </head>
        <body>
            <div class="pdf-toolbar no-print">
                <div>
                    <b>Xuất PDF Báo Cáo Quyết Toán Doanh Thu Viện Phí</b> —
                    Trong hộp thoại in, chọn máy in đích <b>"Lưu dưới dạng PDF / Save as PDF"</b>.
                </div>
                <button type="button" onclick="window.print()">Lưu PDF / In ngay</button>
            </div>
            ${area.innerHTML}
            <script>
                window.onload = function() {
                    setTimeout(function() {
                        window.print();
                    }, 300);
                };
            </script>
        </body>
        </html>
    `);
    printWin.document.close();
}

// =========================================================================
// 6. MODAL THANH TOÁN VIỆN PHÍ (VNPAY / VNEID / TIỀN MẶT) & XUẤT HÓA ĐƠN
// =========================================================================
function ensureHospitalPaymentModalExists() {
    if (document.getElementById("hospital-payment-modal")) return;

    const modal = document.createElement("div");
    modal.id = "hospital-payment-modal";
    modal.className = "hidden fixed inset-0 z-[60] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4";
    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div class="flex items-center justify-between border-b border-slate-200 pb-3">
                <div class="flex items-center gap-2">
                    <span class="material-symbols-outlined text-teal-600 text-2xl">account_balance</span>
                    <div>
                        <h3 id="pay-modal-title" class="font-heading font-extrabold text-base text-slate-900">
                            Cổng Thanh Toán & Xuất Hóa Đơn Viện Phí
                        </h3>
                        <p class="text-[11px] text-emerald-700 font-semibold">Xác nhận thu tiền và tự động xuất Hóa đơn điện tử</p>
                    </div>
                </div>
                <button type="button" onclick="closeHospitalPaymentModal()" class="text-slate-400 hover:text-slate-700">
                    <span class="material-symbols-outlined">close</span>
                </button>
            </div>

            <div class="p-3.5 rounded-xl bg-teal-50/80 border border-teal-200 space-y-2">
                <div>
                    <label class="text-[11px] font-bold text-slate-700 block mb-1">STK Ngân hàng của Bệnh nhân:</label>
                    <input id="pay-modal-patient-stk" type="text" placeholder="VD: 987691004 - MB Bank"
                           class="w-full h-8 px-2.5 rounded-lg border-slate-300 bg-white font-bold text-slate-800 text-xs"/>
                </div>
                <div>
                    <label class="text-[11px] font-bold text-slate-700 block mb-1">STK Bệnh viện nhận tiền:</label>
                    <input id="pay-modal-hospital-stk" type="text" value="0041000888999 - Vietcombank (TTYT Phường Hải Châu)"
                           class="w-full h-8 px-2.5 rounded-lg border-slate-300 bg-white font-bold text-teal-700 text-xs"/>
                </div>
                <div class="flex items-center justify-between pt-1.5 border-t border-teal-200/80">
                    <span class="text-slate-600 font-bold">Số tiền bệnh nhân trả:</span>
                    <span id="pay-modal-amount" class="font-heading font-extrabold text-lg text-rose-600">0đ</span>
                </div>
            </div>

            <div id="pay-modal-outside-meds-note" class="hidden"></div>

            <div>
                <label class="font-bold text-slate-700 block mb-1.5">Phương thức thanh toán *</label>
                <div class="grid grid-cols-3 gap-2">
                    <label class="p-2.5 rounded-xl border border-slate-300 has-[:checked]:border-2 has-[:checked]:border-sky-600 has-[:checked]:bg-sky-50/60 cursor-pointer text-center">
                        <input type="radio" name="hospital_pay_method" value="VNPay" checked onchange="toggleVietQrDisplay()" class="hidden"/>
                        <span class="material-symbols-outlined text-sky-600 text-xl block">credit_card</span>
                        <span class="font-bold text-[11px] block mt-0.5 text-sky-900">Thanh toán VNPay</span>
                    </label>
                    <label class="p-2.5 rounded-xl border border-slate-300 has-[:checked]:border-2 has-[:checked]:border-red-600 has-[:checked]:bg-red-50/40 cursor-pointer text-center">
                        <input type="radio" name="hospital_pay_method" value="ViDienTu_VNeID" onchange="toggleVietQrDisplay()" class="hidden"/>
                        <span class="material-symbols-outlined text-red-600 text-xl block">verified_user</span>
                        <span class="font-bold text-[11px] block mt-0.5">Thanh toán VNeID</span>
                    </label>
                    <label class="p-2.5 rounded-xl border border-slate-300 has-[:checked]:border-2 has-[:checked]:border-amber-600 has-[:checked]:bg-amber-50/50 cursor-pointer text-center">
                        <input type="radio" name="hospital_pay_method" value="TienMat" onchange="toggleVietQrDisplay()" class="hidden"/>
                        <span class="material-symbols-outlined text-amber-600 text-xl block">payments</span>
                        <span class="font-bold text-[11px] block mt-0.5">Tiền mặt tại Quầy</span>
                    </label>
                </div>
            </div>

            <!-- Hộp thông tin Cổng thanh toán VNPay -->
            <div id="vnpay-info-box" class="p-3.5 rounded-xl bg-sky-50/80 border border-sky-200 space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                        <span class="px-2 py-0.5 rounded bg-sky-600 text-white font-extrabold text-[10px] tracking-wide">VNPAY GATEWAY</span>
                        <span class="font-bold text-sky-950 text-xs">Chuyển khoản / Thẻ ATM / VNPAY-QR</span>
                    </div>
                    <span class="text-[10px] font-bold text-emerald-700">Tự động đối soát</span>
                </div>
                <div class="text-[11px] text-slate-600 leading-relaxed">
                    Hệ thống sẽ chuyển sang <b>Cổng thanh toán VNPay</b> để hoàn tất giao dịch. Sau khi thanh toán thành công, hóa đơn điện tử sẽ tự động được chốt <b>Đã thu</b>, gửi về Gmail bệnh nhân và mở khóa bước tiếp theo.
                </div>
                <div class="flex items-center justify-between p-2 rounded-lg bg-white border border-sky-200 text-[11px]">
                    <span class="text-slate-500 font-semibold">Nội dung thanh toán:</span>
                    <span id="pay-modal-vnpay-content" class="font-mono font-bold text-sky-800">TTYT HC THANH TOAN</span>
                </div>
            </div>

            <!-- Hộp QR / Mã giao dịch cho VNeID & Tiền mặt -->
            <div id="manual-pay-detail-box" class="hidden p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-4">
                <img id="vietqr-img-preview" src="" alt="QR TTYT Hải Châu" class="w-28 h-28 rounded-xl border border-slate-300 bg-white p-1 shrink-0 object-contain"/>
                <div class="space-y-1.5 flex-1">
                    <span id="vietqr-badge-label" class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">Quét mã chuyển về STK Bệnh viện</span>
                    <div id="pay-modal-transfer-content" class="p-2 rounded bg-white border border-slate-300 font-mono font-bold text-teal-700 text-xs">
                        TTYT HC THANH TOAN
                    </div>
                    <div>
                        <label id="pay-modal-tx-label" class="font-bold text-slate-700 block mb-0.5">Mã giao dịch:</label>
                        <input id="pay-modal-tx-code" type="text" class="w-full h-8 px-2.5 rounded-lg border-slate-300 font-mono font-bold text-emerald-800 text-xs"/>
                    </div>
                </div>
            </div>

            <div id="pay-modal-error-box" class="hidden p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-800 text-xs font-semibold leading-relaxed"></div>

            <div class="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button type="button" onclick="closeHospitalPaymentModal()" class="px-4 py-2.5 rounded-xl bg-slate-100 text-slate-700 font-bold">
                    Hủy
                </button>
                <button type="button" id="btn-submit-hospital-payment" onclick="submitConfirmHospitalPayment()"
                        class="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-extrabold flex items-center gap-1.5 shadow-lg transition">
                    <span class="material-symbols-outlined text-base">open_in_new</span>
                    <span>Thanh Toán Qua Cổng VNPay</span>
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function toggleVietQrDisplay() {
    setPayModalError("");
    const method = document.querySelector('input[name="hospital_pay_method"]:checked')?.value || "VNPay";
    const vnpayBox = document.getElementById("vnpay-info-box");
    const manualBox = document.getElementById("manual-pay-detail-box");
    const submitBtn = document.getElementById("btn-submit-hospital-payment");

    const txInput = document.getElementById("pay-modal-tx-code");
    const qrImg = document.getElementById("vietqr-img-preview");
    const qrBadge = document.getElementById("vietqr-badge-label");
    const transferBox = document.getElementById("pay-modal-transfer-content");
    const txLabel = document.getElementById("pay-modal-tx-label");
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").substring(2, 12);

    const isVnpay = method === "VNPay";
    const isCash = method === "TienMat";

    if (vnpayBox) vnpayBox.classList.toggle("hidden", !isVnpay);
    if (manualBox) manualBox.classList.toggle("hidden", isVnpay);

    if (submitBtn) {
        submitBtn.disabled = false;
        if (isVnpay) {
            submitBtn.className = "px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-extrabold flex items-center gap-1.5 shadow-lg transition";
            submitBtn.innerHTML = `
                <span class="material-symbols-outlined text-base">open_in_new</span>
                <span>Thanh Toán Qua Cổng VNPay</span>
            `;
        } else {
            submitBtn.className = "px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold flex items-center gap-1.5 shadow-lg transition";
            submitBtn.innerHTML = `
                <span class="material-symbols-outlined text-base">receipt_long</span>
                <span>Xác Nhận Thu Tiền & Xuất Hóa Đơn</span>
            `;
        }
    }

    if (isVnpay) return;

    if (qrImg) qrImg.classList.toggle("hidden", isCash);
    if (qrBadge) qrBadge.classList.toggle("hidden", isCash);
    if (transferBox) transferBox.classList.toggle("hidden", isCash);

    if (isCash) {
        if (txLabel) txLabel.textContent = "Mã phiếu thu tiền mặt tại Quầy P104:";
        if (txInput) txInput.value = `TM-P104-${stamp}`;
    } else if (method === "ViDienTu_VNeID") {
        if (txLabel) txLabel.textContent = "Mã giao dịch VNeID:";
        if (txInput) txInput.value = `VNEID-PAY-${stamp}`;
    } else {
        if (txLabel) txLabel.textContent = "Mã giao dịch ngân hàng:";
        if (txInput) txInput.value = `VCB-FT${stamp}`;
    }
}

function setPayModalError(msg = "") {
    const errBox = document.getElementById("pay-modal-error-box");
    if (!errBox) return;
    if (!msg) {
        errBox.classList.add("hidden");
        errBox.innerHTML = "";
    } else {
        errBox.classList.remove("hidden");
        errBox.innerHTML = `<div class="flex items-start gap-2"><span class="material-symbols-outlined text-base text-rose-600 shrink-0 mt-0.5">error</span><span>${escapeAccHtml(msg)}</span></div>`;
    }
}

function closeHospitalPaymentModal() {
    const modal = document.getElementById("hospital-payment-modal");
    if (modal) modal.classList.add("hidden");
    setPayModalError("");
    pendingPaymentData = null;
}

function confirmCollectCls(maChiDinh, maHoSo, tenBenhNhan, soTienBnTra) {
    ensureHospitalPaymentModalExists();
    const clsItem = (cachedAccountantData?.cls_orders || []).find(
        c => String(c.ma_chi_dinh_cls) === String(maChiDinh)
    );

    pendingPaymentData = {
        type: "CLS",
        ma_chi_dinh_cls: String(maChiDinh),
        ma_ho_so_kham: String(maHoSo),
        ten_benh_nhan: tenBenhNhan,
        amount: Number(soTienBnTra || 0)
    };

    const outsideNoteBox = document.getElementById("pay-modal-outside-meds-note");
    if (outsideNoteBox) {
        outsideNoteBox.className = "hidden";
        outsideNoteBox.innerHTML = "";
    }

    const transferNote = `TTYT HC CLS ${maHoSo}`;
    document.getElementById("pay-modal-title").textContent = `Thu Phí CLS - BN: ${tenBenhNhan}`;
    document.getElementById("pay-modal-patient-stk").value = clsItem?.stk_ngan_hang || "";
    document.getElementById("pay-modal-hospital-stk").value = "0041000888999 - Vietcombank (TTYT Phường Hải Châu)";
    document.getElementById("pay-modal-amount").textContent = Number(soTienBnTra || 0).toLocaleString("vi-VN") + "đ";
    document.getElementById("pay-modal-transfer-content").textContent = transferNote;
    const vnpContentEl = document.getElementById("pay-modal-vnpay-content");
    if (vnpContentEl) vnpContentEl.textContent = transferNote;
    document.getElementById("vietqr-img-preview").src =
        `https://img.vietqr.io/image/VCB-0041000888999-compact2.png?amount=${soTienBnTra}&addInfo=${encodeURIComponent(transferNote)}&accountName=${encodeURIComponent("TTYT PHUONG HAI CHAU")}`;

    const defaultVal = Number(soTienBnTra || 0) >= 5000 ? "VNPay" : "TienMat";
    const radioEl = document.querySelector(`input[name="hospital_pay_method"][value="${defaultVal}"]`);
    if (radioEl) radioEl.checked = true;

    toggleVietQrDisplay();
    document.getElementById("hospital-payment-modal").classList.remove("hidden");
}

function confirmCollectInvoice(maHoaDon) {
    ensureHospitalPaymentModalExists();
    const inv = (cachedAccountantData?.invoices || []).find(
        i => String(i.ma_hoa_don) === String(maHoaDon)
    );
    const amount = inv ? Number(inv.tien_benh_nhan_tra || 0) : 0;
    const tenBn = inv ? inv.ten_benh_nhan : "Bệnh nhân";

    pendingPaymentData = {
        type: "INVOICE",
        ma_hoa_don: String(maHoaDon),
        ma_ho_so_kham: inv ? String(inv.ma_ho_so_kham || "") : "",
        ten_benh_nhan: tenBn,
        amount: amount
    };

    const outsideNoteBox = document.getElementById("pay-modal-outside-meds-note");
    if (outsideNoteBox) {
        const outsideMeds = inv?.outside_medicines || [];
        if (outsideMeds.length > 0) {
            outsideNoteBox.className = "";
            outsideNoteBox.innerHTML = buildOutsideMedicinesNoticeHtml(outsideMeds, true);
        } else {
            outsideNoteBox.className = "hidden";
            outsideNoteBox.innerHTML = "";
        }
    }

    const transferNote = `TTYT HC ${maHoaDon}`;
    document.getElementById("pay-modal-title").textContent = `Thu Viện Phí Hóa Đơn #${maHoaDon} - ${tenBn}`;
    document.getElementById("pay-modal-patient-stk").value = inv?.stk_ngan_hang || "";
    document.getElementById("pay-modal-hospital-stk").value = inv?.stk_benh_vien || "0041000888999 - Vietcombank (TTYT Phường Hải Châu)";
    document.getElementById("pay-modal-amount").textContent = amount.toLocaleString("vi-VN") + "đ";
    document.getElementById("pay-modal-transfer-content").textContent = transferNote;
    const vnpContentEl = document.getElementById("pay-modal-vnpay-content");
    if (vnpContentEl) vnpContentEl.textContent = transferNote;
    document.getElementById("vietqr-img-preview").src =
        `https://img.vietqr.io/image/VCB-0041000888999-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(transferNote)}&accountName=${encodeURIComponent("TTYT PHUONG HAI CHAU")}`;

    const defaultVal = amount >= 5000 ? "VNPay" : "TienMat";
    const radioEl = document.querySelector(`input[name="hospital_pay_method"][value="${defaultVal}"]`);
    if (radioEl) radioEl.checked = true;

    toggleVietQrDisplay();
    document.getElementById("hospital-payment-modal").classList.remove("hidden");
}

async function submitConfirmHospitalPayment() {
    if (!pendingPaymentData) return;
    const user = getCurrentUser();
    const method = document.querySelector('input[name="hospital_pay_method"]:checked')?.value || "VNPay";
    const txCode = document.getElementById("pay-modal-tx-code")?.value.trim() || "";
    const stkBenhVien = document.getElementById("pay-modal-hospital-stk")?.value.trim() || "";
    const stkNganHangBn = document.getElementById("pay-modal-patient-stk")?.value.trim() || "";
    const orderInfo = document.getElementById("pay-modal-vnpay-content")?.textContent.trim()
        || document.getElementById("pay-modal-transfer-content")?.textContent.trim()
        || "TTYT HC THANH TOAN";

    const paymentSnapshot = { ...pendingPaymentData };
    const maKeToan = user ? (user.ma_nhan_vien || user.ma_nguoi_dung) : "NV26112004";

    // LUỒNG 1: THANH TOÁN TRỰC TUYẾN QUA CỔNG VNPAY
    if (method === "VNPay") {
        if (Number(paymentSnapshot.amount || 0) <= 0) {
            showAccountantNoticeModal(
                "Hóa Đơn 0đ",
                "Khoản viện phí này bệnh nhân phải trả là 0đ nên không cần thanh toán qua VNPay. Vui lòng chọn <b>Tiền mặt tại Quầy</b> để xác nhận xuất hóa đơn!",
                true
            );
            return;
        }
        if (Number(paymentSnapshot.amount || 0) < 5000) {
            showAccountantNoticeModal(
                "Số Tiền Nhỏ Hơn Hạn Mức VNPay",
                "Cổng thanh toán VNPay yêu cầu giá trị giao dịch tối thiểu <b>5.000đ</b>. Vui lòng chọn <b>Tiền mặt tại Quầy</b> cho khoản thu này!",
                true
            );
            return;
        }

        const submitBtn = document.getElementById("btn-submit-hospital-payment");
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = `<span class="material-symbols-outlined animate-spin text-base">progress_activity</span><span>Đang kết nối cổng VNPay...</span>`;
        }

        try {
            const res = await fetch(`${ACCOUNTANT_API_BASE}/vnpay-create-payment`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body: JSON.stringify({
                    payment_type: paymentSnapshot.type === "CLS" ? "cls" : "invoice",
                    ma_chi_dinh_cls: paymentSnapshot.ma_chi_dinh_cls || null,
                    ma_hoa_don: paymentSnapshot.ma_hoa_don || null,
                    ma_ho_so_kham: paymentSnapshot.ma_ho_so_kham || null,
                    amount: paymentSnapshot.amount,
                    ma_ke_toan: maKeToan,
                    stk_benh_vien: stkBenhVien,
                    stk_ngan_hang: stkNganHangBn,
                    order_info: orderInfo,
                    return_page_url: window.location.href.split("?")[0]
                })
            });
            const data = await res.json();
            if (!res.ok || data.status !== "success" || !data.payment_url) {
                const errMsg = data.message || "Không thể tạo đường dẫn thanh toán VNPay!";
                toggleVietQrDisplay();
                setPayModalError(errMsg);
                showAccountantNoticeModal(
                    "Không Tạo Được Link VNPay",
                    escapeAccHtml(errMsg),
                    true
                );
                return;
            }

            window.location.href = data.payment_url;
        } catch (e) {
            showAccountantNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel (Cổng 8000)!", true);
            toggleVietQrDisplay();
        }
        return;
    }

    // LUỒNG 2: XÁC NHẬN TRỰC TIẾP (VÍ VNEID / TIỀN MẶT TẠI QUẦY P104)
    try {
        const endpoint = paymentSnapshot.type === "CLS"
            ? `${ACCOUNTANT_API_BASE}/collect-cls`
            : `${ACCOUNTANT_API_BASE}/collect-invoice`;

        const payload = {
            ...paymentSnapshot,
            ma_ke_toan: maKeToan,
            phuong_thuc_thanh_toan: method,
            stk_benh_vien: stkBenhVien,
            stk_ngan_hang: stkNganHangBn,
            ma_giao_dich_ngan_hang: txCode
        };

        const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showAccountantNoticeModal("Lỗi Xác Nhận Thanh Toán", data.message || "Không thể xác nhận thanh toán!", true);
            return;
        }

        const emailStatus = {
            sent: Boolean(data.email_sent),
            email: data.email || null,
            note: data.email_note || ""
        };

        closeHospitalPaymentModal();
        await loadAccountantDashboard();

        const targetInvoiceId = data.ma_hoa_don || paymentSnapshot.ma_hoa_don;
        const allInvoices = cachedAccountantData?.invoices || [];

        let exportedInv = null;
        if (targetInvoiceId) {
            exportedInv = allInvoices.find(i => String(i.ma_hoa_don) === String(targetInvoiceId));
        }
        if (!exportedInv && paymentSnapshot.ma_ho_so_kham) {
            exportedInv = allInvoices.find(i => String(i.ma_ho_so_kham) === String(paymentSnapshot.ma_ho_so_kham));
        }

        if (exportedInv) {
            showAndExportHospitalInvoiceModal(exportedInv, emailStatus);
        } else if (paymentSnapshot.type === "CLS") {
            openInvoiceExportByClsOrder(paymentSnapshot.ma_chi_dinh_cls, paymentSnapshot.ma_ho_so_kham);
        }
    } catch (e) {
        showAccountantNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel (Cổng 8000)!", true);
    }
}