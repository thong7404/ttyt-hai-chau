const PHARMACIST_API_BASE = "http://127.0.0.1:8000/api/pharmacist";

const PHARMACIST_PAGE_SIZE = 10;

let cachedPharmacistData = null;
let currentSelectedPrescription = null;
let pharmacistQueueFilter = "ALL";
let pharmModalCloseCallback = null;
let pendingStockMed = null;

let pharmQueueCurrentPage = 1;
let pharmInventoryCurrentPage = 1;
let pharmHistoryCurrentPage = 1;

function getCurrentUser() {
    try {
        const raw = localStorage.getItem("current_user");
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function getInitials(name) {
    if (!name) return "DS";
    const clean = name.replace(/^(DS\.|CN\.|BS\.|ThS\.|ĐD\.|KT\.)\s*/i, "").trim();
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) {
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return clean.substring(0, 2).toUpperCase();
}

function escapePharmHtml(str) {
    const div = document.createElement("div");
    div.textContent = String(str ?? "");
    return div.innerHTML;
}

function formatPharmVnd(amount) {
    return Number(amount || 0).toLocaleString("vi-VN") + "đ";
}

function formatYmdPharm(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function formatDmyFromYmdPharm(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "";
    const [y, m, d] = ymd.substring(0, 10).split("-");
    return `${d}/${m}/${y}`;
}

function getWeekRangeFromYmdPharm(ymdStr) {
    const base = ymdStr ? new Date(ymdStr + "T00:00:00") : new Date();
    const day = base.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(base);
    monday.setDate(base.getDate() + diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return {
        start: formatYmdPharm(monday),
        end: formatYmdPharm(sunday)
    };
}

function extractPrescriptionDateYmd(p) {
    const raw = p.thoi_gian_ke_don || p.thoi_gian_cap_thuoc || p.thoi_gian_tiep_nhan || "";
    return String(raw).substring(0, 10);
}

function extractDispensedDateYmd(p) {
    const raw = p.thoi_gian_cap_thuoc || p.thoi_gian_ke_don || "";
    return String(raw).substring(0, 10);
}

function getActiveHistoryPeriodFilter() {
    const type = document.getElementById("pharm-history-period-type")?.value || "ALL";
    const today = new Date();
    const todayYmd = formatYmdPharm(today);

    if (type === "DAY") {
        const dayVal = document.getElementById("pharm-history-day-val")?.value || todayYmd;
        return {
            type: "DAY",
            day: dayVal,
            label: `Theo ngày (${formatDmyFromYmdPharm(dayVal)})`,
            fileTag: `Ngay_${dayVal}`
        };
    }

    if (type === "WEEK") {
        const weekDate = document.getElementById("pharm-history-week-date")?.value || todayYmd;
        const range = getWeekRangeFromYmdPharm(weekDate);
        return {
            type: "WEEK",
            start: range.start,
            end: range.end,
            label: `Theo tuần (${formatDmyFromYmdPharm(range.start)} – ${formatDmyFromYmdPharm(range.end)})`,
            fileTag: `Tuan_${range.start}_den_${range.end}`
        };
    }

    if (type === "MONTH") {
        const defaultMonth = todayYmd.substring(0, 7);
        const monthVal = document.getElementById("pharm-history-month-val")?.value || defaultMonth;
        const [y, m] = monthVal.split("-");
        return {
            type: "MONTH",
            month: monthVal,
            label: `Theo tháng (Tháng ${m}/${y})`,
            fileTag: `Thang_${monthVal}`
        };
    }

    if (type === "YEAR") {
        const yearVal = document.getElementById("pharm-history-year-val")?.value || String(today.getFullYear());
        return {
            type: "YEAR",
            year: yearVal,
            label: `Theo năm (Năm ${yearVal})`,
            fileTag: `Nam_${yearVal}`
        };
    }

    return {
        type: "ALL",
        label: "Tất cả thời gian",
        fileTag: `Tat_Ca_${todayYmd}`
    };
}

function isYmdInPharmPeriod(ymd, period) {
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

/**
 * Nhận diện dòng thuốc hết kho (0đ - Cần mua ngoài)
 */
function isOutOfStockPrescriptionItem(item) {
    if (!item) return false;
    if (Boolean(item.can_mua_ngoai)) return true;
    const hasZeroPrice = item.don_gia_luc_ke !== undefined && item.don_gia_luc_ke !== null && Number(item.don_gia_luc_ke) <= 0;
    const hasOutsideNote = String(item.lieu_dung_huong_dan || "").toLowerCase().includes("mua ngoài");
    return hasZeroPrice || hasOutsideNote;
}

function getPrescriptionOutsideStats(pres) {
    const items = Array.isArray(pres?.items) ? pres.items : [];
    const outsideItems = items.filter(it => isOutOfStockPrescriptionItem(it));
    const inStockItems = items.filter(it => !isOutOfStockPrescriptionItem(it));
    return {
        outsideItems,
        inStockItems,
        outsideCount: outsideItems.length,
        inStockCount: inStockItems.length,
        hasOutside: outsideItems.length > 0,
        onlyOutside: outsideItems.length > 0 && inStockItems.length === 0
    };
}

function getMedicineUnitPrice(item) {
    if (isOutOfStockPrescriptionItem(item)) {
        return 0;
    }
    if (item && item.don_gia_luc_ke !== undefined && item.don_gia_luc_ke !== null && Number(item.don_gia_luc_ke) > 0) {
        return Number(item.don_gia_luc_ke);
    }
    if (item && item.don_gia_thuoc !== undefined && item.don_gia_thuoc !== null && Number(item.don_gia_thuoc) > 0) {
        return Number(item.don_gia_thuoc);
    }
    const med = (cachedPharmacistData?.medicines || []).find(m => String(m.ma_thuoc) === String(item?.ma_thuoc));
    return med ? Number(med.don_gia_thuoc || 0) : 0;
}

/**
 * Vẽ thanh phân trang dùng chung (10 dòng / trang) cho cả 3 bảng của Dược sĩ
 */
function renderPharmacistPagination(tbodyId, paginationId, totalItems, currentPage, pageSize, pageFnName, itemLabel = "dòng") {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    const tableWrap = tbody.closest(".overflow-x-auto") || tbody.closest("table");
    if (!tableWrap) return;

    let pagerEl = document.getElementById(paginationId);
    if (!pagerEl) {
        pagerEl = document.createElement("div");
        pagerEl.id = paginationId;
        tableWrap.insertAdjacentElement("afterend", pagerEl);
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

    pagerEl.className = "pt-3 mt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs";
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

document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("pharm-calling-banner")?.remove();
    document.getElementById("btn-call-patient-pharm")?.remove();

    const user = getCurrentUser();
    if (user) {
        const nameEl = document.getElementById("pharm-sidebar-name");
        const dropNameEl = document.getElementById("pharm-dropdown-name");
        const emailEl = document.getElementById("pharm-sidebar-email");
        const initialsEl = document.getElementById("pharm-sidebar-initials");
        const subEl = document.getElementById("pharm-header-sub");
        const deptEl = document.getElementById("pharm-dropdown-dept");

        const maNv = user.ma_nhan_vien || user.ma_nguoi_dung || "NV26112005";
        const tenKhoa = user.ten_khoa || "Khoa Dược - Vật Tư Y Tế";

        if (nameEl && user.ho_ten) nameEl.textContent = user.ho_ten;
        if (dropNameEl && user.ho_ten) dropNameEl.textContent = user.ho_ten;
        if (emailEl && user.email) emailEl.textContent = user.email;
        if (initialsEl && user.ho_ten) initialsEl.textContent = getInitials(user.ho_ten);
        if (subEl) subEl.textContent = `Mã DS: #${maNv} • Quầy P105`;
        if (deptEl) deptEl.textContent = `Mã DS: #${maNv} • ${tenKhoa}`;
    }

    const selectEl = document.getElementById("pharm-queue-status-select");
    if (selectEl) selectEl.value = "ALL";

    // Mặc định lọc theo ngày hiện tại cho Danh sách đơn thuốc chờ cấp phát
    const todayYmd = formatYmdPharm(new Date());
    const pharmQueueDateEl = document.getElementById("pharm-queue-date");
    if (pharmQueueDateEl && !pharmQueueDateEl.value) {
        pharmQueueDateEl.value = todayYmd;
    }

    ensurePharmacistConfirmModalDOM();
    ensureQuickStockModalDOM();
    ensureDispenseFormExportButtonsDOM();
    ensureHistoryExportControlsDOM();
    ensureDispensedReportModalDOM();
    loadPharmacistDashboard();
});

function logoutPharmacist() {
    localStorage.removeItem("current_user");
    localStorage.removeItem("demo_role");
    window.location.href = "login.html";
}

function openPharmacistMenu(menuKey) {
    const dispenseSection = document.getElementById("pharm-view-dispense");
    const inventorySection = document.getElementById("pharm-view-inventory");
    const historySection = document.getElementById("pharm-view-history");

    const queueSubview = document.getElementById("pharm-subview-queue");
    const formSubview = document.getElementById("pharm-subview-form");

    const titleEl = document.getElementById("current-pharm-workspace-title");

    if (dispenseSection) dispenseSection.classList.add("hidden");
    if (inventorySection) inventorySection.classList.add("hidden");
    if (historySection) historySection.classList.add("hidden");

    let activeTopNav = "dispense";

    if (menuKey === "dispense" || menuKey === "dispense-queue") {
        activeTopNav = "dispense";
        if (dispenseSection) dispenseSection.classList.remove("hidden");
        if (queueSubview) queueSubview.classList.remove("hidden");
        if (formSubview) formSubview.classList.add("hidden");
        if (titleEl) titleEl.textContent = "DANH SÁCH ĐƠN THUỐC CHỜ CẤP PHÁT";
    } else if (menuKey === "dispense-form") {
        activeTopNav = "dispense";
        if (dispenseSection) dispenseSection.classList.remove("hidden");
        if (queueSubview) queueSubview.classList.add("hidden");
        if (formSubview) formSubview.classList.remove("hidden");
        if (titleEl) titleEl.textContent = "TRANG KIỂM ĐƠN & CẤP PHÁT THUỐC CHO BỆNH NHÂN";

        if (!currentSelectedPrescription && cachedPharmacistData) {
            const allPres = cachedPharmacistData.prescriptions || [];
            const firstReady = allPres.find(
                p => p.trang_thai_cap_thuoc === "ChoCapThuoc" && p.trang_thai_thanh_toan === "DaThu"
            ) || allPres[0];
            if (firstReady) {
                populatePrescriptionDispenseForm(firstReady);
            }
        }
    } else if (menuKey === "inventory") {
        activeTopNav = "inventory";
        if (inventorySection) inventorySection.classList.remove("hidden");
        if (titleEl) titleEl.textContent = "QUẢN LÝ KHO THUỐC BHYT & NHẬP TỒN KHO";
    } else if (menuKey === "history") {
        activeTopNav = "history";
        if (historySection) historySection.classList.remove("hidden");
        if (titleEl) titleEl.textContent = "SỔ NHẬT KÝ LỊCH SỬ CẤP PHÁT ĐƠN THUỐC";
        ensureHistoryExportControlsDOM();
        renderPharmacistHistoryTable(false);
    }

    const navConfigs = [
        { key: "dispense", id: "pharm-nav-dispense", badgeId: "badge-pharm-waiting", idleBadge: "bg-amber-500 text-white" },
        { key: "inventory", id: "pharm-nav-inventory", badgeId: "badge-pharm-meds", idleBadge: "bg-indigo-600 text-white" },
        { key: "history", id: "pharm-nav-history", badgeId: "badge-pharm-done", idleBadge: "bg-emerald-600 text-white" }
    ];

    navConfigs.forEach(item => {
        const btn = document.getElementById(item.id);
        const badge = document.getElementById(item.badgeId);
        if (!btn) return;
        if (item.key === activeTopNav) {
            btn.className = "px-3.5 py-2 rounded-xl font-bold text-xs sm:text-sm text-white bg-teal-600 shadow-xs flex items-center gap-1.5 whitespace-nowrap transition";
            if (badge) badge.className = "px-1.5 py-0.2 rounded-full bg-white/25 text-white text-[10px] font-extrabold";
        } else {
            btn.className = "px-3.5 py-2 rounded-xl font-bold text-xs sm:text-sm text-slate-700 hover:bg-teal-50 hover:text-teal-700 flex items-center gap-1.5 whitespace-nowrap transition";
            if (badge) badge.className = `px-1.5 py-0.2 rounded-full ${item.idleBadge} text-[10px] font-extrabold`;
        }
    });
}

function switchPharmacistView(viewName) {
    if (viewName === "dispense") openPharmacistMenu("dispense-queue");
    else openPharmacistMenu(viewName);
}

function ensurePharmacistConfirmModalDOM() {
    if (document.getElementById("pharmacist-confirm-modal")) return;
    const modal = document.createElement("div");
    modal.id = "pharmacist-confirm-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm hidden items-center justify-center p-4";
    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-teal-200 animate-[fadeIn_0.18s_ease-out]">
            <div id="pcm-header" class="bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative">
                <button type="button" onclick="closePharmacistConfirmModal()"
                        class="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
                <div class="w-14 h-14 rounded-full bg-white text-teal-600 flex items-center justify-center mx-auto mb-2 shadow-md">
                    <span id="pcm-icon" class="material-symbols-outlined text-3xl">verified</span>
                </div>
                <h3 id="pcm-title" class="font-heading font-extrabold text-lg">Đã Xác Nhận Thành Công</h3>
                <p id="pcm-subtitle" class="text-xs text-teal-50 mt-0.5">Dữ liệu đã được đồng bộ vào hệ thống MySQL</p>
            </div>
            <div class="p-6 space-y-4 text-xs sm:text-sm">
                <div id="pcm-body"></div>
                <button type="button" onclick="closePharmacistConfirmModal()"
                        class="w-full py-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs sm:text-sm uppercase tracking-wider shadow-md transition flex items-center justify-center gap-1.5">
                    <span class="material-symbols-outlined text-base">check</span>
                    <span>Đóng</span>
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function showPharmacistNoticeModal(title, messageHtml, isError = false, onClose = null) {
    ensurePharmacistConfirmModalDOM();
    pharmModalCloseCallback = onClose;

    document.getElementById("pcm-header").className = isError
        ? "bg-gradient-to-r from-rose-600 to-amber-600 text-white px-6 py-5 text-center relative"
        : "bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative";
    document.getElementById("pcm-icon").textContent = isError ? "warning" : "verified";
    document.getElementById("pcm-title").textContent = title;
    document.getElementById("pcm-subtitle").textContent = isError
        ? "Vui lòng kiểm tra lại thông tin"
        : "Quầy Cấp Phát Thuốc BHYT P105 • TTYT Phường Hải Châu";

    document.getElementById("pcm-body").innerHTML = `
        <div class="p-4 rounded-xl ${isError ? 'bg-rose-50 border-rose-200 text-rose-900' : 'bg-teal-50/70 border-teal-200 text-slate-800'} border font-semibold text-center leading-relaxed">
            ${messageHtml}
        </div>
    `;

    const modal = document.getElementById("pharmacist-confirm-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closePharmacistConfirmModal() {
    const modal = document.getElementById("pharmacist-confirm-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
    if (typeof pharmModalCloseCallback === "function") {
        const cb = pharmModalCloseCallback;
        pharmModalCloseCallback = null;
        cb();
    }
}

function ensureQuickStockModalDOM() {
    if (document.getElementById("quick-stock-modal")) return;
    const modal = document.createElement("div");
    modal.id = "quick-stock-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm hidden items-center justify-center p-4";
    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-teal-200 space-y-4 text-xs">
            <div class="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 class="font-heading font-bold text-base text-teal-950">Nhập Bổ Sung Tồn Kho Thuốc</h3>
                <button type="button" onclick="closeQuickStockModal()" class="text-slate-400 hover:text-slate-700">
                    <span class="material-symbols-outlined">close</span>
                </button>
            </div>
            <div>
                <p id="qsm-med-label" class="font-bold text-sm text-indigo-800 mb-2"></p>
                <label class="font-bold text-slate-700 block mb-1">Số lượng nhập thêm vào kho *</label>
                <input id="qsm-qty-input" type="number" min="1" value="100"
                       class="w-full h-10 px-3 rounded-xl border-slate-300 font-extrabold text-teal-800 text-sm"/>
            </div>
            <div class="flex justify-end gap-2 pt-2">
                <button type="button" onclick="closeQuickStockModal()" class="px-4 py-2 rounded-xl bg-slate-100 font-bold text-slate-700">
                    Hủy
                </button>
                <button type="button" onclick="confirmQuickStockSubmit()" class="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold shadow">
                    Xác nhận nhập kho
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function closeQuickStockModal() {
    const modal = document.getElementById("quick-stock-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
    pendingStockMed = null;
}

function ensureDispenseFormExportButtonsDOM() {
    const printBtn = document.querySelector('#pharm-subview-form button[onclick*="printCurrentPrescriptionSlip"]');
    if (!printBtn || document.getElementById("btn-export-current-slip-excel")) return;

    const excelBtn = document.createElement("button");
    excelBtn.id = "btn-export-current-slip-excel";
    excelBtn.type = "button";
    excelBtn.onclick = exportCurrentPrescriptionSlipExcel;
    excelBtn.className = "px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-1.5 shadow-2xs transition";
    excelBtn.innerHTML = `
        <span class="material-symbols-outlined text-base">table_view</span>
        <span>Xuất Excel (.xls)</span>
    `;
    printBtn.insertAdjacentElement("beforebegin", excelBtn);
}

async function loadPharmacistDashboard() {
    try {
        const res = await fetch(`${PHARMACIST_API_BASE}/dashboard-data`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success") return;

        cachedPharmacistData = data;
        ensureHistoryExportControlsDOM();
        populatePharmHistoryYearOptions();

        const allPres = data.prescriptions || [];
        const meds = data.medicines || [];

        const readyList = allPres.filter(p => p.trang_thai_cap_thuoc === "ChoCapThuoc" && p.trang_thai_thanh_toan === "DaThu");
        const unpaidList = allPres.filter(p => p.trang_thai_cap_thuoc === "ChoCapThuoc" && p.trang_thai_thanh_toan !== "DaThu");
        const doneList = allPres.filter(p => p.trang_thai_cap_thuoc === "DaCapThuoc");
        const lowStockCount = meds.filter(m => Number(m.so_luong_ton_kho) < 50).length;

        document.getElementById("pharm-stat-ready").textContent = `${readyList.length} đơn`;
        document.getElementById("pharm-stat-unpaid").textContent = `${unpaidList.length} đơn`;
        document.getElementById("pharm-stat-dispensed").textContent = `${doneList.length} đơn`;
        document.getElementById("pharm-stat-stock-items").textContent = `${meds.length} loại`;
        document.getElementById("pharm-stat-low-stock").textContent =
            lowStockCount > 0 ? `Có ${lowStockCount} thuốc sắp hết tồn kho` : "Đủ cơ số tồn kho BHYT";

        document.getElementById("badge-pharm-waiting").textContent = readyList.length;
        document.getElementById("badge-pharm-meds").textContent = meds.length;
        document.getElementById("badge-pharm-done").textContent = doneList.length;

        renderPharmacistQueueList(false);
        renderPharmacistInventoryTable(false);
        renderPharmacistHistoryTable(false);

        if (currentSelectedPrescription) {
            const updated = allPres.find(p => String(p.ma_don_thuoc) === String(currentSelectedPrescription.ma_don_thuoc));
            if (updated) populatePrescriptionDispenseForm(updated);
        }
    } catch (error) {
        console.error("Lỗi tải dữ liệu Dược sĩ:", error);
    }
}

function setPharmacistQueueFilter(mode) {
    pharmacistQueueFilter = mode;
    const selectEl = document.getElementById("pharm-queue-status-select");
    if (selectEl && selectEl.value !== mode) {
        selectEl.value = mode;
    }
    renderPharmacistQueueList(true);
}

function setPharmacistQueueToday() {
    const dtEl = document.getElementById("pharm-queue-date");
    if (dtEl) dtEl.value = formatYmdPharm(new Date());
    renderPharmacistQueueList(true);
}

function clearPharmacistQueueFilters() {
    const kwEl = document.getElementById("pharm-queue-search");
    const dtEl = document.getElementById("pharm-queue-date");
    const sortEl = document.getElementById("pharm-queue-sort");

    if (kwEl) kwEl.value = "";
    if (dtEl) dtEl.value = "";
    if (sortEl) sortEl.value = "ASC";
    setPharmacistQueueFilter("ALL");
}

function goToPharmacistQueuePage(page) {
    pharmQueueCurrentPage = Math.max(1, page);
    renderPharmacistQueueList(false);
}

function renderPharmacistQueueList(resetPage = true) {
    if (!cachedPharmacistData) return;
    const tbody = document.getElementById("pharm-queue-tbody");
    if (!tbody) return;

    if (resetPage) pharmQueueCurrentPage = 1;

    const keyword = (document.getElementById("pharm-queue-search")?.value || "").toLowerCase().trim();
    const dateFilter = document.getElementById("pharm-queue-date")?.value || "";
    const sortOrder = document.getElementById("pharm-queue-sort")?.value || "ASC";

    const allPres = cachedPharmacistData.prescriptions || [];
    const filtered = allPres.filter(p => {
        if (pharmacistQueueFilter === "READY" && !(p.trang_thai_cap_thuoc === "ChoCapThuoc" && p.trang_thai_thanh_toan === "DaThu")) return false;
        if (pharmacistQueueFilter === "UNPAID" && !(p.trang_thai_cap_thuoc === "ChoCapThuoc" && p.trang_thai_thanh_toan !== "DaThu")) return false;
        if (pharmacistQueueFilter === "DONE" && p.trang_thai_cap_thuoc !== "DaCapThuoc") return false;

        if (dateFilter) {
            const pDate = extractPrescriptionDateYmd(p);
            if (pDate !== dateFilter) return false;
        }

        if (keyword) {
            const matchName = (p.ten_benh_nhan || "").toLowerCase().includes(keyword);
            const matchDt = String(p.ma_don_thuoc || "").toLowerCase().includes(keyword);
            const matchHs = String(p.ma_ho_so_kham || "").toLowerCase().includes(keyword);
            const matchBn = String(p.ma_benh_nhan || "").toLowerCase().includes(keyword);
            const matchVneid = (p.vneid || "").toLowerCase().includes(keyword);
            if (!matchName && !matchDt && !matchHs && !matchBn && !matchVneid) return false;
        }
        return true;
    });

    filtered.sort((a, b) => {
        const dA = extractPrescriptionDateYmd(a);
        const dB = extractPrescriptionDateYmd(b);
        if (dA !== dB) {
            return sortOrder === "ASC" ? dA.localeCompare(dB) : dB.localeCompare(dA);
        }
        return sortOrder === "ASC"
            ? String(a.ma_don_thuoc || "").localeCompare(String(b.ma_don_thuoc || ""))
            : String(b.ma_don_thuoc || "").localeCompare(String(a.ma_don_thuoc || ""));
    });

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="9" class="p-8 text-center text-slate-400">
                    Không tìm thấy đơn thuốc nào khớp với bộ lọc hiện tại.
                </td>
            </tr>
        `;
        renderPharmacistPagination(
            "pharm-queue-tbody",
            "pharm-queue-pagination",
            0,
            1,
            PHARMACIST_PAGE_SIZE,
            "goToPharmacistQueuePage",
            "đơn thuốc"
        );
        return;
    }

    const totalPages = Math.max(1, Math.ceil(filtered.length / PHARMACIST_PAGE_SIZE));
    if (pharmQueueCurrentPage > totalPages) pharmQueueCurrentPage = totalPages;
    const startIdx = (pharmQueueCurrentPage - 1) * PHARMACIST_PAGE_SIZE;
    const pageRows = filtered.slice(startIdx, startIdx + PHARMACIST_PAGE_SIZE);

    tbody.innerHTML = pageRows.map(p => {
        const isDispensed = p.trang_thai_cap_thuoc === "DaCapThuoc";
        const isPaid = p.trang_thai_thanh_toan === "DaThu";
        const medCount = p.items ? p.items.length : 0;
        const pDate = extractPrescriptionDateYmd(p) || "-";
        const outsideStats = getPrescriptionOutsideStats(p);

        let statusBadge = `<span class="px-2.5 py-1 rounded-full bg-teal-100 text-teal-800 text-[11px] font-bold inline-block whitespace-nowrap">Đã nộp phí • Chờ cấp</span>`;
        if (isDispensed) {
            statusBadge = `<span class="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold inline-block whitespace-nowrap">Đã cấp thuốc</span>`;
        } else if (!isPaid) {
            statusBadge = `<span class="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold inline-block whitespace-nowrap">Chờ thu phí P104</span>`;
        }

        const outsideBadgeHtml = outsideStats.hasOutside
            ? `<div class="mt-1">
                   <span class="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold whitespace-nowrap">
                       ${outsideStats.onlyOutside
                           ? `Chỉ mua ngoài (${outsideStats.outsideCount} loại • 0đ)`
                           : `${outsideStats.outsideCount} thuốc mua ngoài (0đ)`}
                   </span>
               </div>`
            : "";

        return `
            <tr class="hover:bg-slate-50 transition">
                <td class="p-3">
                    <span class="inline-block px-2 py-0.5 rounded bg-indigo-600 text-white font-extrabold text-[11px]">
                        Đơn #${p.ma_don_thuoc}
                    </span>
                    <div class="font-bold text-teal-800 mt-1">Hồ sơ: #${p.ma_ho_so_kham}</div>
                </td>
                <td class="p-3 font-bold text-teal-700">
                    Mã BN: #${p.ma_benh_nhan || "-"}<br/>
                    <span class="text-[10px] font-mono text-indigo-700">VNeID: ${p.vneid || "-"}</span>
                </td>
                <td class="p-3 font-bold text-slate-900 uppercase">
                    ${p.ten_benh_nhan || "-"}<br/>
                    <span class="text-[11px] font-normal text-slate-500 normal-case">SĐT: ${p.so_dien_thoai || "-"}</span>
                </td>
                <td class="p-3 font-semibold text-emerald-700">
                    ${p.so_the_bhyt || "<span class='text-slate-400 font-normal'>Không BHYT</span>"}
                </td>
                <td class="p-3 max-w-[220px]">
                    <div class="font-bold text-sky-800">${p.ten_bac_si || "-"} (P.${p.so_phong || "102"})</div>
                    <div class="text-slate-700 truncate mt-0.5" title="${escapePharmHtml(p.ket_luan_chan_doan || '')}">${escapePharmHtml(p.ket_luan_chan_doan || "-")}</div>
                </td>
                <td class="p-3">
                    <span class="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 font-extrabold text-xs">
                        ${medCount} loại thuốc
                    </span>
                    ${outsideBadgeHtml}
                </td>
                <td class="p-3 font-semibold text-slate-800">${pDate}</td>
                <td class="p-3">${statusBadge}</td>
                <td class="p-3 text-right">
                    <button type="button" onclick="selectPrescriptionForDispense('${p.ma_don_thuoc}')"
                            class="px-3 py-1.5 rounded-lg ${
                                isPaid && !isDispensed
                                    ? 'bg-teal-600 hover:bg-teal-700 text-white shadow-2xs'
                                    : 'bg-slate-100 hover:bg-teal-600 text-teal-700 hover:text-white border border-teal-300'
                            } font-bold text-xs inline-flex items-center gap-1 transition whitespace-nowrap">
                        <span class="material-symbols-outlined text-sm">${isPaid && !isDispensed ? 'medication' : 'visibility'}</span>
                        <span>${isPaid && !isDispensed ? 'Kiểm đơn & Cấp thuốc' : 'Xem đơn thuốc'}</span>
                    </button>
                </td>
            </tr>
        `;
    }).join("");

    renderPharmacistPagination(
        "pharm-queue-tbody",
        "pharm-queue-pagination",
        filtered.length,
        pharmQueueCurrentPage,
        PHARMACIST_PAGE_SIZE,
        "goToPharmacistQueuePage",
        "đơn thuốc"
    );
}

function selectPrescriptionForDispense(maDonThuoc) {
    if (!cachedPharmacistData) return;
    const pres = (cachedPharmacistData.prescriptions || []).find(
        p => String(p.ma_don_thuoc) === String(maDonThuoc)
    );
    if (!pres) return;

    currentSelectedPrescription = pres;
    openPharmacistMenu("dispense-form");
    populatePrescriptionDispenseForm(pres);
}

function renderDispenseOutsideAlertBanner(outsideStats) {
    const tbody = document.getElementById("disp-items-tbody");
    const tableWrap = tbody ? tbody.closest(".overflow-x-auto") : null;
    if (!tableWrap || !tableWrap.parentElement) return;

    let banner = document.getElementById("disp-outside-meds-banner");
    if (!banner) {
        banner = document.createElement("div");
        banner.id = "disp-outside-meds-banner";
        tableWrap.parentElement.insertBefore(banner, tableWrap);
    }

    if (!outsideStats.hasOutside) {
        banner.className = "hidden";
        banner.innerHTML = "";
        return;
    }

    const outsideNamesHtml = outsideStats.outsideItems
        .map(it => `<b>${escapePharmHtml(it.ten_thuoc || it.ma_thuoc)}</b> (${it.so_luong} ${escapePharmHtml(it.don_vi_tinh || "Viên")})`)
        .join(", ");

    banner.className = "mb-3 p-3.5 rounded-xl bg-amber-50 border-2 border-amber-300 text-amber-950 text-xs flex items-start gap-2.5";
    banner.innerHTML = `
        <span class="material-symbols-outlined text-xl text-amber-700 shrink-0 mt-0.5">shopping_bag</span>
        <div class="leading-relaxed">
            <div class="font-extrabold text-amber-900 uppercase">
                ${outsideStats.onlyOutside
                    ? "Đơn thuốc chỉ gồm thuốc hết kho — Không phát tại Quầy P105 (0đ)"
                    : `Lưu ý: Đơn có ${outsideStats.outsideCount} thuốc hết kho — Không cấp tại kho (0đ)`}
            </div>
            <div class="mt-0.5">
                Nhắc bệnh nhân tự mua ngoài các thuốc sau (đã được miễn tính tiền tại viện): ${outsideNamesHtml}.
            </div>
        </div>
    `;
}

function populatePrescriptionDispenseForm(pres) {
    currentSelectedPrescription = pres;
    ensureDispenseFormExportButtonsDOM();

    const isPaid = pres.trang_thai_thanh_toan === "DaThu";
    const isDispensed = pres.trang_thai_cap_thuoc === "DaCapThuoc";
    const outsideStats = getPrescriptionOutsideStats(pres);

    document.getElementById("disp-badge-code").textContent = `Đơn thuốc #${pres.ma_don_thuoc} • Hồ sơ khám #${pres.ma_ho_so_kham}`;
    const payBadge = document.getElementById("disp-badge-payment");
    payBadge.className = `px-2.5 py-0.5 rounded font-bold text-xs ${
        isPaid ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
    }`;
    payBadge.textContent = isPaid ? "Kế toán P104: Đã thu viện phí" : "Chưa đóng viện phí tại P104";

    document.getElementById("disp-patient-name").textContent = `${pres.ten_benh_nhan || "Bệnh nhân"} (Mã BN: #${pres.ma_benh_nhan})`;
    document.getElementById("disp-patient-meta").innerHTML = `
        VNeID: <b class="text-indigo-700">${pres.vneid || "-"}</b>
        • Ngày sinh: <b>${pres.ngay_sinh ? String(pres.ngay_sinh).substring(0, 10) : "-"}</b> (${pres.gioi_tinh || "Nam"})
        • SĐT: <b>${pres.so_dien_thoai || "-"}</b>
        • Thẻ BHYT: <b class="text-teal-700">${pres.so_the_bhyt || "Không có"}</b>
    `;

    document.getElementById("disp-diagnosis-text").textContent = pres.ket_luan_chan_doan || "Điều trị ngoại trú";
    document.getElementById("disp-doctor-name").textContent =
        `Bác sĩ kê đơn: ${pres.ten_bac_si || "-"} • Phòng ${pres.so_phong || "P102"} (${pres.ten_khoa || ""})`;

    document.getElementById("disp-allergy-text").textContent =
        pres.tien_su_di_ung_benh_nen || "Không ghi nhận tiền sử dị ứng thuốc";

    const adviceEl = document.getElementById("disp-advice-text");
    if (adviceEl) {
        adviceEl.classList.add("whitespace-pre-line");
        adviceEl.textContent = pres.loi_dan_bac_si || pres.ghi_chu_don_thuoc || "Uống thuốc đúng liều sau ăn no.";
    }

    renderDispenseOutsideAlertBanner(outsideStats);

    const tbody = document.getElementById("disp-items-tbody");
    const items = pres.items || [];
    if (items.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-slate-400">Đơn thuốc này chưa có chi tiết thuốc.</td></tr>`;
    } else {
        tbody.innerHTML = items.map((it, idx) => {
            const buyOutside = isOutOfStockPrescriptionItem(it);
            return `
                <tr class="${buyOutside ? "bg-amber-50/75" : "hover:bg-slate-50"}">
                    <td class="p-3 font-bold text-slate-500">${idx + 1}</td>
                    <td class="p-3">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <b class="text-slate-900 text-sm">${escapePharmHtml(it.ten_thuoc || "-")}</b>
                            ${buyOutside ? `
                                <span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 font-extrabold text-[10px]">
                                    Hết kho • Cần mua ngoài (0đ)
                                </span>
                            ` : ""}
                        </div>
                        <span class="text-[11px] text-slate-500">Mã thuốc: #${escapePharmHtml(it.ma_thuoc)} • Hoạt chất: ${escapePharmHtml(it.hoat_chat || "-")}</span>
                    </td>
                    <td class="p-3 text-center">
                        <span class="px-2.5 py-1 rounded-lg ${buyOutside ? "bg-amber-100 text-amber-900" : "bg-indigo-50 text-indigo-800"} font-extrabold text-sm">
                            ${it.so_luong} ${escapePharmHtml(it.don_vi_tinh || "Viên")}
                        </span>
                    </td>
                    <td class="p-3 font-semibold ${buyOutside ? "text-amber-900" : "text-teal-900"}">${escapePharmHtml(it.lieu_dung_huong_dan || "-")}</td>
                    <td class="p-3 text-right font-bold ${buyOutside ? "text-amber-800" : (Number(it.so_luong_ton_kho) < 50 ? 'text-rose-600' : 'text-emerald-700')}">
                        ${buyOutside
                            ? `<span class="inline-block px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-[11px]">Không cấp tại kho (Mua ngoài)</span>`
                            : `${it.so_luong_ton_kho ?? "-"} ${escapePharmHtml(it.don_vi_tinh || "")}`}
                    </td>
                </tr>
            `;
        }).join("");
    }

    const btnConfirm = document.getElementById("btn-confirm-dispense");
    if (isDispensed) {
        btnConfirm.disabled = true;
        btnConfirm.className = "w-full py-3.5 rounded-xl bg-emerald-700 text-white font-extrabold text-sm flex items-center justify-center gap-2 cursor-default";
        btnConfirm.innerHTML = `<span class="material-symbols-outlined text-xl">verified</span><span>ĐƠN THUỐC NÀY ĐÃ ĐƯỢC CẤP PHÁT (${pres.thoi_gian_cap_thuoc || ""})</span>`;
    } else if (!isPaid) {
        btnConfirm.disabled = true;
        btnConfirm.className = "w-full py-3.5 rounded-xl bg-amber-500 text-white font-extrabold text-sm flex items-center justify-center gap-2 cursor-not-allowed";
        btnConfirm.innerHTML = `<span class="material-symbols-outlined text-xl">lock</span><span>CHỜ BỆNH NHÂN ĐÓNG VIỆN PHÍ TẠI QUẦY KẾ TOÁN (P104)</span>`;
    } else {
        btnConfirm.disabled = false;
        btnConfirm.className = "w-full py-3.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-sm shadow-lg flex items-center justify-center gap-2 transition";
        const btnLabel = outsideStats.onlyOutside
            ? "XÁC NHẬN BÀN GIAO ĐƠN & NHẮC BỆNH NHÂN TỰ MUA NGOÀI"
            : (outsideStats.hasOutside
                ? `XÁC NHẬN CẤP ${outsideStats.inStockCount} THUỐC CÓ SẴN & NHẮC MUA NGOÀI ${outsideStats.outsideCount} THUỐC`
                : "XÁC NHẬN ĐÃ KIỂM ĐƠN & CẤP PHÁT THUỐC CHO BỆNH NHÂN");
        btnConfirm.innerHTML = `<span class="material-symbols-outlined text-xl">check_circle</span><span>${btnLabel}</span>`;
    }
}

async function submitConfirmDispense() {
    if (!currentSelectedPrescription) return;
    const user = getCurrentUser();

    try {
        const res = await fetch(`${PHARMACIST_API_BASE}/dispense`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                ma_don_thuoc: currentSelectedPrescription.ma_don_thuoc,
                ma_duoc_si: user ? (user.ma_nhan_vien || user.ma_nguoi_dung) : "NV26112005"
            })
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showPharmacistNoticeModal("Không Thể Cấp Phát Thuốc", data.message || "Lỗi khi xác nhận cấp thuốc!", true);
            return;
        }

        await loadPharmacistDashboard();

        showPharmacistNoticeModal(
            "Đã Xác Nhận Cấp Phát Thuốc",
            data.message,
            false,
            () => {
                openPharmacistMenu("dispense-queue");
            }
        );
    } catch (e) {
        showPharmacistNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel (Cổng 8000)!", true);
    }
}

/**
 * Dựng mẫu HTML Phiếu Cấp Phát & Hướng Dẫn Sử Dụng Thuốc chuẩn A4 (dùng chung cho Xuất Excel & Xuất PDF)
 */
function buildSinglePrescriptionSlipHtml(pres) {
    const user = getCurrentUser();
    const pharmName = (user && user.ho_ten) ? user.ho_ten : "DS. Trần Quốc Bảo";
    const items = pres.items || [];
    const outsideStats = getPrescriptionOutsideStats(pres);
    const now = new Date();
    const ngayIn = `Ngày ${String(now.getDate()).padStart(2, "0")} tháng ${String(now.getMonth() + 1).padStart(2, "0")} năm ${now.getFullYear()}`;
    const isDispensed = pres.trang_thai_cap_thuoc === "DaCapThuoc";

    let tongTien = 0;
    const rowsHtml = items.length === 0
        ? `<tr><td colspan="6" style="padding:8px; border:1px solid #94a3b8; text-align:center; color:#64748b; font-style:italic;">Không có chi tiết thuốc</td></tr>`
        : items.map((it, idx) => {
            const buyOutside = isOutOfStockPrescriptionItem(it);
            const donGia = buyOutside ? 0 : getMedicineUnitPrice(it);
            const thanhTien = buyOutside ? 0 : (Number(it.so_luong || 0) * donGia);
            tongTien += thanhTien;
            return `
                <tr style="${buyOutside ? "background:#fffbeb;" : ""}">
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">${idx + 1}</td>
                    <td style="padding:7px; border:1px solid #94a3b8;">
                        <b>${escapePharmHtml(it.ten_thuoc || it.ma_thuoc)}</b>
                        ${buyOutside ? ` <span style="color:#b45309; font-weight:bold; font-size:10pt;">(Hết kho - Cần mua ngoài)</span>` : ""}
                        ${it.hoat_chat ? `<br style="mso-data-placement:same-cell;"/><span style="font-size:10pt; color:#475569;">(${escapePharmHtml(it.hoat_chat)})</span>` : ""}
                    </td>
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:center;"><b>${it.so_luong || 0}</b> ${escapePharmHtml(it.don_vi_tinh || "Viên")}</td>
                    <td style="padding:7px; border:1px solid #94a3b8;">${escapePharmHtml(it.lieu_dung_huong_dan || "-")}</td>
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:right; ${buyOutside ? "color:#b45309; font-weight:bold;" : ""}">
                        ${buyOutside ? "0đ" : `${donGia.toLocaleString("vi-VN")}đ`}
                    </td>
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:right; font-weight:bold; ${buyOutside ? "color:#b45309;" : ""}">
                        ${buyOutside ? "0đ (Mua ngoài)" : `${thanhTien.toLocaleString("vi-VN")}đ`}
                    </td>
                </tr>
            `;
        }).join("") + `
            <tr style="background:#f1f5f9; font-weight:bold;">
                <td colspan="5" style="padding:8px; border:1px solid #94a3b8; text-align:right;">TỔNG GIÁ TRỊ THUỐC CẤP TẠI KHO:</td>
                <td style="padding:8px; border:1px solid #94a3b8; text-align:right; color:#0f766e;">${tongTien.toLocaleString("vi-VN")}đ</td>
            </tr>
        `;

    const outsideSlipReminderHtml = outsideStats.hasOutside
        ? `
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:12px;">
                <tr>
                    <td colspan="6" style="padding:9px 11px; background:#fffbeb; border:1px solid #f59e0b; font-size:11pt; color:#92400e;">
                        <b>Lưu ý thuốc mua ngoài (không tính tiền tại Trung tâm):</b>
                        ${outsideStats.outsideItems.map(it => `${escapePharmHtml(it.ten_thuoc || it.ma_thuoc)} (${it.so_luong} ${escapePharmHtml(it.don_vi_tinh || "Viên")})`).join(", ")}.
                        Đề nghị người bệnh mang đơn này mua tại nhà thuốc bên ngoài và dùng đúng liều hướng dẫn.
                    </td>
                </tr>
            </table>
        `
        : "";

    return `
        <div style="font-family: Arial, sans-serif; color: #0f172a; font-size: 12px; line-height: 1.45;">
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:10px;">
                <tr>
                    <td colspan="4" style="vertical-align:top;">
                        <div style="font-size:11px; font-weight:bold;">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                        <div style="font-size:13px; font-weight:bold; color:#0f766e;">TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</div>
                        <div style="font-size:10.5px; color:#475569;">Quầy Dược - Cấp Phát Thuốc BHYT (Phòng P105) • ĐT: (0236) 3822 292</div>
                    </td>
                    <td colspan="2" style="vertical-align:top; text-align:right; font-size:11px;">
                        <div><b>Mã đơn thuốc:</b> #${escapePharmHtml(pres.ma_don_thuoc)}</div>
                        <div><b>Hồ sơ khám:</b> #${escapePharmHtml(pres.ma_ho_so_kham || "-")}</div>
                        <div><b>Trạng thái:</b> ${isDispensed ? "Đã cấp phát thuốc" : "Chờ cấp phát"}</div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:12px;">
                <tr>
                    <td colspan="6" style="text-align:center; padding:9px 6px; background:#f0fdfa; border:1px solid #99f6e4;">
                        <div style="font-size:15.5px; font-weight:bold; text-transform:uppercase;">PHIẾU CẤP PHÁT & HƯỚNG DẪN SỬ DỤNG THUỐC</div>
                        <div style="font-size:11px; color:#0f766e; font-weight:bold; margin-top:3px;">
                            Thời gian cấp phát: ${escapePharmHtml(pres.thoi_gian_cap_thuoc || pres.thoi_gian_ke_don || "-")}
                        </div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="5" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:12px;">
                <tr>
                    <td colspan="3" style="border:1px solid #cbd5e1; background:#f8fafc;"><b>Họ và tên người bệnh:</b> <span style="text-transform:uppercase; font-weight:bold;">${escapePharmHtml(pres.ten_benh_nhan || "-")}</span></td>
                    <td colspan="3" style="border:1px solid #cbd5e1; background:#f8fafc;"><b>Mã bệnh nhân:</b> #${escapePharmHtml(pres.ma_benh_nhan || "-")}</td>
                </tr>
                <tr>
                    <td colspan="3" style="border:1px solid #cbd5e1;"><b>Ngày sinh / Giới tính:</b> ${pres.ngay_sinh ? escapePharmHtml(String(pres.ngay_sinh).substring(0, 10)) : "-"} (${escapePharmHtml(pres.gioi_tinh || "-")})</td>
                    <td colspan="3" style="border:1px solid #cbd5e1; mso-number-format:'\\@';"><b>Số định danh VNeID:</b> ${escapePharmHtml(pres.vneid || "-")}</td>
                </tr>
                <tr>
                    <td colspan="3" style="border:1px solid #cbd5e1; mso-number-format:'\\@';"><b>Số điện thoại:</b> ${escapePharmHtml(pres.so_dien_thoai || "-")}</td>
                    <td colspan="3" style="border:1px solid #cbd5e1; mso-number-format:'\\@';"><b>Thẻ BHYT:</b> ${escapePharmHtml(pres.so_the_bhyt || "Không có BHYT")}</td>
                </tr>
                <tr>
                    <td colspan="6" style="border:1px solid #cbd5e1;"><b>Bác sĩ kê đơn:</b> ${escapePharmHtml(pres.ten_bac_si || "-")} • Phòng ${escapePharmHtml(pres.so_phong || "P102")} (${escapePharmHtml(pres.ten_khoa || "")})</td>
                </tr>
                <tr>
                    <td colspan="6" style="border:1px solid #cbd5e1;"><b>Chẩn đoán xác định:</b> <b>${escapePharmHtml(pres.ket_luan_chan_doan || "Điều trị ngoại trú")}</b></td>
                </tr>
                <tr>
                    <td colspan="6" style="border:1px solid #cbd5e1;"><b>Tiền sử dị ứng thuốc:</b> ${escapePharmHtml(pres.tien_su_di_ung_benh_nen || "Không ghi nhận")}</td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:12px;">
                <thead>
                    <tr style="background:#0f766e; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #0f766e; width:40px;">STT</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:left; width:220px;">Tên thuốc & Hoạt chất</th>
                        <th style="padding:7px; border:1px solid #0f766e; width:85px;">Số lượng</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:left; width:210px;">Liều dùng & Cách uống</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:right; width:85px;">Đơn giá</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:right; width:110px;">Thành tiền</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
            </table>

            ${outsideSlipReminderHtml}

            <div style="font-size:11.5px; margin-bottom:16px; white-space:pre-line;">
                <b>Lời dặn của Bác sĩ / Dược sĩ:</b> ${escapePharmHtml(pres.loi_dan_bac_si || pres.ghi_chu_don_thuoc || "Uống thuốc đúng liều sau ăn no.")}
            </div>

            <table width="100%" cellpadding="4" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:12px; margin-top:10px;">
                <tr>
                    <td colspan="3" style="text-align:center; vertical-align:top; padding:8px;">
                        <b>NGƯỜI NHẬN THUỐC</b><br/>
                        <span style="font-size:10.5px; font-style:italic; color:#64748b;">(Ký và ghi rõ họ tên)</span><br/><br/><br/><br/>
                        <span style="color:#94a3b8;">..................................................</span>
                    </td>
                    <td colspan="3" style="text-align:center; vertical-align:top; padding:8px;">
                        <span style="font-size:10.5px; font-style:italic;">Đà Nẵng, ${ngayIn}</span><br/>
                        <b>DƯỢC SĨ CẤP PHÁT (QUẦY P105)</b><br/>
                        <span style="font-size:10.5px; font-style:italic; color:#64748b;">(Ký và ghi rõ họ tên)</span><br/><br/><br/><br/>
                        <b style="color:#0f766e;">${escapePharmHtml(pharmName)}</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

/**
 * Xuất Excel (.xls) Phiếu cấp phát cho 1 đơn thuốc
 */
function exportSingleDispensedSlipExcel(maDonThuoc) {
    if (!cachedPharmacistData) return;
    const pres = (cachedPharmacistData.prescriptions || []).find(p => String(p.ma_don_thuoc) === String(maDonThuoc));
    if (!pres) {
        showPharmacistNoticeModal("Không Tìm Thấy Đơn Thuốc", `Không tìm thấy đơn thuốc #${maDonThuoc}!`, true);
        return;
    }

    const bodyHtml = buildSinglePrescriptionSlipHtml(pres);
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
                            <x:Name>Phieu_Thuoc_${pres.ma_don_thuoc}</x:Name>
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
    link.download = `Phieu_Cap_Phat_Thuoc_${pres.ma_don_thuoc}_${pres.ma_benh_nhan || "BN"}.xls`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Giữ alias tương thích nếu có lời gọi cũ
function exportSingleDispensedSlipWord(maDonThuoc) {
    exportSingleDispensedSlipExcel(maDonThuoc);
}

function exportCurrentPrescriptionSlipExcel() {
    if (!currentSelectedPrescription) {
        showPharmacistNoticeModal("Chưa Chọn Đơn Thuốc", "Vui lòng chọn một đơn thuốc để xuất file Excel!", true);
        return;
    }
    exportSingleDispensedSlipExcel(currentSelectedPrescription.ma_don_thuoc);
}

/**
 * Xuất PDF / In Phiếu cấp phát cho 1 đơn thuốc chuẩn khổ A4 dọc
 */
function printSingleDispensedSlipPdf(maDonThuoc) {
    if (!cachedPharmacistData) return;
    const pres = (cachedPharmacistData.prescriptions || []).find(p => String(p.ma_don_thuoc) === String(maDonThuoc));
    if (!pres) {
        showPharmacistNoticeModal("Không Tìm Thấy Đơn Thuốc", `Không tìm thấy đơn thuốc #${maDonThuoc}!`, true);
        return;
    }

    const bodyHtml = buildSinglePrescriptionSlipHtml(pres);
    const printWin = window.open("", "_blank", "width=920,height=780");
    if (!printWin) {
        window.print();
        return;
    }

    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="utf-8"/>
            <title>Phieu_Cap_Phat_Thuoc_${pres.ma_don_thuoc}</title>
            <style>
                @page { size: A4 portrait; margin: 14mm; }
                body { margin: 0; padding: 16px; background: #fff; font-family: Arial, sans-serif; color: #0f172a; }
                .pdf-toolbar {
                    max-width: 780px; margin: 0 auto 14px;
                    display: flex; align-items: center; justify-content: space-between; gap: 12px;
                    padding: 10px 14px; border-radius: 10px;
                    background: #f0fdfa; border: 1px solid #99f6e4; font-size: 12px;
                }
                .pdf-toolbar button {
                    padding: 7px 14px; border-radius: 8px; border: 0; cursor: pointer;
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
                <span>Trong hộp thoại in, chọn máy in đích <b>"Lưu dưới dạng PDF / Save as PDF"</b> để xuất file PDF.</span>
                <button type="button" onclick="window.print()">Lưu PDF / In ngay</button>
            </div>
            <div style="max-width:780px; margin:0 auto;">${bodyHtml}</div>
            <script>
                window.onload = function() {
                    setTimeout(function() { window.print(); }, 300);
                };
            </script>
        </body>
        </html>
    `);
    printWin.document.close();
}

function printCurrentPrescriptionSlip() {
    if (!currentSelectedPrescription) {
        showPharmacistNoticeModal("Chưa Chọn Đơn Thuốc", "Vui lòng chọn một đơn thuốc để xuất PDF / in phiếu hướng dẫn!", true);
        return;
    }
    printSingleDispensedSlipPdf(currentSelectedPrescription.ma_don_thuoc);
}

// =========================================================================
// QUẢN LÝ KHO THUỐC BHYT (10 DÒNG / TRANG)
// =========================================================================
function goToPharmacistInventoryPage(page) {
    pharmInventoryCurrentPage = Math.max(1, page);
    renderPharmacistInventoryTable(false);
}

function renderPharmacistInventoryTable(resetPage = true) {
    if (!cachedPharmacistData) return;
    const tbody = document.getElementById("pharm-inventory-tbody");
    if (!tbody) return;

    if (resetPage) pharmInventoryCurrentPage = 1;

    const keyword = (document.getElementById("pharm-stock-search")?.value || "").toLowerCase().trim();

    const list = (cachedPharmacistData.medicines || []).filter(m => {
        if (!keyword) return true;
        return (m.ten_thuoc || "").toLowerCase().includes(keyword) ||
               String(m.ma_thuoc || "").toLowerCase().includes(keyword) ||
               (m.hoat_chat || "").toLowerCase().includes(keyword);
    });

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-8 text-center text-slate-400">Không tìm thấy thuốc nào khớp với từ khóa tìm kiếm.</td></tr>`;
        renderPharmacistPagination(
            "pharm-inventory-tbody",
            "pharm-inventory-pagination",
            0,
            1,
            PHARMACIST_PAGE_SIZE,
            "goToPharmacistInventoryPage",
            "loại thuốc"
        );
        return;
    }

    const totalPages = Math.max(1, Math.ceil(list.length / PHARMACIST_PAGE_SIZE));
    if (pharmInventoryCurrentPage > totalPages) pharmInventoryCurrentPage = totalPages;
    const startIdx = (pharmInventoryCurrentPage - 1) * PHARMACIST_PAGE_SIZE;
    const pageRows = list.slice(startIdx, startIdx + PHARMACIST_PAGE_SIZE);

    tbody.innerHTML = pageRows.map(m => {
        const isLow = Number(m.so_luong_ton_kho) < 50;
        return `
            <tr class="hover:bg-slate-50">
                <td class="p-3 font-bold text-teal-700">#${m.ma_thuoc}</td>
                <td class="p-3">
                    <b class="text-slate-900">${m.ten_thuoc}</b><br/>
                    <span class="text-[11px] text-slate-500">Hoạt chất: ${m.hoat_chat || "-"}</span>
                </td>
                <td class="p-3 font-semibold">${m.don_vi_tinh}</td>
                <td class="p-3 font-bold text-emerald-700">${Number(m.don_gia_thuoc || 0).toLocaleString("vi-VN")}đ</td>
                <td class="p-3">
                    <span class="px-2.5 py-1 rounded-full font-extrabold text-xs ${isLow ? 'bg-red-100 text-red-700' : 'bg-emerald-50 text-emerald-800'}">
                        ${m.so_luong_ton_kho} ${m.don_vi_tinh}
                    </span>
                </td>
                <td class="p-3 text-right space-x-1 whitespace-nowrap">
                    <button type="button" onclick="quickAddMedicineStock('${m.ma_thuoc}', '${(m.ten_thuoc || '').replace(/'/g, "\\'")}')"
                            class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] transition">
                        + Nhập kho
                    </button>
                    <button type="button" onclick="editPharmacistMedById('${m.ma_thuoc}')"
                            class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] transition">
                        Sửa
                    </button>
                </td>
            </tr>
        `;
    }).join("");

    renderPharmacistPagination(
        "pharm-inventory-tbody",
        "pharm-inventory-pagination",
        list.length,
        pharmInventoryCurrentPage,
        PHARMACIST_PAGE_SIZE,
        "goToPharmacistInventoryPage",
        "loại thuốc"
    );
}

function editPharmacistMedById(maThuoc) {
    const m = (cachedPharmacistData?.medicines || []).find(item => String(item.ma_thuoc) === String(maThuoc));
    if (m) fillPharmacistMedForm(m);
}

function fillPharmacistMedForm(m) {
    document.getElementById("pmed-id").value = m.ma_thuoc;
    const codeEl = document.getElementById("pmed-code");
    if (codeEl) codeEl.value = m.ma_thuoc;
    document.getElementById("pmed-name").value = m.ten_thuoc || "";
    document.getElementById("pmed-active").value = m.hoat_chat || "";
    document.getElementById("pmed-unit").value = m.don_vi_tinh || "Viên";
    document.getElementById("pmed-price").value = m.don_gia_thuoc || 0;
    document.getElementById("pmed-stock").value = m.so_luong_ton_kho || 0;
}

function resetPharmacistMedForm() {
    document.getElementById("pharm-med-form").reset();
    document.getElementById("pmed-id").value = "";
}

async function submitSavePharmacistMedicine(event) {
    event.preventDefault();
    const codeVal = document.getElementById("pmed-code")?.value.trim() || "";
    const hiddenId = document.getElementById("pmed-id")?.value.trim() || "";

    const payload = {
        ma_thuoc: hiddenId || codeVal || null,
        ten_thuoc: document.getElementById("pmed-name").value.trim(),
        hoat_chat: document.getElementById("pmed-active").value.trim(),
        don_vi_tinh: document.getElementById("pmed-unit").value.trim(),
        don_gia_thuoc: document.getElementById("pmed-price").value,
        so_luong_ton_kho: document.getElementById("pmed-stock").value
    };

    try {
        const res = await fetch(`${PHARMACIST_API_BASE}/save-medicine`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showPharmacistNoticeModal("Lỗi Lưu Kho Thuốc", data.message || "Không thể lưu thông tin thuốc!", true);
            return;
        }
        resetPharmacistMedForm();
        await loadPharmacistDashboard();
        showPharmacistNoticeModal("Đã Cập Nhật Kho Thuốc", data.message);
    } catch (e) {
        showPharmacistNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel!", true);
    }
}

function quickAddMedicineStock(maThuoc, tenThuoc) {
    ensureQuickStockModalDOM();
    pendingStockMed = { ma_thuoc: maThuoc, ten_thuoc: tenThuoc };
    document.getElementById("qsm-med-label").textContent = `Thuốc: ${tenThuoc} (#${maThuoc})`;
    document.getElementById("qsm-qty-input").value = "100";

    const modal = document.getElementById("quick-stock-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

async function confirmQuickStockSubmit() {
    if (!pendingStockMed) return;
    const qty = parseInt(document.getElementById("qsm-qty-input").value || "0", 10);
    if (isNaN(qty) || qty <= 0) {
        showPharmacistNoticeModal("Số Lượng Không Hợp Lệ", "Số lượng nhập kho phải lớn hơn 0!", true);
        return;
    }

    const targetMed = pendingStockMed;
    closeQuickStockModal();

    try {
        const res = await fetch(`${PHARMACIST_API_BASE}/save-medicine`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                action: "add_stock",
                ma_thuoc: targetMed.ma_thuoc,
                so_luong_nhap: qty
            })
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showPharmacistNoticeModal("Lỗi Nhập Kho", data.message || "Không thể nhập thêm tồn kho!", true);
            return;
        }
        await loadPharmacistDashboard();
        showPharmacistNoticeModal("Đã Nhập Bổ Sung Tồn Kho", data.message);
    } catch (e) {
        showPharmacistNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel!", true);
    }
}

// =========================================================================
// SỔ NHẬT KÝ CẤP PHÁT (KỲ THỐNG KÊ + 10 DÒNG/TRANG + XUẤT EXCEL & PDF)
// =========================================================================
function ensureHistoryExportControlsDOM() {
    const searchInput = document.getElementById("pharm-history-search");
    if (searchInput && searchInput.parentElement) {
        const toolbar = searchInput.parentElement;
        toolbar.classList.add("flex-wrap");

        // Bỏ ô chọn ngày cũ (đã thay bằng thanh Kỳ thống kê đồng bộ như Kế toán)
        document.getElementById("pharm-history-date-filter")?.remove();
        document.getElementById("btn-export-dispensed-file")?.remove();

        if (!document.getElementById("pharm-history-status-filter")) {
            const statusSel = document.createElement("select");
            statusSel.id = "pharm-history-status-filter";
            statusSel.className = "h-10 px-3 rounded-xl border-slate-300 bg-white text-xs font-bold text-slate-700";
            statusSel.onchange = () => renderPharmacistHistoryTable(true);
            statusSel.innerHTML = `
                <option value="ALL">-- Tất cả trạng thái --</option>
                <option value="DaCapThuoc">Chỉ đơn Đã cấp thuốc</option>
                <option value="ChoCapThuoc">Chỉ đơn Chờ cấp</option>
            `;
            toolbar.insertBefore(statusSel, searchInput);
        }

        // Chuyển nút xuất CSV gốc thành nút Xuất Báo Cáo (Excel / PDF)
        const legacyCsvBtn = toolbar.querySelector('button[onclick*="exportPrescriptionsCsv"]');
        if (legacyCsvBtn) {
            legacyCsvBtn.onclick = openDispensedMedicinesReportModal;
            legacyCsvBtn.className = "px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs inline-flex items-center gap-1.5 shadow-sm transition whitespace-nowrap";
            legacyCsvBtn.innerHTML = `
                <span class="material-symbols-outlined text-base">download</span>
                <span>Xuất Báo Cáo Thuốc Đã Cấp (Excel / PDF)</span>
            `;
        } else if (!document.getElementById("btn-export-dispensed-excel-pdf")) {
            const btn = document.createElement("button");
            btn.id = "btn-export-dispensed-excel-pdf";
            btn.type = "button";
            btn.onclick = openDispensedMedicinesReportModal;
            btn.className = "px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs inline-flex items-center gap-1.5 shadow-sm transition whitespace-nowrap";
            btn.innerHTML = `
                <span class="material-symbols-outlined text-base">download</span>
                <span>Xuất Báo Cáo Thuốc Đã Cấp (Excel / PDF)</span>
            `;
            toolbar.appendChild(btn);
        }
    }

    // Chèn thanh Kỳ Thống Kê (Theo ngày / tuần / tháng / năm) & 3 thẻ tổng hợp ngay trên bảng Lịch sử
    const tbody = document.getElementById("pharm-history-tbody");
    const tableWrap = tbody ? (tbody.closest(".overflow-x-auto") || tbody.closest("table")) : null;
    if (!tableWrap || !tableWrap.parentElement || document.getElementById("pharm-history-period-box")) return;

    const today = new Date();
    const todayYmd = formatYmdPharm(today);
    const currentMonth = todayYmd.substring(0, 7);
    const currentYear = today.getFullYear();

    const periodContainer = document.createElement("div");
    periodContainer.id = "pharm-history-period-box";
    periodContainer.className = "space-y-3.5 mb-4";
    periodContainer.innerHTML = `
        <div class="p-3.5 rounded-xl bg-teal-50/70 border border-teal-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div class="flex flex-wrap items-center gap-2.5">
                <span class="font-extrabold text-teal-950 uppercase flex items-center gap-1.5">
                    <span class="material-symbols-outlined text-base text-teal-700">calendar_month</span>
                    <span>Kỳ thống kê:</span>
                </span>
                <select id="pharm-history-period-type" onchange="onPharmHistoryPeriodTypeChange()"
                        class="h-9 px-3 rounded-lg border-teal-300 bg-white text-xs font-bold text-teal-800">
                    <option value="ALL">Tất cả thời gian</option>
                    <option value="DAY">Theo ngày</option>
                    <option value="WEEK">Theo tuần</option>
                    <option value="MONTH">Theo tháng</option>
                    <option value="YEAR">Theo năm</option>
                </select>

                <div id="pharm-history-day-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn ngày:</span>
                    <input id="pharm-history-day-val" type="date" value="${todayYmd}" onchange="renderPharmacistHistoryTable(true)"
                           class="h-9 px-2.5 rounded-lg border-teal-300 bg-white text-xs font-semibold text-slate-800"/>
                </div>

                <div id="pharm-history-week-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn ngày trong tuần:</span>
                    <input id="pharm-history-week-date" type="date" value="${todayYmd}" onchange="renderPharmacistHistoryTable(true)"
                           class="h-9 px-2.5 rounded-lg border-teal-300 bg-white text-xs font-semibold text-slate-800"/>
                </div>

                <div id="pharm-history-month-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn tháng:</span>
                    <input id="pharm-history-month-val" type="month" value="${currentMonth}" onchange="renderPharmacistHistoryTable(true)"
                           class="h-9 px-2.5 rounded-lg border-teal-300 bg-white text-xs font-semibold text-slate-800"/>
                </div>

                <div id="pharm-history-year-wrap" class="hidden flex items-center gap-2">
                    <span class="text-slate-600 font-semibold">Chọn năm:</span>
                    <select id="pharm-history-year-val" onchange="renderPharmacistHistoryTable(true)"
                            class="h-9 px-3 rounded-lg border-teal-300 bg-white text-xs font-bold text-slate-800">
                        <option value="${currentYear}">Năm ${currentYear}</option>
                    </select>
                </div>

                <button type="button" onclick="setPharmHistoryToday()"
                        class="h-9 px-3 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs inline-flex items-center gap-1 transition">
                    <span class="material-symbols-outlined text-sm">today</span>
                    <span>Hôm nay</span>
                </button>

                <button type="button" onclick="resetPharmHistoryFilters()"
                        class="h-9 px-3 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 font-bold text-xs inline-flex items-center gap-1 transition">
                    <span class="material-symbols-outlined text-sm">filter_alt_off</span>
                    <span>Đặt lại</span>
                </button>
            </div>

            <span id="pharm-history-period-badge" class="px-3 py-1 rounded-full bg-white border border-teal-200 text-teal-800 font-bold text-[11px]">
                Kỳ đang xem: Tất cả thời gian
            </span>
        </div>

        <div id="pharm-history-live-cards" class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs"></div>
    `;
    tableWrap.parentElement.insertBefore(periodContainer, tableWrap);
}

function populatePharmHistoryYearOptions() {
    const yearSelect = document.getElementById("pharm-history-year-val");
    if (!yearSelect) return;

    const prevVal = yearSelect.value;
    const years = new Set([new Date().getFullYear()]);

    (cachedPharmacistData?.prescriptions || []).forEach(p => {
        const y = Number(extractDispensedDateYmd(p).substring(0, 4));
        if (y >= 2020 && y <= 2100) years.add(y);
    });

    const sortedYears = Array.from(years).sort((a, b) => b - a);
    yearSelect.innerHTML = sortedYears.map(y => `<option value="${y}">Năm ${y}</option>`).join("");

    if (prevVal && sortedYears.includes(Number(prevVal))) {
        yearSelect.value = prevVal;
    }
}

function onPharmHistoryPeriodTypeChange() {
    const type = document.getElementById("pharm-history-period-type")?.value || "ALL";
    document.getElementById("pharm-history-day-wrap")?.classList.toggle("hidden", type !== "DAY");
    document.getElementById("pharm-history-week-wrap")?.classList.toggle("hidden", type !== "WEEK");
    document.getElementById("pharm-history-month-wrap")?.classList.toggle("hidden", type !== "MONTH");
    document.getElementById("pharm-history-year-wrap")?.classList.toggle("hidden", type !== "YEAR");
    renderPharmacistHistoryTable(true);
}

function setPharmHistoryToday() {
    const pType = document.getElementById("pharm-history-period-type");
    const dayInput = document.getElementById("pharm-history-day-val");
    if (pType) pType.value = "DAY";
    if (dayInput) dayInput.value = formatYmdPharm(new Date());
    onPharmHistoryPeriodTypeChange();
}

function resetPharmHistoryFilters() {
    const kwEl = document.getElementById("pharm-history-search");
    const stEl = document.getElementById("pharm-history-status-filter");
    const pType = document.getElementById("pharm-history-period-type");
    if (kwEl) kwEl.value = "";
    if (stEl) stEl.value = "ALL";
    if (pType) pType.value = "ALL";
    onPharmHistoryPeriodTypeChange();
}

function getFilteredHistoryPrescriptions(onlyDispensed = false) {
    if (!cachedPharmacistData) return [];
    const keyword = (document.getElementById("pharm-history-search")?.value || "").toLowerCase().trim();
    const statusFilter = onlyDispensed
        ? "DaCapThuoc"
        : (document.getElementById("pharm-history-status-filter")?.value || "ALL");
    const period = getActiveHistoryPeriodFilter();

    return (cachedPharmacistData.prescriptions || []).filter(p => {
        if (statusFilter === "DaCapThuoc" && p.trang_thai_cap_thuoc !== "DaCapThuoc") return false;
        if (statusFilter === "ChoCapThuoc" && p.trang_thai_cap_thuoc === "DaCapThuoc") return false;

        if (!isYmdInPharmPeriod(extractDispensedDateYmd(p), period)) return false;

        if (!keyword) return true;
        const itemsText = (p.items || []).map(i => `${i.ten_thuoc || ""} ${i.ma_thuoc || ""}`).join(" ").toLowerCase();
        return (p.ten_benh_nhan || "").toLowerCase().includes(keyword) ||
               String(p.ma_don_thuoc || "").toLowerCase().includes(keyword) ||
               String(p.ma_ho_so_kham || "").toLowerCase().includes(keyword) ||
               (p.ket_luan_chan_doan || "").toLowerCase().includes(keyword) ||
               itemsText.includes(keyword);
    });
}

function goToPharmacistHistoryPage(page) {
    pharmHistoryCurrentPage = Math.max(1, page);
    renderPharmacistHistoryTable(false);
}

function formatPrescriptionItemsSummaryText(items) {
    return (items || []).map(i => {
        const tag = isOutOfStockPrescriptionItem(i) ? " [Mua ngoài - 0đ]" : "";
        return `${i.ten_thuoc || i.ma_thuoc} (${i.so_luong} ${i.don_vi_tinh || "Viên"})${tag}`;
    }).join(", ");
}

function renderPharmacistHistoryTable(resetPage = true) {
    if (!cachedPharmacistData) return;
    ensureHistoryExportControlsDOM();

    const tbody = document.getElementById("pharm-history-tbody");
    if (!tbody) return;

    if (resetPage) pharmHistoryCurrentPage = 1;

    const period = getActiveHistoryPeriodFilter();
    const periodBadge = document.getElementById("pharm-history-period-badge");
    if (periodBadge) {
        periodBadge.textContent = `Kỳ đang xem: ${period.label}`;
    }

    const reportStats = calculateDispensedMedicinesReportData();
    const pendingInPeriod = (cachedPharmacistData.prescriptions || []).filter(
        p => p.trang_thai_cap_thuoc !== "DaCapThuoc" && isYmdInPharmPeriod(extractDispensedDateYmd(p), period)
    ).length;

    const liveCards = document.getElementById("pharm-history-live-cards");
    if (liveCards) {
        liveCards.innerHTML = `
            <div class="p-3.5 rounded-xl bg-emerald-50/75 border border-emerald-200 flex items-center justify-between gap-2">
                <div>
                    <div class="text-[11px] font-extrabold text-emerald-900 uppercase">Đơn Đã Cấp Phát Trong Kỳ</div>
                    <div class="text-lg font-heading font-extrabold text-emerald-700 mt-0.5">${reportStats.totalOrders} đơn</div>
                </div>
                <span class="px-2.5 py-1 rounded-full bg-white border border-emerald-200 text-emerald-800 font-bold text-[10.5px]">
                    Chờ cấp: ${pendingInPeriod} đơn
                </span>
            </div>

            <div class="p-3.5 rounded-xl bg-sky-50/75 border border-sky-200 flex items-center justify-between gap-2">
                <div>
                    <div class="text-[11px] font-extrabold text-sky-900 uppercase">Tổng SL Thuốc Xuất Kho</div>
                    <div class="text-lg font-heading font-extrabold text-sky-700 mt-0.5">${reportStats.totalUnits.toLocaleString("vi-VN")} đơn vị</div>
                </div>
                <span class="px-2.5 py-1 rounded-full bg-white border border-sky-200 text-sky-800 font-bold text-[10.5px]">
                    ${reportStats.totalDistinctMeds} loại thuốc
                </span>
            </div>

            <div class="p-3.5 rounded-xl bg-teal-50/75 border border-teal-200 flex items-center justify-between gap-2">
                <div>
                    <div class="text-[11px] font-extrabold text-teal-950 uppercase">Tổng Giá Trị Thuốc Kho</div>
                    <div class="text-lg font-heading font-extrabold text-teal-700 mt-0.5">${formatPharmVnd(reportStats.totalAmount)}</div>
                </div>
                <span class="px-2.5 py-1 rounded-full bg-white border border-teal-200 text-teal-800 font-bold text-[10.5px]">
                    Không gồm thuốc 0đ
                </span>
            </div>
        `;
    }

    const list = getFilteredHistoryPrescriptions(false);

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400">Không có đơn thuốc nào khớp với kỳ thống kê và bộ lọc hiện tại.</td></tr>`;
        renderPharmacistPagination(
            "pharm-history-tbody",
            "pharm-history-pagination",
            0,
            1,
            PHARMACIST_PAGE_SIZE,
            "goToPharmacistHistoryPage",
            "đơn thuốc"
        );
        return;
    }

    const totalPages = Math.max(1, Math.ceil(list.length / PHARMACIST_PAGE_SIZE));
    if (pharmHistoryCurrentPage > totalPages) pharmHistoryCurrentPage = totalPages;
    const startIdx = (pharmHistoryCurrentPage - 1) * PHARMACIST_PAGE_SIZE;
    const pageRows = list.slice(startIdx, startIdx + PHARMACIST_PAGE_SIZE);

    tbody.innerHTML = pageRows.map(p => {
        const isDispensed = p.trang_thai_cap_thuoc === "DaCapThuoc";
        const outsideStats = getPrescriptionOutsideStats(p);
        const itemsSummaryHtml = (p.items || []).map(i => {
            const buyOutside = isOutOfStockPrescriptionItem(i);
            const label = `${escapePharmHtml(i.ten_thuoc || i.ma_thuoc)} (${i.so_luong} ${escapePharmHtml(i.don_vi_tinh || "Viên")})`;
            return buyOutside
                ? `<span class="text-amber-800 font-semibold">${label} [Mua ngoài - 0đ]</span>`
                : label;
        }).join(", ");

        return `
            <tr class="hover:bg-slate-50">
                <td class="p-3.5 font-bold text-teal-700">
                    Đơn #${p.ma_don_thuoc}<br/>
                    <span class="text-[11px] text-slate-500 font-normal">Hồ sơ #${p.ma_ho_so_kham}</span>
                </td>
                <td class="p-3.5 font-bold text-slate-900">
                    ${p.ten_benh_nhan || "-"} (Mã BN: #${p.ma_benh_nhan})<br/>
                    <span class="text-[11px] text-emerald-700 font-semibold">VNeID: ${p.vneid || "-"} • BHYT: ${p.so_the_bhyt || "Không có"}</span>
                </td>
                <td class="p-3.5 max-w-xs">${escapePharmHtml(p.ket_luan_chan_doan || "-")}</td>
                <td class="p-3.5 font-semibold">${escapePharmHtml(p.ten_bac_si || "-")}</td>
                <td class="p-3.5 max-w-xs text-slate-700">
                    ${itemsSummaryHtml || "-"}
                    ${outsideStats.hasOutside ? `
                        <div class="mt-1">
                            <span class="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                                Có ${outsideStats.outsideCount} thuốc hết kho mua ngoài
                            </span>
                        </div>
                    ` : ""}
                </td>
                <td class="p-3.5 text-slate-500">${p.thoi_gian_cap_thuoc || p.thoi_gian_ke_don || "-"}</td>
                <td class="p-3.5">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold inline-block whitespace-nowrap ${isDispensed ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">
                            ${isDispensed ? 'Đã cấp thuốc' : 'Chờ cấp'}
                        </span>
                        ${isDispensed ? `
                            <button type="button" onclick="exportSingleDispensedSlipExcel('${p.ma_don_thuoc}')"
                                    class="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-600 text-emerald-800 hover:text-white border border-emerald-200 font-bold text-[10.5px] inline-flex items-center gap-0.5 transition whitespace-nowrap"
                                    title="Xuất phiếu cấp phát thuốc ra Excel (.xls)">
                                <span class="material-symbols-outlined text-xs">table_view</span>
                                <span>Excel</span>
                            </button>
                            <button type="button" onclick="printSingleDispensedSlipPdf('${p.ma_don_thuoc}')"
                                    class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 font-bold text-[10.5px] inline-flex items-center gap-0.5 transition whitespace-nowrap"
                                    title="Xuất phiếu cấp phát thuốc ra PDF">
                                <span class="material-symbols-outlined text-xs">picture_as_pdf</span>
                                <span>PDF</span>
                            </button>
                        ` : ""}
                    </div>
                </td>
            </tr>
        `;
    }).join("");

    renderPharmacistPagination(
        "pharm-history-tbody",
        "pharm-history-pagination",
        list.length,
        pharmHistoryCurrentPage,
        PHARMACIST_PAGE_SIZE,
        "goToPharmacistHistoryPage",
        "đơn thuốc"
    );
}

/**
 * Tổng hợp thống kê chi tiết thuốc đã xuất kho theo Kỳ thống kê (Chỉ lấy đơn DaCapThuoc, loại trừ thuốc mua ngoài 0đ)
 */
function calculateDispensedMedicinesReportData() {
    const dispensedOrders = getFilteredHistoryPrescriptions(true);
    const medCatalogById = {};
    (cachedPharmacistData?.medicines || []).forEach(m => {
        medCatalogById[String(m.ma_thuoc)] = m;
    });

    const summaryMap = new Map();
    let totalUnits = 0;
    let totalAmount = 0;

    const orderRows = dispensedOrders.map(p => {
        const items = p.items || [];
        let orderTotal = 0;
        let orderUnits = 0;

        items.forEach(it => {
            if (isOutOfStockPrescriptionItem(it)) {
                return;
            }
            const key = String(it.ma_thuoc || it.ten_thuoc || "");
            const qty = Number(it.so_luong || 0);
            const price = getMedicineUnitPrice(it);
            const lineTotal = qty * price;
            const cat = medCatalogById[key];

            orderTotal += lineTotal;
            orderUnits += qty;
            totalUnits += qty;
            totalAmount += lineTotal;

            if (!summaryMap.has(key)) {
                summaryMap.set(key, {
                    ma_thuoc: it.ma_thuoc || "-",
                    ten_thuoc: it.ten_thuoc || cat?.ten_thuoc || "-",
                    hoat_chat: it.hoat_chat || cat?.hoat_chat || "-",
                    don_vi_tinh: it.don_vi_tinh || cat?.don_vi_tinh || "Viên",
                    don_gia: price,
                    tong_so_luong: 0,
                    so_luot_cap: 0,
                    thanh_tien: 0,
                    ton_kho: cat ? Number(cat.so_luong_ton_kho || 0) : (it.so_luong_ton_kho ?? "-")
                });
            }
            const agg = summaryMap.get(key);
            agg.tong_so_luong += qty;
            agg.so_luot_cap += 1;
            agg.thanh_tien += lineTotal;
        });

        return {
            ...p,
            items_summary: formatPrescriptionItemsSummaryText(items).replace(/,\s*/g, "; "),
            order_units: orderUnits,
            order_total: orderTotal
        };
    });

    const medicineSummary = Array.from(summaryMap.values()).sort((a, b) => b.tong_so_luong - a.tong_so_luong);

    return {
        period: getActiveHistoryPeriodFilter(),
        dispensedOrders: orderRows,
        medicineSummary,
        totalOrders: orderRows.length,
        totalDistinctMeds: medicineSummary.length,
        totalUnits,
        totalAmount
    };
}

function buildDispensedReportHtmlContent(report, reporterName, nowStr, filterNote) {
    const summaryRowsHtml = report.medicineSummary.length === 0
        ? `<tr><td colspan="10" style="text-align:center; padding:10px; border:1px solid #cbd5e1; color:#64748b; font-style:italic;">Không có thuốc xuất từ kho BHYT trong kỳ thống kê này (các đơn chỉ gồm thuốc mua ngoài 0đ).</td></tr>`
        : report.medicineSummary.map((m, idx) => `
            <tr>
                <td style="text-align:center; padding:6px; border:1px solid #cbd5e1;">${idx + 1}</td>
                <td style="font-weight:bold; color:#0f766e; padding:6px; border:1px solid #cbd5e1;">#${escapePharmHtml(m.ma_thuoc)}</td>
                <td style="font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(m.ten_thuoc)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; color:#475569;">${escapePharmHtml(m.hoat_chat)}</td>
                <td style="text-align:center; padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(m.don_vi_tinh)}</td>
                <td style="text-align:center; padding:6px; border:1px solid #cbd5e1;">${m.so_luot_cap} đơn</td>
                <td style="text-align:right; font-weight:bold; color:#0f766e; padding:6px; border:1px solid #cbd5e1;">${m.tong_so_luong.toLocaleString("vi-VN")}</td>
                <td style="text-align:right; padding:6px; border:1px solid #cbd5e1;">${m.don_gia.toLocaleString("vi-VN")}</td>
                <td style="text-align:right; font-weight:bold; color:#047857; padding:6px; border:1px solid #cbd5e1;">${m.thanh_tien.toLocaleString("vi-VN")}</td>
                <td style="text-align:right; padding:6px; border:1px solid #cbd5e1; font-weight:bold; color:${Number(m.ton_kho) < 50 ? '#dc2626' : '#334155'};">${m.ton_kho}</td>
            </tr>
        `).join("");

    const orderRowsHtml = report.dispensedOrders.map((p, idx) => `
        <tr>
            <td style="text-align:center; padding:6px; border:1px solid #cbd5e1;">${idx + 1}</td>
            <td style="font-weight:bold; color:#0f766e; padding:6px; border:1px solid #cbd5e1;">#${escapePharmHtml(p.ma_don_thuoc)}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">#${escapePharmHtml(p.ma_ho_so_kham || "-")}</td>
            <td style="font-weight:bold; padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(p.ten_benh_nhan || "-")} (#${escapePharmHtml(p.ma_benh_nhan || "-")})</td>
            <td style="mso-number-format:'\\@'; font-family:monospace; padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(p.vneid || "-")}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(p.so_the_bhyt || "Không có")}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(p.ten_bac_si || "-")}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(p.items_summary || "-")}</td>
            <td style="text-align:right; font-weight:bold; color:#047857; padding:6px; border:1px solid #cbd5e1;">${p.order_total.toLocaleString("vi-VN")}</td>
            <td style="padding:6px; border:1px solid #cbd5e1;">${escapePharmHtml(p.thoi_gian_cap_thuoc || "-")}</td>
        </tr>
    `).join("");

    return `
        <div style="font-family: Arial, sans-serif; color: #0f172a;">
            <table style="width:100%; border-collapse:collapse; margin-bottom:10px;">
                <tr>
                    <td colspan="5" style="font-weight:bold; font-size:13px; color:#0f766e;">
                        SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG<br/>
                        TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU<br/>
                        <span style="font-weight:normal; font-size:11px; color:#475569;">Khoa Dược - Quầy Cấp Phát Thuốc BHYT (P105) • ĐT: (0236) 3822 292</span>
                    </td>
                    <td colspan="5" style="text-align:right; font-size:11px; color:#334155;">
                        <b>Mẫu số: BC-DUOC01/TTYT-HC</b><br/>
                        Kỳ thống kê: <b>${escapePharmHtml(report.period.label)}</b><br/>
                        Thời gian xuất báo cáo: <b>${escapePharmHtml(nowStr)}</b><br/>
                        Người lập báo cáo: <b>${escapePharmHtml(reporterName)}</b>
                    </td>
                </tr>
            </table>

            <div style="text-align:center; margin: 10px 0 16px;">
                <h2 style="margin:0; font-size:18px; font-weight:800; color:#0f172a; text-transform:uppercase;">
                    BÁO CÁO THỐNG KÊ THUỐC ĐÃ CẤP PHÁT NGOẠI TRÚ BHYT
                </h2>
                <p style="margin:4px 0 0; font-size:12px; color:#0f766e; font-weight:bold;">
                    Phạm vi: ${escapePharmHtml(filterNote)} • Tổng đơn đã cấp: ${report.totalOrders} đơn • Tổng SL xuất kho: ${report.totalUnits.toLocaleString("vi-VN")} đơn vị • Tổng giá trị: ${report.totalAmount.toLocaleString("vi-VN")}đ
                </p>
            </div>

            <h3 style="font-size:13px; font-weight:bold; color:#0f766e; text-transform:uppercase; margin: 12px 0 6px;">
                I. BẢNG TỔNG HỢP SỐ LƯỢNG TỪNG LOẠI THUỐC ĐÃ XUẤT KHO (${report.totalDistinctMeds} LOẠI THUỐC)
            </h3>
            <table style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:16px;">
                <thead>
                    <tr style="background:#0d9488; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #0f766e;">STT</th>
                        <th style="padding:7px; border:1px solid #0f766e;">Mã Thuốc</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:left;">Tên Thuốc & Hàm Lượng</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:left;">Hoạt Chất</th>
                        <th style="padding:7px; border:1px solid #0f766e;">ĐVT</th>
                        <th style="padding:7px; border:1px solid #0f766e;">Số Đơn</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:right;">SL Xuất Kho</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:right;">Đơn Giá (đ)</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:right;">Thành Tiền (đ)</th>
                        <th style="padding:7px; border:1px solid #0f766e; text-align:right;">Tồn Kho</th>
                    </tr>
                </thead>
                <tbody>
                    ${summaryRowsHtml}
                    <tr style="background:#ccfbf1; font-weight:bold; font-size:12px;">
                        <td colspan="6" style="padding:8px; border:1px solid #0d9488; text-align:right; color:#115e59;">TỔNG CỘNG THUỐC ĐÃ XUẤT KHO:</td>
                        <td style="padding:8px; border:1px solid #0d9488; text-align:right; color:#0f766e;">${report.totalUnits.toLocaleString("vi-VN")}</td>
                        <td style="padding:8px; border:1px solid #0d9488;"></td>
                        <td style="padding:8px; border:1px solid #0d9488; text-align:right; color:#047857;">${report.totalAmount.toLocaleString("vi-VN")}đ</td>
                        <td style="padding:8px; border:1px solid #0d9488;"></td>
                    </tr>
                </tbody>
            </table>

            <h3 style="font-size:13px; font-weight:bold; color:#047857; text-transform:uppercase; margin: 14px 0 6px;">
                II. DANH SÁCH CHI TIẾT CÁC ĐƠN THUỐC ĐÃ CẤP PHÁT (${report.totalOrders} ĐƠN)
            </h3>
            <table style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:18px;">
                <thead>
                    <tr style="background:#059669; color:#ffffff; font-weight:bold;">
                        <th style="padding:6px; border:1px solid #047857;">STT</th>
                        <th style="padding:6px; border:1px solid #047857;">Mã Đơn</th>
                        <th style="padding:6px; border:1px solid #047857;">Hồ Sơ</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:left;">Bệnh Nhân</th>
                        <th style="padding:6px; border:1px solid #047857;">VNeID</th>
                        <th style="padding:6px; border:1px solid #047857;">Thẻ BHYT</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:left;">Bác Sĩ Kê</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:left;">Chi Tiết Thuốc Trong Đơn</th>
                        <th style="padding:6px; border:1px solid #047857; text-align:right;">Tiền Thuốc Kho (đ)</th>
                        <th style="padding:6px; border:1px solid #047857;">Thời Gian Cấp</th>
                    </tr>
                </thead>
                <tbody>
                    ${orderRowsHtml}
                    <tr style="background:#d1fae5; font-weight:bold; font-size:12px;">
                        <td colspan="8" style="padding:8px; border:1px solid #059669; text-align:right; color:#065f46;">TỔNG GIÁ TRỊ (${report.totalOrders} ĐƠN ĐÃ CẤP):</td>
                        <td style="padding:8px; border:1px solid #059669; text-align:right; color:#047857;">${report.totalAmount.toLocaleString("vi-VN")}đ</td>
                        <td style="padding:8px; border:1px solid #059669;">Đã cấp phát</td>
                    </tr>
                </tbody>
            </table>

            <table style="width:100%; border-collapse:collapse; margin-top:16px; font-size:12px;">
                <tr>
                    <td colspan="5" style="text-align:center; padding:10px;">
                        <b>DƯỢC SĨ LẬP BÁO CÁO (QUẦY P105)</b><br/>
                        <span style="font-size:11px; color:#64748b; font-style:italic;">(Ký và ghi rõ họ tên)</span><br/><br/><br/>
                        <b style="color:#0f766e;">${escapePharmHtml(reporterName)}</b>
                    </td>
                    <td colspan="5" style="text-align:center; padding:10px;">
                        <b>TRƯỞNG KHOA DƯỢC / BAN GIÁM ĐỐC</b><br/>
                        <span style="font-size:11px; color:#64748b; font-style:italic;">(Ký tên và đóng dấu xác nhận)</span><br/><br/><br/>
                        <b>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

function ensureDispensedReportModalDOM() {
    if (document.getElementById("dispensed-medicines-report-modal")) return;

    const modal = document.createElement("div");
    modal.id = "dispensed-medicines-report-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/65 backdrop-blur-sm hidden items-center justify-center p-4 overflow-y-auto";
    modal.addEventListener("click", (e) => {
        if (e.target === modal) closeDispensedMedicinesReportModal();
    });

    modal.innerHTML = `
        <div class="bg-white rounded-3xl max-w-6xl w-full overflow-hidden shadow-2xl border-2 border-teal-600 my-auto animate-[fadeIn_0.18s_ease-out]">
            <div class="bg-gradient-to-r from-teal-800 via-teal-700 to-emerald-700 text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-3">
                    <span class="material-symbols-outlined text-3xl">inventory_2</span>
                    <div>
                        <h3 class="font-heading font-extrabold text-base sm:text-lg uppercase tracking-wide">
                            Xuất Báo Cáo Thuốc Đã Cấp Phát (Quầy Dược P105)
                        </h3>
                        <p class="text-[11px] text-teal-100">
                            Tổng hợp theo Kỳ thống kê đang chọn • Hỗ trợ xuất Excel (.xls) & PDF
                        </p>
                    </div>
                </div>
                <button type="button" onclick="closeDispensedMedicinesReportModal()"
                        class="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
            </div>

            <div id="dispensed-report-preview-body" class="p-6 space-y-5 text-xs text-slate-800 bg-white max-h-[72vh] overflow-y-auto"></div>

            <div class="px-6 py-4 bg-slate-100 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <button type="button" onclick="closeDispensedMedicinesReportModal()"
                        class="px-4 py-2.5 rounded-xl bg-white hover:bg-slate-200 text-slate-700 border border-slate-300 font-bold text-xs transition">
                    Đóng lại
                </button>

                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="downloadDispensedMedicinesExcel()"
                            class="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs inline-flex items-center gap-1.5 shadow-md transition">
                        <span class="material-symbols-outlined text-base">table_view</span>
                        <span>Xuất Excel (.xls)</span>
                    </button>
                    <button type="button" onclick="printDispensedMedicinesReport()"
                            class="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs inline-flex items-center gap-1.5 shadow-md transition">
                        <span class="material-symbols-outlined text-base">picture_as_pdf</span>
                        <span>Xuất PDF / In Báo Cáo</span>
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function closeDispensedMedicinesReportModal() {
    const modal = document.getElementById("dispensed-medicines-report-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

function openDispensedMedicinesReportModal() {
    if (!cachedPharmacistData) return;
    ensureDispensedReportModalDOM();

    const report = calculateDispensedMedicinesReportData();
    if (report.totalOrders === 0) {
        showPharmacistNoticeModal(
            "Chưa Có Đơn Thuốc Đã Cấp Phát",
            `Không tìm thấy đơn thuốc nào ở trạng thái <b>Đã cấp thuốc</b> trong kỳ <b>${escapePharmHtml(report.period.label)}</b>!`,
            true
        );
        return;
    }

    const user = getCurrentUser();
    const reporterName = (user && user.ho_ten) ? user.ho_ten : "DS. Trần Quốc Bảo";
    const nowStr = new Date().toLocaleString("vi-VN");
    const kwFilter = (document.getElementById("pharm-history-search")?.value || "").trim();
    const filterNote = [
        report.period.label,
        kwFilter ? `Từ khóa "${kwFilter}"` : null
    ].filter(Boolean).join(" • ");

    const body = document.getElementById("dispensed-report-preview-body");
    if (body) {
        body.innerHTML = buildDispensedReportHtmlContent(report, reporterName, nowStr, filterNote);
    }

    const modal = document.getElementById("dispensed-medicines-report-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function downloadDispensedMedicinesExcel() {
    const area = document.getElementById("dispensed-report-preview-body");
    if (!area || !area.innerHTML.trim()) return;

    const period = getActiveHistoryPeriodFilter();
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
                            <x:Name>Thuoc_Da_Cap_Phat</x:Name>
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
        <body>${area.innerHTML}</body>
        </html>
    `;

    const blob = new Blob(["\uFEFF" + excelDoc], { type: "application/vnd.ms-excel;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Bao_Cao_Thuoc_Da_Cap_Phat_${period.fileTag}.xls`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function printDispensedMedicinesReport() {
    const area = document.getElementById("dispensed-report-preview-body");
    if (!area) return;

    const period = getActiveHistoryPeriodFilter();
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
            <title>Bao_Cao_Thuoc_Da_Cap_Phat_${period.fileTag} - TTYT Phường Hải Châu</title>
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
                    <b>Xuất PDF Báo Cáo Thuốc Đã Cấp Phát (${escapePharmHtml(period.label)})</b> —
                    Trong hộp thoại in, chọn máy in đích <b>"Lưu dưới dạng PDF / Save as PDF"</b>.
                </div>
                <button type="button" onclick="window.print()">Lưu PDF / In ngay</button>
            </div>
            ${area.innerHTML}
            <script>
                window.onload = function() {
                    setTimeout(function() { window.print(); }, 300);
                };
            </script>
        </body>
        </html>
    `);
    printWin.document.close();
}

// Chuyển hướng nút CSV cũ trong HTML sang hộp thoại Báo cáo Excel / PDF
function exportPrescriptionsCsv() {
    openDispensedMedicinesReportModal();
}