const DOCTOR_API_BASE = "http://127.0.0.1:8000/api/doctor";

const DOCTOR_PAGE_SIZE = 10;

let cachedDoctorData = null;
let currentSelectedRecord = null;
let currentReadOnlyRecordId = null;
let selectedDoctorShiftId = null;
let doctorQueueFilter = "WAITING"; // 'WAITING', 'PROCESSING', 'DONE', 'ALL'
let doctorQueueCurrentPage = 1;
let doctorRecordsCurrentPage = 1;
let doctorModalCloseCallback = null;

function getCurrentUser() {
    try {
        const raw = localStorage.getItem("current_user");
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function normalizeDoctorPureName(rawName) {
    if (!rawName) return "";
    return String(rawName)
        .replace(/\(.*?\)/g, "")
        .replace(/^(BS\.CKI|BS\.CKII|ThS\.BS|TS\.BS|BS\.|ĐD\.|KTV\.|DS\.|KT\.)\s*/i, "")
        .trim()
        .toLowerCase();
}

function normalizeSearchText(str) {
    return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .toLowerCase()
        .trim();
}

function escapeDoctorHtml(str) {
    const div = document.createElement("div");
    div.textContent = String(str ?? "");
    return div.innerHTML;
}

function getInitials(name) {
    const clean = normalizeDoctorPureName(name);
    if (!clean) return "BS";
    const parts = clean.split(/\s+/);
    if (parts.length >= 2) {
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
    }
    return clean.substring(0, 2).toUpperCase();
}

function formatYmdDoctor(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function formatDmyFromYmdDoctor(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "-";
    const [y, m, d] = ymd.substring(0, 10).split("-");
    return `${d}/${m}/${y}`;
}

function getWeekRangeFromYmdDoctor(ymdStr) {
    const parts = (ymdStr && ymdStr.length >= 10)
        ? ymdStr.substring(0, 10).split("-").map(Number)
        : null;
    const base = parts ? new Date(parts[0], parts[1] - 1, parts[2]) : new Date();
    const day = base.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = new Date(base);
    monday.setDate(base.getDate() + diffToMonday);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    return {
        start: formatYmdDoctor(monday),
        end: formatYmdDoctor(sunday)
    };
}

function getDoctorShiftLabel(caTruc) {
    const code = caTruc === "Toi" ? "Chieu" : String(caTruc || "Sang");
    if (code === "Sang") return "Ca Sáng (07:00 - 11:30)";
    if (code === "Chieu") return "Ca Chiều (13:00 - 16:30)";
    if (code === "Dem") return "Ca Đêm (16:30 - 07:00)";
    return code;
}

function isPriorityRecord(rec) {
    if (!rec) return false;
    if (Boolean(rec.uu_tien)) return true;
    const text = String(rec.trieu_chung_lam_sang || "").toLowerCase();
    return text.includes("[ưu tiên") || text.includes("ưu tiên khám trước");
}

function isRecordBelongToLoggedDoctor(rec, user) {
    if (!user) return true;

    if (user.ma_nhan_vien && rec.ma_nhan_vien && String(user.ma_nhan_vien) === String(rec.ma_nhan_vien)) {
        return true;
    }
    if (user.ma_nguoi_dung && rec.ma_nguoi_dung_bs && String(user.ma_nguoi_dung) === String(rec.ma_nguoi_dung_bs)) {
        return true;
    }
    const userPureName = normalizeDoctorPureName(user.ho_ten);
    const recDocPureName = normalizeDoctorPureName(rec.ten_bac_si);
    if (userPureName && recDocPureName && (userPureName === recDocPureName || recDocPureName.includes(userPureName) || userPureName.includes(recDocPureName))) {
        return true;
    }

    return false;
}

function extractRecordDateYmd(rec) {
    const raw = rec.thoi_gian_tiep_nhan || rec.thoi_gian_do || rec.thoi_gian_hoan_tat || "";
    return String(raw).substring(0, 10);
}

/**
 * Kiểm tra 1 dòng thuốc đã lưu có phải thuốc hết kho (mua ngoài, 0đ) không
 */
function isSavedItemBuyOutside(item) {
    if (!item) return false;
    const zeroPrice = item.don_gia_luc_ke !== undefined && item.don_gia_luc_ke !== null && Number(item.don_gia_luc_ke) === 0;
    const hasTag = String(item.lieu_dung_huong_dan || "").toLowerCase().includes("mua ngoài");
    return zeroPrice || hasTag;
}

/**
 * Vẽ thanh phân trang dùng chung (10 dòng / trang) ngay dưới bảng
 */
function renderDoctorPagination(tbodyId, paginationId, totalItems, currentPage, pageSize, pageFnName) {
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
            Hiển thị <b class="text-slate-800">${startItem}–${endItem}</b> / <b class="text-slate-800">${totalItems}</b> dòng (Trang ${safePage}/${totalPages})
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

/**
 * Xác định chuyên khoa của Bác sĩ đang đăng nhập để lọc đúng danh mục CLS & Thuốc
 */
function resolveCurrentDoctorDept(rec = null) {
    const user = getCurrentUser();
    const maKhoa = (cachedDoctorData && cachedDoctorData.doctor_ma_khoa)
        || (user && user.ma_khoa)
        || (rec && rec.ma_khoa)
        || "";
    const tenKhoa = (cachedDoctorData && cachedDoctorData.doctor_ten_khoa)
        || (user && user.ten_khoa)
        || (rec && rec.ten_khoa)
        || "";
    return {
        maKhoa: String(maKhoa || "").trim(),
        tenKhoa: String(tenKhoa || "").trim()
    };
}

/**
 * Lấy danh mục thuốc đã lọc đúng theo chuyên khoa của Bác sĩ (từ bảng KHOA_THUOC)
 */
function getFilteredMedicineCatalog(rec = null) {
    const allMeds = (cachedDoctorData && cachedDoctorData.medicine_catalog) || [];
    const { maKhoa } = resolveCurrentDoctorDept(rec);
    const useMapping = Boolean(cachedDoctorData && cachedDoctorData.has_khoa_thuoc_mapping && maKhoa);

    if (!useMapping) return allMeds;
    return allMeds.filter(m =>
        Array.isArray(m.ma_khoa_ap_dung) &&
        m.ma_khoa_ap_dung.map(String).includes(maKhoa)
    );
}

function formatMedicineDisplayLabel(m, forceBuyOutside = false) {
    if (!m) return "";
    const outOfStock = forceBuyOutside || Number(m.so_luong_ton_kho || 0) <= 0;
    if (outOfStock) {
        return `${m.ten_thuoc} (${m.don_vi_tinh} • HẾT KHO - CẦN MUA NGOÀI • 0đ)`;
    }
    return `${m.ten_thuoc} (${m.don_vi_tinh} • ${Number(m.don_gia_thuoc || 0).toLocaleString("vi-VN")}đ • Tồn: ${m.so_luong_ton_kho ?? 0})`;
}

/**
 * Đếm số lượng dịch vụ CLS chưa có kết quả của 1 hồ sơ khám
 */
function getPendingClsOrders(rec) {
    if (!rec || !Array.isArray(rec.cls_orders)) return [];
    return rec.cls_orders.filter(
        c => c.trang_thai_thuc_hien !== "DaCoKetQua" || !c.ket_qua_cls || String(c.ket_qua_cls).trim() === ""
    );
}

function removeIcd10FieldFromDOM() {
    const icdInput = document.getElementById("exam-icd10");
    if (icdInput) {
        const icdCol = icdInput.parentElement;
        const rowGrid = icdCol ? icdCol.parentElement : null;
        if (icdCol) icdCol.remove();
        const symptomInput = document.getElementById("exam-clinical-symptoms");
        if (symptomInput && symptomInput.parentElement && rowGrid) {
            symptomInput.parentElement.className = "sm:col-span-12";
        }
    }
}

function removeAiConsultElementsFromDOM() {
    document.getElementById("top-nav-ai")?.remove();
    document.getElementById("doc-view-ai")?.remove();
    document.querySelectorAll('button[onclick*="openDoctorMenu(\'ai\')"], button[onclick*="openDoctorMenu(\\"ai\\")"], button[onclick*="switchDoctorView(\'ai\')"], button[onclick*="switchDoctorView(\\"ai\\")"]').forEach(el => el.remove());
}

document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("doc-calling-banner")?.remove();
    document.querySelectorAll('button[onclick*="reCallCurrentDoctorPatient"]').forEach(btn => btn.remove());
    removeAiConsultElementsFromDOM();
    removeIcd10FieldFromDOM();

    document.addEventListener("click", (e) => {
        if (!e.target.closest(".pres-med-picker")) {
            document.querySelectorAll(".pres-med-dropdown").forEach(dd => dd.classList.add("hidden"));
        }
    });

    const user = getCurrentUser();
    if (user) {
        const nameEl = document.getElementById("doc-sidebar-name");
        const dropNameEl = document.getElementById("doc-dropdown-name");
        const emailEl = document.getElementById("doc-sidebar-email");
        const initialsEl = document.getElementById("doc-sidebar-initials");
        const subEl = document.getElementById("doc-header-sub");
        const deptEl = document.getElementById("doc-dropdown-dept");
        const activeFilterBadge = document.getElementById("doc-active-filter-badge");

        const maNv = user.ma_nhan_vien || user.ma_nguoi_dung || "NV26112003";
        const tenKhoa = user.ten_khoa || "Khoa Khám Bệnh";

        if (nameEl && user.ho_ten) nameEl.textContent = user.ho_ten;
        if (dropNameEl && user.ho_ten) dropNameEl.textContent = user.ho_ten;
        if (emailEl && user.email) emailEl.textContent = user.email;
        if (initialsEl && user.ho_ten) initialsEl.textContent = getInitials(user.ho_ten);
        if (subEl) subEl.textContent = `Mã BS: #${maNv} • ${tenKhoa}`;
        if (deptEl) deptEl.textContent = `Mã BS: #${maNv} • ${tenKhoa}`;
        if (activeFilterBadge && user.ho_ten) {
            activeFilterBadge.textContent = `Bác sĩ phụ trách: ${user.ho_ten}`;
        }
    }

    const todayYmd = formatYmdDoctor(new Date());
    const followUpInput = document.getElementById("exam-followup-date");
    if (followUpInput) {
        followUpInput.value = "";
        followUpInput.setAttribute("min", todayYmd);
    }

    const exportDateInput = document.getElementById("doc-export-ref-date");
    if (exportDateInput && !exportDateInput.value) {
        exportDateInput.value = todayYmd;
    }

    ensureDoctorTableQueueLayout();

    // Mặc định lọc theo ngày hiện tại cho cả Danh sách chờ khám & Tra cứu bệnh án
    const queueDateInput = document.getElementById("doc-queue-date");
    if (queueDateInput && !queueDateInput.value) {
        queueDateInput.value = todayYmd;
    }

    const allRecordsDateInput = document.getElementById("doc-all-records-date");
    if (allRecordsDateInput && !allRecordsDateInput.value) {
        allRecordsDateInput.value = todayYmd;
    }

    ensureDoctorConfirmModalDOM();
    ensureReadOnlyRecordModalDOM();
    loadDoctorDashboard();
});

function ensureDoctorTableQueueLayout() {
    const oldWaitingBtn = document.getElementById("qtab-waiting");
    if (oldWaitingBtn && oldWaitingBtn.parentElement) {
        oldWaitingBtn.parentElement.remove();
    }

    const queueSubview = document.getElementById("doc-subview-queue");
    if (!queueSubview || document.getElementById("doc-queue-tbody")) return;

    const todayYmd = formatYmdDoctor(new Date());
    queueSubview.className = "hospital-card rounded-2xl p-6 space-y-4";
    queueSubview.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div>
                <h3 class="font-heading font-bold text-base text-teal-950">Bảng Danh Sách Bệnh Nhân Khám Bệnh</h3>
                <p class="text-xs text-slate-500">Tra cứu theo tên, mã hồ sơ, lọc theo trạng thái khám, lọc theo ngày tiếp nhận và sắp xếp thứ tự ngày (Bệnh nhân ưu tiên tự động lên đầu)</p>
            </div>
            <div class="flex items-center gap-2">
                <button type="button" onclick="setDoctorQueueToday()"
                        class="px-3 py-2 rounded-xl bg-teal-50 hover:bg-teal-600 text-teal-700 hover:text-white border border-teal-200 text-xs font-bold flex items-center gap-1 transition">
                    <span class="material-symbols-outlined text-sm">today</span>
                    <span>Hôm nay</span>
                </button>
                <button type="button" onclick="clearDoctorQueueFilters()"
                        class="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-700 flex items-center gap-1.5 transition">
                    <span class="material-symbols-outlined text-sm">filter_alt_off</span>
                    <span>Tất cả ngày</span>
                </button>
            </div>
        </div>

        <!-- Khung thiết lập định mức số lượng bệnh nhân tối đa trong 1 ca trực -->
        <div id="doc-shift-capacity-bar" class="hidden"></div>

        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 p-3.5 rounded-xl bg-sky-50/60 border border-sky-200/80 text-xs">
            <div class="lg:col-span-4">
                <label class="font-bold text-slate-700 block mb-1">Tìm kiếm bệnh nhân</label>
                <input id="doc-queue-search" type="text" oninput="renderDoctorQueueList()"
                       placeholder="Nhập tên BN, Mã HS, Mã BN, VNeID, SĐT, BHYT..."
                       class="w-full h-9 px-3 rounded-lg border-slate-300 bg-white text-xs"/>
            </div>

            <div class="lg:col-span-3">
                <label class="font-bold text-slate-700 block mb-1">Lọc theo Trạng thái</label>
                <select id="doc-queue-status-select" onchange="setDoctorQueueFilter(this.value)"
                        class="w-full h-9 px-2.5 rounded-lg border-slate-300 bg-white text-xs font-semibold text-slate-700">
                    <option value="WAITING">Chờ Bác sĩ khám / Đọc KQ CLS</option>
                    <option value="PROCESSING">Đang chờ đo SH / Làm CLS</option>
                    <option value="DONE">Đã hoàn tất khám</option>
                    <option value="ALL">-- Tất cả hồ sơ của tôi --</option>
                </select>
            </div>

            <div class="lg:col-span-3">
                <label class="font-bold text-slate-700 block mb-1">Lọc theo Ngày khám</label>
                <input id="doc-queue-date" type="date" value="${todayYmd}" onchange="renderDoctorQueueList()"
                       class="w-full h-9 px-2.5 rounded-lg border-slate-300 bg-white text-xs"/>
            </div>

            <div class="lg:col-span-2">
                <label class="font-bold text-slate-700 block mb-1">Sắp xếp theo Ngày</label>
                <select id="doc-queue-sort" onchange="renderDoctorQueueList()"
                        class="w-full h-9 px-2.5 rounded-lg border-slate-300 bg-white text-xs font-bold text-teal-700">
                    <option value="ASC">Từ đầu tới cuối (Cũ → Mới)</option>
                    <option value="DESC">Từ cuối về đầu (Mới → Cũ)</option>
                </select>
            </div>
        </div>

        <div class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-xs">
                <thead>
                    <tr class="bg-slate-100 text-slate-700 uppercase font-bold border-b border-slate-200">
                        <th class="p-3">STT / Mã HS</th>
                        <th class="p-3">Mã BN / VNeID</th>
                        <th class="p-3">Họ và tên</th>
                        <th class="p-3">Ngày sinh</th>
                        <th class="p-3">SĐT / Thẻ BHYT</th>
                        <th class="p-3">Chỉ số sinh hiệu</th>
                        <th class="p-3">Ngày tiếp nhận</th>
                        <th class="p-3">Triệu chứng / Chẩn đoán</th>
                        <th class="p-3">Trạng thái</th>
                        <th class="p-3 text-right">Thao tác</th>
                    </tr>
                </thead>
                <tbody id="doc-queue-tbody" class="divide-y divide-slate-200"></tbody>
            </table>
        </div>
    `;
}

// =========================================================================
// QUẢN LÝ ĐỊNH MỨC SỐ BỆNH NHÂN TỐI ĐA TRONG 1 CA TRỰC CỦA BÁC SĨ
// =========================================================================
function renderDoctorShiftCapacityBar() {
    const bar = document.getElementById("doc-shift-capacity-bar");
    if (!bar) return;

    const myShifts = (cachedDoctorData && Array.isArray(cachedDoctorData.my_shifts))
        ? cachedDoctorData.my_shifts
        : [];

    if (myShifts.length === 0) {
        bar.className = "hidden";
        bar.innerHTML = "";
        return;
    }

    let currentShift = myShifts.find(s => String(s.ma_lich_lam) === String(selectedDoctorShiftId));
    if (!currentShift) {
        currentShift = myShifts.find(s => Boolean(s.is_active_now)) || myShifts[0];
        selectedDoctorShiftId = currentShift.ma_lich_lam;
    }

    const used = Number(currentShift.so_da_nhan || 0);
    const maxSlots = Math.max(1, Number(currentShift.so_luong_bn_toi_da || 30));
    const booked = Number(currentShift.so_lich_hen || 0);
    const walkIn = Number(currentShift.so_khach_truc_tiep || 0);
    const left = Math.max(0, maxSlots - used);
    const isFull = Boolean(currentShift.da_kin_lich) || used >= maxSlots;

    bar.className = `p-3.5 rounded-xl border ${isFull ? "bg-rose-50/70 border-rose-200" : "bg-teal-50/60 border-teal-200"} flex flex-wrap items-center justify-between gap-3 text-xs`;
    bar.innerHTML = `
        <div class="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
            <span class="font-extrabold text-teal-950 uppercase flex items-center gap-1.5 shrink-0">
                <span class="material-symbols-outlined text-base ${isFull ? "text-rose-600" : "text-teal-700"}">group_add</span>
                <span>Giới hạn bệnh nhân / ca:</span>
            </span>
            <select id="doc-shift-capacity-select" onchange="onChangeDoctorShiftCapacitySelect(this.value)"
                    class="h-9 px-2.5 rounded-lg border-slate-300 bg-white text-xs font-bold text-slate-800 max-w-full">
                ${myShifts.map(s => {
                    const sUsed = Number(s.so_da_nhan || 0);
                    const sMax = Math.max(1, Number(s.so_luong_bn_toi_da || 30));
                    const activeTag = s.is_active_now ? " [Đang trực]" : "";
                    const fullTag = sUsed >= sMax ? " • KÍN LỊCH" : "";
                    return `
                        <option value="${escapeDoctorHtml(s.ma_lich_lam)}" ${String(s.ma_lich_lam) === String(currentShift.ma_lich_lam) ? "selected" : ""}>
                            ${escapeDoctorHtml(s.ngay_lam_viec)} • ${escapeDoctorHtml(getDoctorShiftLabel(s.ca_truc))} • P.${escapeDoctorHtml(s.so_phong || "")} (${sUsed}/${sMax} BN)${activeTag}${fullTag}
                        </option>
                    `;
                }).join("")}
            </select>
            <span class="px-2.5 py-1 rounded-full font-bold text-[11px] ${
                isFull ? "bg-rose-100 text-rose-800 border border-rose-300" : "bg-emerald-100 text-emerald-800 border border-emerald-200"
            }">
                ${isFull
                    ? `Đã kín lịch (${used}/${maxSlots} • Hẹn: ${booked}, Trực tiếp: ${walkIn})`
                    : `Đã nhận ${used}/${maxSlots} (Hẹn: ${booked}, Trực tiếp: ${walkIn}) • Còn ${left} suất`}
            </span>
        </div>

        <div class="flex items-center gap-2 shrink-0">
            <label for="doc-shift-max-input" class="font-bold text-slate-700 whitespace-nowrap">Tối đa (BN):</label>
            <input id="doc-shift-max-input" type="number" min="${Math.max(1, used)}" max="200" value="${maxSlots}"
                   class="w-20 h-9 px-2.5 rounded-lg border-slate-300 bg-white font-extrabold text-center text-teal-800 text-xs"/>
            <button type="button" id="btn-save-doc-shift-cap" onclick="submitUpdateDoctorShiftCapacity()"
                    class="h-9 px-3.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs inline-flex items-center gap-1 shadow-2xs transition whitespace-nowrap">
                <span class="material-symbols-outlined text-sm">save</span>
                <span>Lưu định mức</span>
            </button>
        </div>
    `;
}

function onChangeDoctorShiftCapacitySelect(maLichLam) {
    selectedDoctorShiftId = maLichLam;
    renderDoctorShiftCapacityBar();
}

async function submitUpdateDoctorShiftCapacity() {
    const selectEl = document.getElementById("doc-shift-capacity-select");
    const inputEl = document.getElementById("doc-shift-max-input");
    const btn = document.getElementById("btn-save-doc-shift-cap");
    if (!selectEl || !inputEl) return;

    const maLichLam = selectEl.value;
    const maxSlots = parseInt(inputEl.value || "0", 10);
    if (!maLichLam || isNaN(maxSlots) || maxSlots < 1) {
        showDoctorNoticeModal("Số Lượng Không Hợp Lệ", "Vui lòng nhập số lượng bệnh nhân tối đa hợp lệ (từ 1 trở lên)!", true);
        return;
    }

    const user = getCurrentUser();
    if (btn) btn.disabled = true;

    try {
        const res = await fetch(`${DOCTOR_API_BASE}/shift-capacity`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                ma_lich_lam: maLichLam,
                ma_bac_si: user ? (user.ma_nhan_vien || user.ma_nguoi_dung) : "",
                so_luong_bn_toi_da: maxSlots
            })
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showDoctorNoticeModal("Không Thể Cập Nhật Định Mức", data.message || "Lỗi cập nhật định mức ca trực!", true);
            return;
        }

        selectedDoctorShiftId = maLichLam;
        await loadDoctorDashboard();
        showDoctorNoticeModal("Đã Cập Nhật Giới Hạn Ca Trực", data.message);
    } catch (e) {
        showDoctorNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel!", true);
    } finally {
        if (btn) btn.disabled = false;
    }
}

function logoutDoctor() {
    localStorage.removeItem("current_user");
    localStorage.removeItem("demo_role");
    window.location.href = "login.html";
}

function openDoctorMenu(menuKey) {
    ensureDoctorTableQueueLayout();
    removeAiConsultElementsFromDOM();
    removeIcd10FieldFromDOM();

    const examSection = document.getElementById("doc-view-exam");
    const recordsSection = document.getElementById("doc-view-records");

    const queueSubview = document.getElementById("doc-subview-queue");
    const formSubview = document.getElementById("doc-subview-form");

    const titleEl = document.getElementById("current-doc-workspace-title");

    if (examSection) examSection.classList.add("hidden");
    if (recordsSection) recordsSection.classList.add("hidden");

    let activeTopNav = "exam";

    if (menuKey === "records") {
        activeTopNav = "records";
        if (recordsSection) recordsSection.classList.remove("hidden");
        if (titleEl) titleEl.textContent = "TRA CỨU HỒ SƠ BỆNH ÁN CỦA TÔI";
        updateDoctorExportRangeBadge();
    } else if (menuKey === "exam-form") {
        activeTopNav = "exam";
        if (examSection) examSection.classList.remove("hidden");
        if (queueSubview) queueSubview.classList.add("hidden");
        if (formSubview) formSubview.classList.remove("hidden");
        if (titleEl) {
            titleEl.textContent = (currentSelectedRecord && currentSelectedRecord.trang_thai_hang_doi === "HoanTat")
                ? "CHI TIẾT HỒ SƠ KHÁM BỆNH (CHỈ XEM)"
                : "TRANG KHÁM BỆNH & KÊ ĐƠN THUỐC ĐIỆN TỬ";
        }

        if (!currentSelectedRecord && cachedDoctorData) {
            const records = cachedDoctorData.queue_records || [];
            const firstWaiting = records.find(r => isWaitingForDoctorStatus(r.trang_thai_hang_doi, r) && isPriorityRecord(r))
                || records.find(r => isWaitingForDoctorStatus(r.trang_thai_hang_doi, r))
                || records[0];
            if (firstWaiting) {
                populateDoctorExamForm(firstWaiting);
            }
        }
    } else {
        activeTopNav = "exam";
        if (examSection) examSection.classList.remove("hidden");
        if (queueSubview) queueSubview.classList.remove("hidden");
        if (formSubview) formSubview.classList.add("hidden");
        if (titleEl) titleEl.textContent = "DANH SÁCH BỆNH NHÂN CHỜ KHÁM";
    }

    const topNavMap = [
        { key: "exam", id: "top-nav-exam", badgeId: "badge-doc-waiting", badgeIdle: "bg-teal-600 text-white" },
        { key: "records", id: "top-nav-records", badgeId: "badge-doc-total-records", badgeIdle: "bg-sky-600 text-white" }
    ];

    topNavMap.forEach(item => {
        const btn = document.getElementById(item.id);
        const badge = item.badgeId ? document.getElementById(item.badgeId) : null;
        if (!btn) return;
        if (item.key === activeTopNav) {
            btn.className = "px-3 py-2 rounded-xl font-bold text-xs text-white bg-teal-600 shadow-xs flex items-center gap-1.5 whitespace-nowrap transition";
            if (badge) badge.className = "px-1.5 py-0.2 rounded-full bg-white/25 text-white text-[10px] font-extrabold";
        } else {
            btn.className = "px-3 py-2 rounded-xl font-bold text-xs text-slate-700 hover:bg-teal-50 hover:text-teal-700 flex items-center gap-1.5 whitespace-nowrap transition";
            if (badge) badge.className = `px-1.5 py-0.2 rounded-full ${item.badgeIdle} text-[10px] font-extrabold`;
        }
    });
}

function switchDoctorView(viewName) {
    if (viewName === "records") openDoctorMenu("records");
    else openDoctorMenu("exam-queue");
}

function ensureDoctorConfirmModalDOM() {
    if (document.getElementById("doctor-confirm-modal")) return;
    const modal = document.createElement("div");
    modal.id = "doctor-confirm-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm hidden items-center justify-center p-4";
    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-teal-200 animate-[fadeIn_0.18s_ease-out]">
            <div id="dcm-header" class="bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative">
                <button type="button" onclick="closeDoctorConfirmModal()"
                        class="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
                <div class="w-14 h-14 rounded-full bg-white text-teal-600 flex items-center justify-center mx-auto mb-2 shadow-md">
                    <span id="dcm-icon" class="material-symbols-outlined text-3xl">verified</span>
                </div>
                <h3 id="dcm-title" class="font-heading font-extrabold text-lg">Đã Xác Nhận Thành Công</h3>
                <p id="dcm-subtitle" class="text-xs text-teal-50 mt-0.5">Dữ liệu đã được đồng bộ vào hệ thống MySQL</p>
            </div>
            <div class="p-6 space-y-4 text-xs sm:text-sm">
                <div id="dcm-body"></div>
                <button type="button" onclick="closeDoctorConfirmModal()"
                        class="w-full py-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-xs sm:text-sm uppercase tracking-wider shadow-md transition flex items-center justify-center gap-1.5">
                    <span class="material-symbols-outlined text-base">check</span>
                    <span>Đóng</span>
                </button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function showDoctorNoticeModal(title, message, isError = false, onClose = null) {
    ensureDoctorConfirmModalDOM();
    doctorModalCloseCallback = onClose;

    document.getElementById("dcm-header").className = isError
        ? "bg-gradient-to-r from-rose-600 to-amber-600 text-white px-6 py-5 text-center relative"
        : "bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative";
    document.getElementById("dcm-icon").textContent = isError ? "warning" : "verified";
    document.getElementById("dcm-title").textContent = title;
    document.getElementById("dcm-subtitle").textContent = isError
        ? "Vui lòng kiểm tra lại thông tin"
        : "Hệ thống Quản lý Khám chữa bệnh (HIS)";

    document.getElementById("dcm-body").innerHTML = `
        <div class="p-4 rounded-xl ${isError ? 'bg-rose-50 border-rose-200 text-rose-900' : 'bg-teal-50/70 border-teal-200 text-slate-800'} border font-semibold text-center leading-relaxed">
            ${message}
        </div>
    `;

    const modal = document.getElementById("doctor-confirm-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeDoctorConfirmModal() {
    const modal = document.getElementById("doctor-confirm-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
    if (typeof doctorModalCloseCallback === "function") {
        const cb = doctorModalCloseCallback;
        doctorModalCloseCallback = null;
        cb();
    }
}

function isWaitingForDoctorStatus(status, rec = null) {
    if (rec && getPendingClsOrders(rec).length > 0) {
        return false;
    }
    return ["ChoBSKham", "ChoKhamBS", "ChoBSDocCLS"].includes(status);
}

// =========================================================================
// 1. TẢI DỮ LIỆU PHÒNG KHÁM BÁC SĨ TỪ MYSQL
// =========================================================================
async function loadDoctorDashboard() {
    const user = getCurrentUser();
    const maBacSi = user ? (user.ma_nhan_vien || user.ma_nguoi_dung || "") : "";

    try {
        const res = await fetch(`${DOCTOR_API_BASE}/dashboard-data?ma_bac_si=${encodeURIComponent(maBacSi)}`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success") return;

        ensureDoctorTableQueueLayout();
        removeAiConsultElementsFromDOM();
        removeIcd10FieldFromDOM();

        if (user && data.doctor_ten_khoa) {
            const maNv = user.ma_nhan_vien || user.ma_nguoi_dung || "NV26112003";
            const subEl = document.getElementById("doc-header-sub");
            const deptEl = document.getElementById("doc-dropdown-dept");
            if (subEl) subEl.textContent = `Mã BS: #${maNv} • ${data.doctor_ten_khoa}`;
            if (deptEl) deptEl.textContent = `Mã BS: #${maNv} • ${data.doctor_ten_khoa}`;
        }

        const rawRecords = data.queue_records || [];
        const myRecords = (user
            ? rawRecords.filter(r => isRecordBelongToLoggedDoctor(r, user))
            : rawRecords
        ).map(r => {
            const pendingCls = getPendingClsOrders(r);
            if (pendingCls.length > 0 && r.trang_thai_hang_doi !== "HoanTat") {
                const hasUnpaid = pendingCls.some(c => c.trang_thai_nop_tien !== "DaNop");
                r.trang_thai_hang_doi = hasUnpaid ? "ChoThuTienCLS" : "ChoLamCLS";
            }
            r.uu_tien = isPriorityRecord(r);
            return r;
        });

        data.queue_records = myRecords;
        cachedDoctorData = data;

        const waitingList = myRecords.filter(r => isWaitingForDoctorStatus(r.trang_thai_hang_doi, r));
        const processingList = myRecords.filter(r => ["ChoSinhHieu", "ChoThuTienCLS", "ChoLamCLS"].includes(r.trang_thai_hang_doi));
        const doneList = myRecords.filter(r => r.trang_thai_hang_doi === "HoanTat");

        const setTxt = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = val;
        };
        setTxt("badge-doc-waiting", waitingList.length);
        setTxt("badge-doc-total-records", myRecords.length);

        setTxt("qcount-waiting", waitingList.length);
        setTxt("qcount-processing", processingList.length);
        setTxt("qcount-done", doneList.length);
        setTxt("qcount-all", myRecords.length);

        renderDoctorShiftCapacityBar();
        renderClsCatalogCheckboxes(data.cls_catalog || [], currentSelectedRecord);
        updatePrescriptionSectionHeader(currentSelectedRecord);
        renderDoctorQueueList(false);
        renderDoctorAllRecordsTable(false);
        updateDoctorExportRangeBadge();

        if (currentSelectedRecord) {
            const updatedRec = myRecords.find(r => String(r.ma_ho_so_kham) === String(currentSelectedRecord.ma_ho_so_kham));
            if (updatedRec) {
                populateDoctorExamForm(updatedRec);
            } else {
                currentSelectedRecord = null;
            }
        }
    } catch (error) {
        console.error("Lỗi tải dữ liệu Bác sĩ:", error);
    }
}

function setDoctorQueueFilter(mode) {
    doctorQueueFilter = mode;
    const statusSelect = document.getElementById("doc-queue-status-select");
    if (statusSelect && statusSelect.value !== mode) {
        statusSelect.value = mode;
    }
    renderDoctorQueueList(true);
}

function setDoctorQueueToday() {
    const dateEl = document.getElementById("doc-queue-date");
    if (dateEl) dateEl.value = formatYmdDoctor(new Date());
    renderDoctorQueueList(true);
}

function clearDoctorQueueFilters() {
    const searchEl = document.getElementById("doc-queue-search");
    const dateEl = document.getElementById("doc-queue-date");
    const sortEl = document.getElementById("doc-queue-sort");
    if (searchEl) searchEl.value = "";
    if (dateEl) dateEl.value = "";
    if (sortEl) sortEl.value = "ASC";
    setDoctorQueueFilter("WAITING");
}

function goToDoctorQueuePage(page) {
    doctorQueueCurrentPage = Math.max(1, page);
    renderDoctorQueueList(false);
}

function renderDoctorQueueList(resetPage = true) {
    if (!cachedDoctorData) return;
    ensureDoctorTableQueueLayout();

    const tbody = document.getElementById("doc-queue-tbody");
    if (!tbody) return;

    if (resetPage) doctorQueueCurrentPage = 1;

    const keyword = (document.getElementById("doc-queue-search")?.value || "").toLowerCase().trim();
    const dateFilter = document.getElementById("doc-queue-date")?.value || "";
    const sortOrder = document.getElementById("doc-queue-sort")?.value || "ASC";

    const allRecords = cachedDoctorData.queue_records || [];

    const filtered = allRecords.filter(r => {
        if (doctorQueueFilter === "WAITING" && !isWaitingForDoctorStatus(r.trang_thai_hang_doi, r)) return false;
        if (doctorQueueFilter === "PROCESSING" && !["ChoSinhHieu", "ChoThuTienCLS", "ChoLamCLS"].includes(r.trang_thai_hang_doi)) return false;
        if (doctorQueueFilter === "DONE" && r.trang_thai_hang_doi !== "HoanTat") return false;

        if (dateFilter) {
            const recDate = extractRecordDateYmd(r);
            if (recDate !== dateFilter) return false;
        }

        if (keyword) {
            const matchName = (r.ten_benh_nhan || "").toLowerCase().includes(keyword);
            const matchHs = String(r.ma_ho_so_kham || "").toLowerCase().includes(keyword);
            const matchBn = String(r.ma_benh_nhan || "").toLowerCase().includes(keyword);
            const matchVneid = (r.vneid || "").toLowerCase().includes(keyword);
            const matchPhone = (r.so_dien_thoai || "").toLowerCase().includes(keyword);
            const matchBhyt = (r.so_the_bhyt || "").toLowerCase().includes(keyword);
            if (!matchName && !matchHs && !matchBn && !matchVneid && !matchPhone && !matchBhyt) return false;
        }
        return true;
    });

    filtered.sort((a, b) => {
        const priA = (a.trang_thai_hang_doi !== "HoanTat" && isPriorityRecord(a)) ? 0 : 1;
        const priB = (b.trang_thai_hang_doi !== "HoanTat" && isPriorityRecord(b)) ? 0 : 1;
        if (priA !== priB) return priA - priB;

        const dateA = extractRecordDateYmd(a);
        const dateB = extractRecordDateYmd(b);
        if (dateA !== dateB) {
            return sortOrder === "ASC" ? dateA.localeCompare(dateB) : dateB.localeCompare(dateA);
        }
        const sttA = Number(a.so_thu_tu_kham || 0);
        const sttB = Number(b.so_thu_tu_kham || 0);
        return sortOrder === "ASC" ? sttA - sttB : sttB - sttA;
    });

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="10" class="p-8 text-center text-slate-500">
                    Không tìm thấy hồ sơ bệnh nhân nào phù hợp với bộ lọc hiện tại.
                </td>
            </tr>
        `;
        renderDoctorPagination("doc-queue-tbody", "doc-queue-pagination", 0, 1, DOCTOR_PAGE_SIZE, "goToDoctorQueuePage");
        return;
    }

    const totalPages = Math.max(1, Math.ceil(filtered.length / DOCTOR_PAGE_SIZE));
    if (doctorQueueCurrentPage > totalPages) doctorQueueCurrentPage = totalPages;
    const startIdx = (doctorQueueCurrentPage - 1) * DOCTOR_PAGE_SIZE;
    const pageRows = filtered.slice(startIdx, startIdx + DOCTOR_PAGE_SIZE);

    const statusBadgeMap = {
        ChoBSDocCLS: { text: "Đã đủ KQ CLS • Chờ đọc", cls: "bg-purple-100 text-purple-800" },
        ChoBSKham: { text: "Đã đo SH • Chờ BS khám", cls: "bg-teal-100 text-teal-800" },
        ChoKhamBS: { text: "Đã đo SH • Chờ BS khám", cls: "bg-teal-100 text-teal-800" },
        ChoThuTienCLS: { text: "Chờ thu phí CLS", cls: "bg-amber-100 text-amber-800" },
        ChoLamCLS: { text: "Đang làm CLS", cls: "bg-indigo-100 text-indigo-800" },
        ChoSinhHieu: { text: "Chờ đo sinh hiệu", cls: "bg-slate-100 text-slate-700" },
        HoanTat: { text: "Đã hoàn tất khám", cls: "bg-emerald-100 text-emerald-800" }
    };

    tbody.innerHTML = pageRows.map(r => {
        const pendingCls = getPendingClsOrders(r);
        let st = statusBadgeMap[r.trang_thai_hang_doi] || { text: r.trang_thai_hang_doi, cls: "bg-slate-100 text-slate-700" };
        if (pendingCls.length > 0 && r.trang_thai_hang_doi !== "HoanTat") {
            st = {
                text: `Đang chờ ${pendingCls.length}/${(r.cls_orders || []).length} KQ CLS`,
                cls: "bg-amber-100 text-amber-800"
            };
        }

        const isDone = r.trang_thai_hang_doi === "HoanTat";
        const isPriority = isPriorityRecord(r);
        const recDate = extractRecordDateYmd(r) || "-";
        const recTime = r.thoi_gian_tiep_nhan && String(r.thoi_gian_tiep_nhan).length > 10
            ? String(r.thoi_gian_tiep_nhan).substring(11, 16)
            : "";

        return `
            <tr class="${isPriority && !isDone ? 'bg-rose-50/45 hover:bg-rose-50' : 'hover:bg-slate-50'} transition">
                <td class="p-3">
                    <div class="flex flex-wrap items-center gap-1">
                        <span class="inline-block px-2 py-0.5 rounded ${isPriority && !isDone ? 'bg-rose-600' : 'bg-teal-600'} text-white font-extrabold text-[11px]">
                            STT #${r.so_thu_tu_kham || 1}
                        </span>
                        ${isPriority ? `<span class="inline-block px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-300 font-extrabold text-[10px]">★ ƯU TIÊN</span>` : ""}
                    </div>
                    <div class="font-bold text-teal-800 mt-1">Hồ sơ: #${r.ma_ho_so_kham}</div>
                </td>
                <td class="p-3 font-bold text-teal-700">
                    Mã BN: #${r.ma_benh_nhan}<br/>
                    <span class="text-[10px] font-mono text-indigo-700">VNeID: ${r.vneid || "-"}</span>
                </td>
                <td class="p-3 font-bold text-slate-900 uppercase">
                    ${escapeDoctorHtml(r.ten_benh_nhan || "-")}<br/>
                    <span class="text-[11px] font-semibold text-emerald-700 normal-case">Phòng ${r.so_phong || "P102"} (${escapeDoctorHtml(r.ten_khoa || "")})</span>
                </td>
                <td class="p-3">
                    ${r.ngay_sinh ? String(r.ngay_sinh).substring(0, 10) : "-"}<br/>
                    <span class="text-[11px] text-slate-500">(${r.gioi_tinh || "Nam"})</span>
                </td>
                <td class="p-3">
                    <div class="font-semibold text-slate-800">${r.so_dien_thoai || "-"}</div>
                    <div class="text-[11px] font-bold text-teal-700">${r.so_the_bhyt || "<span class='text-slate-400 font-normal'>Không BHYT</span>"}</div>
                </td>
                <td class="p-3 text-[11px] leading-relaxed">
                    Mạch: <b class="text-teal-700">${r.mach || "--"} l/p</b> • T: <b class="text-rose-600">${r.nhiet_do || "--"}°C</b><br/>
                    HA: <b class="text-sky-700">${r.huyet_ap || "--"}</b> • CN: <b>${r.can_nang || "--"}kg</b>
                </td>
                <td class="p-3">
                    <b class="text-slate-900">${recDate}</b><br/>
                    <span class="text-[11px] text-slate-500">${recTime ? "Giờ: " + recTime : "Trong ngày"}</span>
                </td>
                <td class="p-3 max-w-[220px]">
                    <div class="text-slate-800 truncate" title="${escapeDoctorHtml(r.trieu_chung_lam_sang || '')}">
                        ${escapeDoctorHtml(r.trieu_chung_lam_sang || "-")}
                    </div>
                    ${r.ket_luan_chan_doan ? `<div class="text-[11px] font-bold text-emerald-700 truncate mt-0.5" title="${escapeDoctorHtml(r.ket_luan_chan_doan)}">${escapeDoctorHtml(r.ket_luan_chan_doan)}</div>` : ""}
                </td>
                <td class="p-3">
                    <span class="px-2.5 py-1 rounded-full text-[11px] font-bold inline-block whitespace-nowrap ${st.cls}">
                        ${st.text}
                    </span>
                </td>
                <td class="p-3 text-right">
                    <button type="button" onclick="selectPatientRecordForExam('${r.ma_ho_so_kham}')"
                            class="px-3 py-1.5 rounded-lg ${
                                isDone
                                    ? 'bg-slate-100 hover:bg-teal-600 text-teal-700 hover:text-white border border-teal-300'
                                    : (isPriority ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-2xs' : 'bg-teal-600 hover:bg-teal-700 text-white')
                            } font-bold text-xs inline-flex items-center gap-1 transition whitespace-nowrap">
                        <span class="material-symbols-outlined text-sm">${isDone ? 'visibility' : 'stethoscope'}</span>
                        <span>${isDone ? 'Xem kết quả' : (isPriority ? 'Khám ưu tiên' : 'Khám bệnh')}</span>
                    </button>
                </td>
            </tr>
        `;
    }).join("");

    renderDoctorPagination(
        "doc-queue-tbody",
        "doc-queue-pagination",
        filtered.length,
        doctorQueueCurrentPage,
        DOCTOR_PAGE_SIZE,
        "goToDoctorQueuePage"
    );
}

// =========================================================================
// 2. TRANG KHÁM BỆNH & CHẾ ĐỘ CHỈ XEM KHI ĐÃ HOÀN TẤT KHÁM
// =========================================================================
function selectPatientRecordForExam(maHoSoKham) {
    if (!cachedDoctorData) return;
    const rec = (cachedDoctorData.queue_records || []).find(r => String(r.ma_ho_so_kham) === String(maHoSoKham));
    if (!rec) return;

    currentSelectedRecord = rec;
    openDoctorMenu("exam-form");
    populateDoctorExamForm(rec);
}

function updatePrescriptionSectionHeader(rec = null) {
    const presContainer = document.getElementById("prescription-rows-container");
    if (!presContainer || !presContainer.parentElement) return;
    const headerSpan = presContainer.parentElement.querySelector("span.font-bold > span:last-child");
    const addBtnText = presContainer.parentElement.querySelector('button[onclick*="addPrescriptionRow"] span:last-child');

    if (addBtnText && addBtnText.textContent.trim().startsWith("+")) {
        addBtnText.textContent = "Thêm thuốc vào đơn";
    }

    if (headerSpan) {
        const { maKhoa, tenKhoa } = resolveCurrentDoctorDept(rec);
        const filteredMeds = getFilteredMedicineCatalog(rec);
        if (cachedDoctorData && cachedDoctorData.has_khoa_thuoc_mapping && maKhoa) {
            headerSpan.textContent = `ĐƠN THUỐC ĐIỀU TRỊ NGOẠI TRÚ — ${tenKhoa || maKhoa} (${filteredMeds.length} loại thuốc thuộc khoa)`;
        } else {
            headerSpan.textContent = `ĐƠN THUỐC ĐIỀU TRỊ NGOẠI TRÚ (${filteredMeds.length} loại thuốc trong kho)`;
        }
    }
}

function renderExamPriorityBanner(isPriority, isDone) {
    const formSubview = document.getElementById("doc-subview-form");
    const nameEl = document.getElementById("exam-patient-name");
    const anchorCard = nameEl ? nameEl.closest(".hospital-card") : null;
    if (!formSubview || !anchorCard) return;

    let banner = document.getElementById("doc-exam-priority-banner");
    if (!banner) {
        banner = document.createElement("div");
        banner.id = "doc-exam-priority-banner";
        anchorCard.prepend(banner);
    }

    if (isPriority && !isDone) {
        banner.className = "mb-3 p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs font-bold flex items-center gap-2";
        banner.innerHTML = `
            <span class="material-symbols-outlined text-lg text-rose-600 shrink-0">star</span>
            <span>BỆNH NHÂN ƯU TIÊN KHÁM TRƯỚC — Đã được phòng Đo sinh hiệu hẹn lịch lại và quay lại qua Quầy Tiếp nhận.</span>
        `;
    } else {
        banner.className = "hidden";
        banner.innerHTML = "";
    }
}

function populateDoctorExamForm(rec) {
    currentSelectedRecord = rec;
    removeIcd10FieldFromDOM();

    const isDone = rec.trang_thai_hang_doi === "HoanTat";
    const isPriority = isPriorityRecord(rec);

    const titleEl = document.getElementById("current-doc-workspace-title");
    if (titleEl && !document.getElementById("doc-subview-form")?.classList.contains("hidden")) {
        titleEl.textContent = isDone
            ? "CHI TIẾT HỒ SƠ KHÁM BỆNH (CHỈ XEM)"
            : (isPriority
                ? "TRANG KHÁM BỆNH ƯU TIÊN & KÊ ĐƠN THUỐC ĐIỆN TỬ"
                : "TRANG KHÁM BỆNH & KÊ ĐƠN THUỐC ĐIỆN TỬ");
    }

    renderExamPriorityBanner(isPriority, isDone);

    const baBadge = document.getElementById("exam-badge-ba");
    if (baBadge) {
        baBadge.textContent = `${isPriority ? "★ ƯU TIÊN • " : ""}Hồ sơ khám #${rec.ma_ho_so_kham} • STT #${rec.so_thu_tu_kham}`;
        baBadge.className = isPriority && !isDone
            ? "px-2.5 py-0.5 rounded bg-rose-600 text-white font-bold text-xs"
            : "px-2.5 py-0.5 rounded bg-teal-600 text-white font-bold text-xs";
    }
    document.getElementById("exam-badge-room").textContent = `Phòng ${rec.so_phong || "P102"} - ${rec.ten_khoa || ""}`;
    document.getElementById("exam-patient-name").textContent = `${rec.ten_benh_nhan} (Mã BN: #${rec.ma_benh_nhan})`;
    document.getElementById("exam-patient-meta").innerHTML = `
        VNeID: <b class="text-indigo-700">${rec.vneid || "-"}</b>
        • Ngày sinh: <b>${rec.ngay_sinh ? String(rec.ngay_sinh).substring(0, 10) : "-"}</b> (${rec.gioi_tinh || "Nam"})
        • SĐT: <b>${rec.so_dien_thoai || "-"}</b>
        • Thẻ BHYT: <b class="text-teal-700">${rec.so_the_bhyt || "Không có BHYT"}</b> (${rec.noi_dang_ky_bhyt || "TTYT Phường Hải Châu"})
    `;

    document.getElementById("exam-vital-pulse").textContent = rec.mach || "--";
    document.getElementById("exam-vital-temp").textContent = rec.nhiet_do || "--";
    document.getElementById("exam-vital-bp").textContent = rec.huyet_ap || "--";
    document.getElementById("exam-vital-resp").textContent = rec.nhip_tho || "--";
    document.getElementById("exam-vital-weight").textContent = rec.can_nang || "--";
    document.getElementById("exam-vital-height").textContent = rec.chieu_cao || "--";

    const allergyStr = rec.tien_su_di_ung_benh_nen || "Không dị ứng thuốc";
    document.getElementById("exam-allergy-text").textContent = allergyStr;

    const symptomsInput = document.getElementById("exam-clinical-symptoms");
    const diagInput = document.getElementById("exam-final-diagnosis");
    const followUpInput = document.getElementById("exam-followup-date");
    const adviceInput = document.getElementById("exam-doctor-advice");

    if (symptomsInput) symptomsInput.value = rec.trieu_chung_lam_sang || "";
    const cleanDiag = String(rec.ket_luan_chan_doan || "").replace(/^\[[A-Za-z0-9.]+\]\s*/, "");
    if (diagInput) diagInput.value = cleanDiag;
    if (followUpInput) {
        followUpInput.value = rec.ngay_hen_tai_kham
            ? String(rec.ngay_hen_tai_kham).substring(0, 10)
            : "";
    }
    if (adviceInput) {
        adviceInput.value = rec.loi_dan_bac_si || (isDone ? "" : "Uống thuốc đúng liều sau ăn no, uống nhiều nước ấm, tái khám nếu triệu chứng không giảm.");
    }

    [symptomsInput, diagInput, followUpInput, adviceInput].forEach(el => {
        if (!el) return;
        el.disabled = isDone;
        el.classList.toggle("bg-slate-100", isDone);
        el.classList.toggle("cursor-not-allowed", isDone);
    });

    const clsOrderBox = document.getElementById("doc-cls-order-box");
    if (clsOrderBox) {
        clsOrderBox.classList.toggle("hidden", isDone);
    }

    const addPresBtn = document.getElementById("btn-add-prescription-row");
    if (addPresBtn) {
        addPresBtn.classList.toggle("hidden", isDone);
    }

    renderClsCatalogCheckboxes((cachedDoctorData && cachedDoctorData.cls_catalog) || [], rec);
    renderExistingClsResultsForRecord(rec.cls_orders || []);
    updatePrescriptionSectionHeader(rec);

    const pendingClsList = getPendingClsOrders(rec);
    const submitBtn = document.querySelector('#doc-complete-exam-form button[type="submit"]');
    if (submitBtn) {
        if (isDone) {
            submitBtn.classList.add("hidden");
            submitBtn.disabled = true;
        } else {
            submitBtn.classList.remove("hidden");
            if (pendingClsList.length > 0) {
                submitBtn.disabled = true;
                submitBtn.className = "w-full py-3.5 rounded-xl bg-amber-500 text-white font-extrabold text-sm shadow flex items-center justify-center gap-2 cursor-not-allowed";
                submitBtn.innerHTML = `<span class="material-symbols-outlined text-xl">hourglass_top</span><span>CHƯA THỂ HOÀN TẤT KHÁM • CÒN ${pendingClsList.length} DỊCH VỤ CLS CHƯA CẬP NHẬT KẾT QUẢ TỪ PHÒNG CLS</span>`;
            } else {
                submitBtn.disabled = false;
                submitBtn.className = "w-full py-3.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-extrabold text-sm shadow-lg flex items-center justify-center gap-2 transition";
                submitBtn.innerHTML = `<span class="material-symbols-outlined text-xl">verified</span><span>HOÀN TẤT KHÁM BỆNH • LƯU BỆNH ÁN & CHUYỂN ĐƠN THUỐC SANG KẾ TOÁN / DƯỢC</span>`;
            }
        }
    }

    const presContainer = document.getElementById("prescription-rows-container");
    presContainer.innerHTML = "";
    if (rec.prescription_items && rec.prescription_items.length > 0) {
        rec.prescription_items.forEach(item => {
            addPrescriptionRow(item.ma_thuoc, item.so_luong, item.lieu_dung_huong_dan, isDone, item);
        });
    } else if (isDone) {
        presContainer.innerHTML = `
            <div class="p-3 rounded-xl bg-white border border-slate-200 text-xs text-slate-400 italic text-center">
                Không có đơn thuốc được kê cho hồ sơ này.
            </div>
        `;
    } else {
        addPrescriptionRow(null, 10, "Ngày uống 2 lần, mỗi lần 1 viên (Sáng - Tối sau ăn)", false, null);
    }
}

function reCallCurrentDoctorPatient() {
    // Đã tắt thanh thông báo gọi loa
}

// =========================================================================
// 3. CHỈ ĐỊNH CẬN LÂM SÀNG (LỌC THEO CHUYÊN KHOA) & XEM ĐA ẢNH KẾT QUẢ CLS
// =========================================================================
function renderClsCatalogCheckboxes(catalog, rec = null) {
    const box = document.getElementById("doc-cls-catalog-checkboxes");
    if (!box) return;

    const { maKhoa, tenKhoa } = resolveCurrentDoctorDept(rec);
    const useMapping = Boolean(cachedDoctorData && cachedDoctorData.has_khoa_cls_mapping && maKhoa);

    const filteredCatalog = useMapping
        ? (catalog || []).filter(c =>
            Array.isArray(c.ma_khoa_ap_dung) &&
            c.ma_khoa_ap_dung.map(String).includes(maKhoa)
        )
        : (catalog || []);

    const labelEl = document.getElementById("doc-cls-catalog-label");
    if (labelEl) {
        if (useMapping) {
            labelEl.textContent = `Chọn dịch vụ Cận lâm sàng cần chỉ định thêm — ${tenKhoa || maKhoa} (${filteredCatalog.length} dịch vụ thuộc chuyên khoa):`;
        } else {
            labelEl.textContent = `Chọn dịch vụ Cận lâm sàng cần chỉ định thêm (${filteredCatalog.length} dịch vụ):`;
        }
    }

    if (filteredCatalog.length === 0) {
        box.innerHTML = `
            <div class="sm:col-span-3 p-3.5 rounded-xl bg-white border border-amber-200 text-amber-800 text-xs font-semibold text-center">
                Chuyên khoa ${tenKhoa || maKhoa} hiện chưa được cấu hình danh mục chỉ định Cận lâm sàng trong bảng KHOA_DICH_VU_CLS.
            </div>
        `;
        return;
    }

    box.innerHTML = filteredCatalog.map(c => `
        <label class="p-2.5 rounded-xl bg-white border border-indigo-200 hover:border-indigo-500 flex items-start gap-2 cursor-pointer transition">
            <input type="checkbox" name="doc_cls_check" value="${c.ma_dich_vu_cls}" class="mt-0.5 rounded text-indigo-600 focus:ring-0"/>
            <div>
                <span class="font-bold text-slate-900 block">${c.ten_dich_vu_cls}</span>
                <span class="text-[11px] text-indigo-700 font-bold">${Number(c.don_gia_cls).toLocaleString("vi-VN")}đ • Phòng ${c.so_phong || "P201"}</span>
            </div>
        </label>
    `).join("");
}

function renderExistingClsResultsForRecord(clsOrders) {
    const container = document.getElementById("doc-existing-cls-results");
    if (!clsOrders || clsOrders.length === 0) {
        container.innerHTML = `
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-400 italic">
                Hồ sơ này hiện chưa có chỉ định Cận lâm sàng nào.
            </div>
        `;
        return;
    }

    container.innerHTML = clsOrders.map(c => {
        const isDone = c.trang_thai_thuc_hien === "DaCoKetQua" && c.ket_qua_cls && String(c.ket_qua_cls).trim() !== "";
        const isPaid = c.trang_thai_nop_tien === "DaNop";
        const phongCls = c.phong_cls || "P201";

        const imgsHtml = (c.images && c.images.length > 0)
            ? `<div class="flex flex-wrap gap-2.5 mt-2.5">` +
                c.images.map(img => `
                    <a href="${img.duong_dan_anh_cls}" target="_blank" class="group relative block">
                        <img src="${img.duong_dan_anh_cls}" class="w-24 h-24 object-cover rounded-xl border-2 border-indigo-300 shadow-sm group-hover:scale-105 transition"/>
                        <span class="block text-[10px] text-slate-600 mt-1 max-w-[96px] truncate">${img.ghi_chu_anh || "Ảnh CLS"}</span>
                    </a>
                `).join("") +
              `</div>`
            : "";

        return `
            <div class="p-3.5 rounded-xl border ${isDone ? 'bg-emerald-50/50 border-emerald-200' : 'bg-amber-50/50 border-amber-200'} text-xs space-y-1.5">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-bold text-indigo-950 text-sm">${c.ten_dich_vu_cls} (#${c.ma_chi_dinh_cls})</span>
                    <div class="flex items-center gap-1.5">
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${isPaid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-200 text-amber-900'}">
                            ${isPaid ? 'Đã nộp phí' : 'Chờ Kế toán thu phí'}
                        </span>
                        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${isDone ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'}">
                            ${isDone ? 'Đã có kết quả' : `Chờ Phòng ${phongCls} thực hiện`}
                        </span>
                    </div>
                </div>
                <p class="text-slate-800"><b>Kết quả mô tả:</b> ${c.ket_qua_cls || `<i>Đang chờ Kỹ thuật viên ${phongCls} cập nhật...</i>`}</p>
                ${imgsHtml}
            </div>
        `;
    }).join("");
}

async function submitDoctorOrderCls() {
    if (!currentSelectedRecord) {
        showDoctorNoticeModal("Chưa Chọn Bệnh Nhân", "Vui lòng chọn một bệnh nhân từ Danh sách chờ khám trước!", true);
        return;
    }

    if (currentSelectedRecord.trang_thai_hang_doi === "HoanTat") {
        showDoctorNoticeModal("Chỉ Được Xem", "Hồ sơ này đã hoàn tất khám, không thể chỉ định thêm Cận lâm sàng!", true);
        return;
    }

    const checkedBoxes = Array.from(document.querySelectorAll('input[name="doc_cls_check"]:checked'));
    if (checkedBoxes.length === 0) {
        showDoctorNoticeModal("Chưa Chọn Dịch Vụ CLS", "Vui lòng tích chọn ít nhất 1 dịch vụ Cận lâm sàng!", true);
        return;
    }

    const clsIds = checkedBoxes.map(cb => cb.value.trim());
    const user = getCurrentUser();

    try {
        const res = await fetch(`${DOCTOR_API_BASE}/order-cls`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                ma_ho_so_kham: currentSelectedRecord.ma_ho_so_kham,
                ma_bac_si: user ? (user.ma_nhan_vien || user.ma_nguoi_dung) : "NV26112003",
                cls_service_ids: clsIds,
                trieu_chung_lam_sang: document.getElementById("exam-clinical-symptoms").value.trim()
            })
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showDoctorNoticeModal("Lỗi Chỉ Định CLS", data.message || "Không thể lập chỉ định CLS!", true);
            return;
        }

        checkedBoxes.forEach(cb => (cb.checked = false));
        await loadDoctorDashboard();
        showDoctorNoticeModal(
            "Đã Lập Chỉ Định Cận Lâm Sàng",
            data.message,
            false,
            () => {
                openDoctorMenu("exam-queue");
            }
        );
    } catch (e) {
        showDoctorNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel!", true);
    }
}

// =========================================================================
// 4. KÊ ĐƠN THUỐC ĐIỆN TỬ (CHO PHÉP KÊ THUỐC HẾT KHO 0Đ - CẦN MUA NGOÀI)
// =========================================================================
function updatePrescriptionRowStockNotice(rowEl, isBuyOutside, medName = "") {
    if (!rowEl) return;
    const noteEl = rowEl.querySelector(".pres-med-oos-note");
    if (isBuyOutside) {
        rowEl.classList.remove("bg-white", "border-teal-200");
        rowEl.classList.add("bg-amber-50/70", "border-amber-300");
        if (noteEl) {
            noteEl.className = "pres-med-oos-note sm:col-span-12 px-2.5 py-1.5 rounded-lg bg-amber-100/80 border border-amber-300 text-amber-900 text-[11px] font-bold flex items-center gap-1.5";
            noteEl.innerHTML = `
                <span class="material-symbols-outlined text-sm text-amber-700 shrink-0">shopping_bag</span>
                <span>Thuốc ${medName ? `<b>${escapeDoctorHtml(medName)}</b> ` : ""}hiện đã hết trong kho — Không tính vào viện phí (<b>0đ</b>), nhắc bệnh nhân <b>mua ngoài</b>.</span>
            `;
        }
    } else {
        rowEl.classList.remove("bg-amber-50/70", "border-amber-300");
        rowEl.classList.add("bg-white", "border-teal-200");
        if (noteEl) {
            noteEl.className = "pres-med-oos-note hidden";
            noteEl.innerHTML = "";
        }
    }
}

function renderMedicineDropdownItems(dropdownEl, queryText = "") {
    const meds = getFilteredMedicineCatalog(currentSelectedRecord);
    const { tenKhoa, maKhoa } = resolveCurrentDoctorDept(currentSelectedRecord);
    const normQuery = normalizeSearchText(queryText);

    const matched = !normQuery
        ? meds
        : meds.filter(m => {
            const hay = normalizeSearchText(`${m.ten_thuoc || ""} ${m.hoat_chat || ""} ${m.ma_thuoc || ""}`);
            return hay.includes(normQuery);
        });

    if (matched.length === 0) {
        dropdownEl.innerHTML = `
            <div class="p-3 text-center text-xs text-slate-400 italic">
                Không tìm thấy thuốc "${escapeDoctorHtml(queryText)}" trong danh mục ${escapeDoctorHtml(tenKhoa || maKhoa || "khoa")}.
            </div>
        `;
        return;
    }

    dropdownEl.innerHTML = matched.map(m => {
        const outOfStock = Number(m.so_luong_ton_kho || 0) <= 0;
        return `
            <button type="button"
                    onmousedown="selectMedicineFromDropdown(this, '${escapeDoctorHtml(m.ma_thuoc)}')"
                    class="w-full px-3 py-2 text-left transition flex items-center justify-between gap-2 cursor-pointer ${
                        outOfStock
                            ? "bg-amber-50/70 hover:bg-amber-100/80 text-slate-800"
                            : "hover:bg-teal-50 text-slate-800"
                    }">
                <div class="min-w-0">
                    <div class="font-bold text-xs text-slate-900 truncate">${escapeDoctorHtml(m.ten_thuoc)}</div>
                    <div class="text-[10px] text-slate-500 truncate">${escapeDoctorHtml(m.hoat_chat || "")} • ĐVT: ${escapeDoctorHtml(m.don_vi_tinh || "")}</div>
                </div>
                <div class="text-right shrink-0">
                    <div class="text-[11px] font-bold ${outOfStock ? "text-amber-700" : "text-teal-700"}">
                        ${outOfStock ? "0đ (Mua ngoài)" : `${Number(m.don_gia_thuoc || 0).toLocaleString("vi-VN")}đ`}
                    </div>
                    <div class="text-[10px] font-bold ${outOfStock ? "text-rose-600" : "text-emerald-600"}">
                        ${outOfStock ? "Hết kho • Cần mua ngoài" : `Tồn: ${m.so_luong_ton_kho}`}
                    </div>
                </div>
            </button>
        `;
    }).join("");
}

function openMedicineSearchDropdown(inputEl) {
    if (inputEl.disabled) return;
    document.querySelectorAll(".pres-med-dropdown").forEach(dd => dd.classList.add("hidden"));
    const picker = inputEl.closest(".pres-med-picker");
    const dropdown = picker?.querySelector(".pres-med-dropdown");
    const hiddenId = picker?.querySelector(".pres-med-id");
    if (!dropdown) return;

    const query = (hiddenId && hiddenId.value) ? "" : inputEl.value;
    renderMedicineDropdownItems(dropdown, query);
    dropdown.classList.remove("hidden");
}

function filterMedicineSearchDropdown(inputEl) {
    if (inputEl.disabled) return;
    const picker = inputEl.closest(".pres-med-picker");
    const row = inputEl.closest(".prescription-item-row");
    const dropdown = picker?.querySelector(".pres-med-dropdown");
    const hiddenId = picker?.querySelector(".pres-med-id");
    if (hiddenId) hiddenId.value = "";
    updatePrescriptionRowStockNotice(row, false);
    if (!dropdown) return;

    renderMedicineDropdownItems(dropdown, inputEl.value);
    dropdown.classList.remove("hidden");
}

function selectMedicineFromDropdown(btnEl, maThuoc) {
    const picker = btnEl.closest(".pres-med-picker");
    const row = btnEl.closest(".prescription-item-row");
    if (!picker) return;
    const allMeds = (cachedDoctorData && cachedDoctorData.medicine_catalog) || [];
    const medObj = allMeds.find(m => String(m.ma_thuoc) === String(maThuoc));
    if (!medObj) return;

    const hiddenId = picker.querySelector(".pres-med-id");
    const searchInput = picker.querySelector(".pres-med-search");
    const dropdown = picker.querySelector(".pres-med-dropdown");
    const isOutOfStock = Number(medObj.so_luong_ton_kho || 0) <= 0;

    if (hiddenId) hiddenId.value = medObj.ma_thuoc;
    if (searchInput) searchInput.value = formatMedicineDisplayLabel(medObj, isOutOfStock);
    if (dropdown) dropdown.classList.add("hidden");

    updatePrescriptionRowStockNotice(row, isOutOfStock, medObj.ten_thuoc);
}

function addPrescriptionRow(
    selectedMedId = null,
    quantity = 10,
    dosage = "Ngày uống 2 lần, mỗi lần 1 viên (Sáng - Tối sau ăn)",
    readOnly = null,
    savedItem = null
) {
    if (!cachedDoctorData) return;
    const isReadOnly = readOnly !== null
        ? Boolean(readOnly)
        : Boolean(currentSelectedRecord && currentSelectedRecord.trang_thai_hang_doi === "HoanTat");

    const container = document.getElementById("prescription-rows-container");
    const filteredMeds = getFilteredMedicineCatalog(currentSelectedRecord);
    const allMeds = cachedDoctorData.medicine_catalog || [];

    let selectedMed = null;
    if (selectedMedId) {
        selectedMed = filteredMeds.find(m => String(m.ma_thuoc) === String(selectedMedId))
            || allMeds.find(m => String(m.ma_thuoc) === String(selectedMedId))
            || null;
    }

    const isBuyOutside = savedItem
        ? isSavedItemBuyOutside(savedItem)
        : Boolean(selectedMed && Number(selectedMed.so_luong_ton_kho || 0) <= 0);

    const row = document.createElement("div");
    row.className = "prescription-item-row grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-white p-2.5 rounded-xl border border-teal-200";

    const disabledAttr = isReadOnly ? "disabled" : "";
    const roClass = isReadOnly ? "bg-slate-100 cursor-not-allowed" : "";

    row.innerHTML = `
        <div class="${isReadOnly ? 'sm:col-span-6' : 'sm:col-span-5'} pres-med-picker relative">
            <input type="hidden" class="pres-med-id" value="${selectedMed ? escapeDoctorHtml(selectedMed.ma_thuoc) : ""}"/>
            ${isReadOnly ? "" : `<span class="material-symbols-outlined text-slate-400 text-base absolute left-2.5 top-2 pointer-events-none">search</span>`}
            <input type="text"
                   autocomplete="off"
                   ${disabledAttr}
                   value="${selectedMed ? escapeDoctorHtml(formatMedicineDisplayLabel(selectedMed, isBuyOutside)) : ""}"
                   placeholder="Bấm vào hoặc nhập tên thuốc để tìm & chọn..."
                   onfocus="openMedicineSearchDropdown(this)"
                   oninput="filterMedicineSearchDropdown(this)"
                   class="pres-med-search w-full h-9 ${isReadOnly ? 'px-3' : 'pl-8 pr-7'} rounded-lg border-slate-300 text-xs font-bold text-slate-800 focus:border-teal-600 focus:ring-teal-500 ${roClass}"/>
            ${isReadOnly ? "" : `<span class="material-symbols-outlined text-slate-400 text-base absolute right-2 top-2 pointer-events-none">expand_more</span>`}
            <div class="pres-med-dropdown hidden absolute left-0 right-0 top-full mt-1 max-h-56 overflow-y-auto bg-white border border-teal-300 rounded-xl shadow-xl z-40 divide-y divide-slate-100"></div>
        </div>
        <div class="sm:col-span-2">
            <input type="number" min="1" ${disabledAttr} value="${quantity}" placeholder="Số lượng"
                   class="pres-med-qty w-full h-9 px-2.5 rounded-lg border-slate-300 text-xs font-bold text-center text-teal-700 ${roClass}"/>
        </div>
        <div class="sm:col-span-4">
            <input type="text" ${disabledAttr} value="${escapeDoctorHtml(dosage)}" placeholder="Liều dùng & cách uống..."
                   class="pres-med-dosage w-full h-9 px-2.5 rounded-lg border-slate-300 text-xs ${roClass}"/>
        </div>
        ${isReadOnly ? "" : `
            <div class="sm:col-span-1 text-right">
                <button type="button" onclick="this.closest('.prescription-item-row').remove()"
                        class="w-8 h-8 rounded-lg bg-red-50 hover:bg-red-600 text-red-600 hover:text-white font-bold text-sm transition">
                    ×
                </button>
            </div>
        `}
        <div class="pres-med-oos-note hidden"></div>
    `;
    container.appendChild(row);

    if (isBuyOutside) {
        updatePrescriptionRowStockNotice(row, true, selectedMed ? selectedMed.ten_thuoc : (savedItem?.ten_thuoc || ""));
    }
}

async function submitCompleteExamination(event) {
    event.preventDefault();
    if (!currentSelectedRecord) {
        showDoctorNoticeModal("Chưa Chọn Bệnh Nhân", "Vui lòng chọn một bệnh nhân từ Danh sách chờ khám trước!", true);
        return;
    }

    if (currentSelectedRecord.trang_thai_hang_doi === "HoanTat") {
        showDoctorNoticeModal("Chỉ Được Xem", "Hồ sơ này đã hoàn tất khám, không thể chỉnh sửa lại!", true);
        return;
    }

    const pendingCls = getPendingClsOrders(currentSelectedRecord);
    if (pendingCls.length > 0) {
        showDoctorNoticeModal(
            "Chưa Đủ Kết Quả Cận Lâm Sàng",
            `Hồ sơ #${currentSelectedRecord.ma_ho_so_kham} vẫn còn ${pendingCls.length} dịch vụ Cận lâm sàng chưa cập nhật kết quả (${pendingCls.map(c => c.ten_dich_vu_cls).join(", ")}). Vui lòng đợi Phòng Cận lâm sàng cập nhật đủ kết quả trước khi hoàn tất khám!`,
            true
        );
        return;
    }

    const medRows = Array.from(document.querySelectorAll(".prescription-item-row"));
    const invalidRow = medRows.find(r => {
        const typed = (r.querySelector(".pres-med-search")?.value || "").trim();
        const pickedId = (r.querySelector(".pres-med-id")?.value || "").trim();
        return typed !== "" && pickedId === "";
    });
    if (invalidRow) {
        showDoctorNoticeModal(
            "Chưa Chọn Thuốc Từ Danh Sách",
            "Có dòng thuốc bạn đang nhập tên nhưng chưa bấm chọn từ danh sách gợi ý của khoa. Vui lòng bấm chọn đúng thuốc trong danh sách!",
            true
        );
        invalidRow.querySelector(".pres-med-search")?.focus();
        return;
    }

    const medicines = medRows.map(r => ({
        ma_thuoc: (r.querySelector(".pres-med-id")?.value || "").trim(),
        so_luong: parseInt(r.querySelector(".pres-med-qty")?.value || "1", 10),
        lieu_dung_huong_dan: (r.querySelector(".pres-med-dosage")?.value || "").trim()
    })).filter(m => m.ma_thuoc !== "");

    const user = getCurrentUser();
    const finalDiag = document.getElementById("exam-final-diagnosis").value.trim();

    const payload = {
        ma_ho_so_kham: currentSelectedRecord.ma_ho_so_kham,
        ma_bac_si: user ? (user.ma_nhan_vien || user.ma_nguoi_dung) : "NV26112003",
        trieu_chung_lam_sang: document.getElementById("exam-clinical-symptoms").value.trim(),
        ket_luan_chan_doan: finalDiag,
        loi_dan_bac_si: document.getElementById("exam-doctor-advice").value.trim(),
        ngay_hen_tai_kham: document.getElementById("exam-followup-date").value || null,
        medicines: medicines
    };

    try {
        const res = await fetch(`${DOCTOR_API_BASE}/complete-exam`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            showDoctorNoticeModal("Lỗi Hoàn Tất Khám", data.message || "Lỗi khi hoàn tất khám bệnh!", true);
            return;
        }

        await loadDoctorDashboard();

        showDoctorNoticeModal(
            "Đã Hoàn Tất Khám & Kê Đơn",
            data.message,
            false,
            () => {
                openDoctorMenu("exam-queue");
            }
        );
    } catch (e) {
        showDoctorNoticeModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel!", true);
    }
}

// =========================================================================
// 5. TRA CỨU HỒ SƠ BỆNH ÁN (10 DÒNG / TRANG • XUẤT 1 NGÀY / 1 TUẦN PDF & EXCEL)
// =========================================================================
function setDoctorAllRecordsToday() {
    const dateEl = document.getElementById("doc-all-records-date");
    if (dateEl) dateEl.value = formatYmdDoctor(new Date());
    renderDoctorAllRecordsTable(true);
}

function clearDoctorAllRecordsFilters() {
    const kwEl = document.getElementById("doc-all-records-search");
    const dateEl = document.getElementById("doc-all-records-date");
    if (kwEl) kwEl.value = "";
    if (dateEl) dateEl.value = "";
    renderDoctorAllRecordsTable(true);
}

function goToDoctorAllRecordsPage(page) {
    doctorRecordsCurrentPage = Math.max(1, page);
    renderDoctorAllRecordsTable(false);
}

function renderDoctorAllRecordsTable(resetPage = true) {
    if (!cachedDoctorData) return;
    const tbody = document.getElementById("doc-all-records-tbody");
    if (!tbody) return;

    if (resetPage) doctorRecordsCurrentPage = 1;

    const keyword = (document.getElementById("doc-all-records-search")?.value || "").toLowerCase().trim();
    const dateFilter = document.getElementById("doc-all-records-date")?.value || "";

    const list = (cachedDoctorData.queue_records || []).filter(r => {
        if (dateFilter && extractRecordDateYmd(r) !== dateFilter) return false;
        if (!keyword) return true;
        return (r.ten_benh_nhan || "").toLowerCase().includes(keyword) ||
               String(r.ma_ho_so_kham || "").toLowerCase().includes(keyword) ||
               String(r.ma_benh_nhan || "").toLowerCase().includes(keyword) ||
               (r.vneid || "").toLowerCase().includes(keyword) ||
               (r.so_the_bhyt || "").toLowerCase().includes(keyword) ||
               (r.ket_luan_chan_doan || "").toLowerCase().includes(keyword);
    });

    if (list.length === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="p-6 text-center text-slate-500">Không tìm thấy hồ sơ bệnh án nào khớp với bộ lọc.</td></tr>`;
        renderDoctorPagination("doc-all-records-tbody", "doc-all-records-pagination", 0, 1, DOCTOR_PAGE_SIZE, "goToDoctorAllRecordsPage");
        return;
    }

    const totalPages = Math.max(1, Math.ceil(list.length / DOCTOR_PAGE_SIZE));
    if (doctorRecordsCurrentPage > totalPages) doctorRecordsCurrentPage = totalPages;
    const startIdx = (doctorRecordsCurrentPage - 1) * DOCTOR_PAGE_SIZE;
    const pageRows = list.slice(startIdx, startIdx + DOCTOR_PAGE_SIZE);

    tbody.innerHTML = pageRows.map(r => {
        const isPriority = isPriorityRecord(r);
        return `
            <tr class="hover:bg-slate-50">
                <td class="p-3.5 font-bold text-teal-700">
                    Hồ sơ #${r.ma_ho_so_kham}
                    ${isPriority ? `<span class="ml-1 px-1.5 py-0.5 rounded-full bg-rose-100 text-rose-700 border border-rose-300 text-[9.5px] font-extrabold">★ ƯU TIÊN</span>` : ""}
                    <br/><span class="text-[10px] text-slate-400">STT #${r.so_thu_tu_kham}</span>
                </td>
                <td class="p-3.5 font-bold text-slate-900">${escapeDoctorHtml(r.ten_benh_nhan || "-")} (Mã BN: #${r.ma_benh_nhan})<br/><span class="text-[11px] text-indigo-700 font-normal">VNeID: ${r.vneid || "-"}</span></td>
                <td class="p-3.5 font-semibold text-emerald-700">${r.so_the_bhyt || "<span class='text-slate-400'>Không có</span>"}</td>
                <td class="p-3.5">Phòng ${r.so_phong || "-"}<br/><span class="text-[11px] text-slate-500">${escapeDoctorHtml(r.ten_khoa || "")}</span></td>
                <td class="p-3.5 text-[11px]">M: <b>${r.mach || "-"}</b> • T: <b>${r.nhiet_do || "-"}°C</b><br/>HA: <b>${r.huyet_ap || "-"}</b></td>
                <td class="p-3.5 font-semibold text-slate-800">${extractRecordDateYmd(r) || "-"}</td>
                <td class="p-3.5 max-w-xs">${escapeDoctorHtml(r.ket_luan_chan_doan || r.trieu_chung_lam_sang || "-")}</td>
                <td class="p-3.5"><span class="px-2.5 py-0.5 rounded-full bg-teal-50 text-teal-800 font-bold text-[11px]">${r.trang_thai_hang_doi}</span></td>
                <td class="p-3.5 text-right">
                    <div class="inline-flex items-center justify-end gap-1.5">
                        <button type="button" onclick="openReadOnlyRecordModal('${r.ma_ho_so_kham}')"
                                class="px-2.5 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-600 text-sky-800 hover:text-white border border-sky-200 font-bold text-xs inline-flex items-center gap-1 whitespace-nowrap transition">
                            <span class="material-symbols-outlined text-sm">visibility</span>
                            <span>Xem chi tiết</span>
                        </button>
                        <button type="button" onclick="printDoctorMedicalRecord('${r.ma_ho_so_kham}')"
                                class="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-600 text-rose-700 hover:text-white border border-rose-200 font-bold text-xs inline-flex items-center gap-1 whitespace-nowrap transition"
                                title="Xuất PDF bệnh án này">
                            <span class="material-symbols-outlined text-sm">picture_as_pdf</span>
                            <span>PDF</span>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join("");

    renderDoctorPagination(
        "doc-all-records-tbody",
        "doc-all-records-pagination",
        list.length,
        doctorRecordsCurrentPage,
        DOCTOR_PAGE_SIZE,
        "goToDoctorAllRecordsPage"
    );
}

// =========================================================================
// 5B. XUẤT TỔNG HỢP BỆNH ÁN TRONG 1 NGÀY & 1 TUẦN RA EXCEL (.XLS) & PDF
// =========================================================================
function getDoctorExportRangeInfo() {
    const scope = document.getElementById("doc-export-scope")?.value || "DAY";
    const refInput = document.getElementById("doc-export-ref-date");
    const refDate = (refInput && refInput.value) ? refInput.value : formatYmdDoctor(new Date());

    if (scope === "WEEK") {
        const range = getWeekRangeFromYmdDoctor(refDate);
        return {
            scope: "WEEK",
            start: range.start,
            end: range.end,
            label: `Tuần ${formatDmyFromYmdDoctor(range.start)} – ${formatDmyFromYmdDoctor(range.end)}`,
            fileTag: `Tuan_${range.start}_den_${range.end}`
        };
    }

    return {
        scope: "DAY",
        start: refDate,
        end: refDate,
        label: `Ngày ${formatDmyFromYmdDoctor(refDate)}`,
        fileTag: `Ngay_${refDate}`
    };
}

function getDoctorRecordsForExportRange(rangeInfo) {
    const allRecords = (cachedDoctorData && cachedDoctorData.queue_records) || [];
    return allRecords
        .filter(r => {
            const d = extractRecordDateYmd(r);
            return d && d >= rangeInfo.start && d <= rangeInfo.end;
        })
        .sort((a, b) => {
            const dA = extractRecordDateYmd(a);
            const dB = extractRecordDateYmd(b);
            if (dA !== dB) return dA.localeCompare(dB);
            return Number(a.so_thu_tu_kham || 0) - Number(b.so_thu_tu_kham || 0);
        });
}

function onChangeDoctorExportScope() {
    updateDoctorExportRangeBadge();
}

function updateDoctorExportRangeBadge() {
    const badge = document.getElementById("doc-export-range-badge");
    if (!badge) return;
    const rangeInfo = getDoctorExportRangeInfo();
    const matched = getDoctorRecordsForExportRange(rangeInfo);
    badge.textContent = `${rangeInfo.label} • ${matched.length} bệnh án`;
}

function getRecordStatusLabelVi(status) {
    const map = {
        HoanTat: "Đã hoàn tất khám",
        ChoBSDocCLS: "Chờ BS đọc KQ CLS",
        ChoKhamBS: "Chờ Bác sĩ khám",
        ChoBSKham: "Chờ Bác sĩ khám",
        ChoLamCLS: "Đang làm CLS",
        ChoThuTienCLS: "Chờ thu phí CLS",
        ChoSinhHieu: "Chờ đo sinh hiệu"
    };
    return map[status] || status || "-";
}

function buildDoctorPeriodRecordsReportHtml(records, rangeInfo) {
    const user = getCurrentUser();
    const docName = (user && user.ho_ten) ? user.ho_ten : "Bác sĩ phụ trách";
    const { tenKhoa } = resolveCurrentDoctorDept(records[0] || null);
    const deptLabel = tenKhoa || (records[0]?.ten_khoa) || "Khoa Khám Bệnh";
    const now = new Date();
    const exportedAt = now.toLocaleString("vi-VN");
    const ngayKy = `Ngày ${String(now.getDate()).padStart(2, "0")} tháng ${String(now.getMonth() + 1).padStart(2, "0")} năm ${now.getFullYear()}`;

    const totalRecords = records.length;
    const doneCount = records.filter(r => r.trang_thai_hang_doi === "HoanTat").length;
    const bhytCount = records.filter(r => Boolean(r.so_the_bhyt)).length;
    const totalClsCount = records.reduce((s, r) => s + ((r.cls_orders || []).length), 0);
    const totalPresCount = records.filter(r => (r.prescription_items || []).length > 0).length;

    const rowsHtml = records.map((r, idx) => {
        const recDate = formatDmyFromYmdDoctor(extractRecordDateYmd(r));
        const recTime = r.thoi_gian_tiep_nhan && String(r.thoi_gian_tiep_nhan).length > 10
            ? String(r.thoi_gian_tiep_nhan).substring(11, 16)
            : "";

        const vitalsLines = [
            `Mạch: ${r.mach || "--"} l/p | T: ${r.nhiet_do || "--"}°C`,
            `HA: ${r.huyet_ap || "--"} mmHg | Thở: ${r.nhip_tho || "--"} l/p`,
            `CN: ${r.can_nang || "--"} kg | CC: ${r.chieu_cao || "--"} cm`
        ].join('<br style="mso-data-placement:same-cell;"/>');

        const clsList = r.cls_orders || [];
        const clsTextHtml = clsList.length === 0
            ? `<span style="color:#64748b; font-style:italic;">Không chỉ định</span>`
            : clsList.map((c, i) => `• ${i + 1}. <b>${escapeDoctorHtml(c.ten_dich_vu_cls)}</b>: ${escapeDoctorHtml(c.ket_qua_cls || "Chưa có KQ")}`)
                .join('<br style="mso-data-placement:same-cell;"/>');

        const presList = r.prescription_items || [];
        const presTextHtml = presList.length === 0
            ? `<span style="color:#64748b; font-style:italic;">Không kê đơn</span>`
            : presList.map((m, i) => {
                const outsideTag = isSavedItemBuyOutside(m) ? " [Mua ngoài - 0đ]" : "";
                return `• ${i + 1}. <b>${escapeDoctorHtml(m.ten_thuoc || m.ma_thuoc)}</b> (${m.so_luong} ${escapeDoctorHtml(m.don_vi_tinh || "Viên")})${outsideTag} — ${escapeDoctorHtml(m.lieu_dung_huong_dan || "")}`;
            }).join('<br style="mso-data-placement:same-cell;"/>');

        const isDone = r.trang_thai_hang_doi === "HoanTat";
        const rowBg = idx % 2 === 1 ? "#f8fafc" : "#ffffff";

        return `
            <tr style="background:${rowBg}; page-break-inside:avoid;">
                <td style="padding:7px 5px; border:1px solid #cbd5e1; text-align:center; vertical-align:top; font-weight:bold;">${idx + 1}</td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top;">
                    <b style="color:#0f766e;">#${escapeDoctorHtml(r.ma_ho_so_kham)}</b> (STT #${r.so_thu_tu_kham || 1})<br style="mso-data-placement:same-cell;"/>
                    <b>${escapeDoctorHtml(recDate)}</b>${recTime ? ` (${escapeDoctorHtml(recTime)})` : ""}<br style="mso-data-placement:same-cell;"/>
                    <span style="color:#475569;">Phòng ${escapeDoctorHtml(r.so_phong || "P102")}</span>
                </td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top;">
                    <b style="text-transform:uppercase; color:#0f172a;">${escapeDoctorHtml(r.ten_benh_nhan || "-")}</b> (#${escapeDoctorHtml(r.ma_benh_nhan || "-")})<br style="mso-data-placement:same-cell;"/>
                    NS: ${r.ngay_sinh ? escapeDoctorHtml(String(r.ngay_sinh).substring(0, 10)) : "-"} (${escapeDoctorHtml(r.gioi_tinh || "-")})<br style="mso-data-placement:same-cell;"/>
                    SĐT: <span style="mso-number-format:'\\@';">${escapeDoctorHtml(r.so_dien_thoai || "-")}</span> | VNeID: <span style="mso-number-format:'\\@';">${escapeDoctorHtml(r.vneid || "-")}</span><br style="mso-data-placement:same-cell;"/>
                    BHYT: <b style="color:#047857; mso-number-format:'\\@';">${escapeDoctorHtml(r.so_the_bhyt || "Không có")}</b>
                </td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top; mso-number-format:'\\@'; font-size:10.5px;">
                    ${vitalsLines}
                </td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top;">
                    <b>Triệu chứng:</b> ${escapeDoctorHtml(r.trieu_chung_lam_sang || "-")}<br style="mso-data-placement:same-cell;"/>
                    <b>Chẩn đoán:</b> <b style="color:#047857;">${escapeDoctorHtml(r.ket_luan_chan_doan || "Đang khám")}</b><br style="mso-data-placement:same-cell;"/>
                    <span style="color:#64748b;">Dị ứng/BN: ${escapeDoctorHtml(r.tien_su_di_ung_benh_nen || "Không có")}</span>
                </td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top; font-size:10.5px;">
                    ${clsTextHtml}
                </td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top; font-size:10.5px;">
                    ${presTextHtml}
                    ${r.loi_dan_bac_si ? `<br style="mso-data-placement:same-cell;"/><b style="color:#0f766e;">Lời dặn:</b> ${escapeDoctorHtml(r.loi_dan_bac_si).replace(/\n/g, '<br style="mso-data-placement:same-cell;"/>')}` : ""}
                </td>
                <td style="padding:7px 6px; border:1px solid #cbd5e1; vertical-align:top; text-align:center;">
                    <b style="color:${isDone ? "#047857" : "#b45309"};">${escapeDoctorHtml(getRecordStatusLabelVi(r.trang_thai_hang_doi))}</b><br style="mso-data-placement:same-cell;"/>
                    <span style="color:#475569;">Tái khám: ${r.ngay_hen_tai_kham ? escapeDoctorHtml(formatDmyFromYmdDoctor(String(r.ngay_hen_tai_kham).substring(0, 10))) : "Không"}</span>
                </td>
            </tr>
        `;
    }).join("");

    return `
        <div style="font-family: Arial, sans-serif; color: #0f172a; font-size: 11.5px; line-height: 1.4;">
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:10px;">
                <tr>
                    <td colspan="4" style="vertical-align:top; padding:2px 0;">
                        <div style="font-size:11px; font-weight:bold; color:#334155;">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                        <div style="font-size:13px; font-weight:800; color:#0f766e;">TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</div>
                        <div style="font-size:10.5px; color:#64748b;">Địa chỉ: Phường Hải Châu, TP. Đà Nẵng • ĐT: (0236) 3822 292</div>
                    </td>
                    <td colspan="4" style="vertical-align:top; text-align:right; padding:2px 0; font-size:11px; color:#334155;">
                        <div><b>Mẫu biểu: BA-${rangeInfo.scope === "WEEK" ? "TUAN" : "NGAY"}/TTYT-HC</b></div>
                        <div>Bác sĩ phụ trách: <b>${escapeDoctorHtml(docName)}</b> (${escapeDoctorHtml(deptLabel)})</div>
                        <div>Thời điểm xuất: <b>${escapeDoctorHtml(exportedAt)}</b></div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:12px;">
                <tr>
                    <td colspan="8" style="text-align:center; padding:10px 8px; background:#f0fdfa; border:1px solid #99f6e4;">
                        <div style="font-size:15.5px; font-weight:800; color:#0f172a; text-transform:uppercase;">
                            SỔ TỔNG HỢP HỒ SƠ BỆNH ÁN KHÁM BỆNH — ${escapeDoctorHtml(rangeInfo.label.toUpperCase())}
                        </div>
                        <div style="font-size:11px; color:#0f766e; font-weight:bold; margin-top:4px;">
                            Tổng hồ sơ: ${totalRecords} bệnh án  |  Hoàn tất: ${doneCount}  •  Có BHYT: ${bhytCount}  •  Chỉ định CLS: ${totalClsCount}  •  Có kê đơn thuốc: ${totalPresCount}
                        </div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11px;">
                <thead>
                    <tr style="background:#0f766e; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px 5px; border:1px solid #0f766e; width:34px; text-align:center;">STT</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:115px; text-align:left;">Hồ Sơ / Ngày Khám</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:195px; text-align:left;">Thông Tin Bệnh Nhân</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:155px; text-align:left;">Chỉ Số Sinh Hiệu</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:195px; text-align:left;">Triệu Chứng & Chẩn Đoán</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:175px; text-align:left;">Cận Lâm Sàng (CLS)</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:235px; text-align:left;">Đơn Thuốc & Lời Dặn</th>
                        <th style="padding:7px 6px; border:1px solid #0f766e; width:105px; text-align:center;">Trạng Thái / Tái Khám</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml}
                </tbody>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-top:18px; font-size:11.5px; page-break-inside:avoid;">
                <tr>
                    <td colspan="4" style="text-align:center; padding:8px; vertical-align:top;">
                        <b>TRƯỞNG KHOA / BAN GIÁM ĐỐC DUYỆT</b><br/>
                        <span style="font-size:10.5px; color:#64748b; font-style:italic;">(Ký tên, đóng dấu)</span><br/><br/><br/>
                        <b>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</b>
                    </td>
                    <td colspan="4" style="text-align:center; padding:8px; vertical-align:top;">
                        <span style="font-size:10.5px; font-style:italic;">Đà Nẵng, ${escapeDoctorHtml(ngayKy)}</span><br/>
                        <b>BÁC SĨ LẬP SỔ BỆNH ÁN</b><br/>
                        <span style="font-size:10.5px; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên)</span><br/><br/><br/>
                        <b style="color:#0f766e;">${escapeDoctorHtml(docName)}</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

/**
 * Xuất file Excel (.xls) danh sách bệnh án trong 1 ngày hoặc 1 tuần
 */
function exportDoctorRecordsExcel() {
    if (!cachedDoctorData) return;
    const rangeInfo = getDoctorExportRangeInfo();
    const records = getDoctorRecordsForExportRange(rangeInfo);

    if (records.length === 0) {
        showDoctorNoticeModal(
            "Không Có Bệnh Án Trong Kỳ",
            `Không tìm thấy hồ sơ bệnh án nào trong <b>${escapeDoctorHtml(rangeInfo.label)}</b> để xuất file Excel!`,
            true
        );
        return;
    }

    const bodyHtml = buildDoctorPeriodRecordsReportHtml(records, rangeInfo);
    const sheetName = rangeInfo.scope === "WEEK" ? "Benh_An_Tuan" : "Benh_An_Ngay";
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
                            <x:Name>${sheetName}</x:Name>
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
    link.download = `Benh_An_Bac_Si_${rangeInfo.fileTag}.xls`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Xuất file PDF (khổ A4 ngang) danh sách bệnh án trong 1 ngày hoặc 1 tuần
 */
function exportDoctorRecordsPdf() {
    if (!cachedDoctorData) return;
    const rangeInfo = getDoctorExportRangeInfo();
    const records = getDoctorRecordsForExportRange(rangeInfo);

    if (records.length === 0) {
        showDoctorNoticeModal(
            "Không Có Bệnh Án Trong Kỳ",
            `Không tìm thấy hồ sơ bệnh án nào trong <b>${escapeDoctorHtml(rangeInfo.label)}</b> để xuất file PDF!`,
            true
        );
        return;
    }

    const bodyHtml = buildDoctorPeriodRecordsReportHtml(records, rangeInfo);
    const printWin = window.open("", "_blank", "width=1180,height=800");
    if (!printWin) {
        showDoctorNoticeModal("Trình Duyệt Chặn Cửa Sổ In", "Vui lòng cho phép mở cửa sổ bật lên (Pop-up) để xuất file PDF!", true);
        return;
    }

    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="utf-8"/>
            <title>Benh_An_Bac_Si_${rangeInfo.fileTag} - TTYT Phường Hải Châu</title>
            <style>
                @page { size: A4 landscape; margin: 10mm; }
                body { margin: 0; padding: 14px; background: #ffffff; font-family: Arial, sans-serif; color: #0f172a; }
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
                    <b>Xuất PDF Sổ Bệnh Án (${escapeDoctorHtml(rangeInfo.label)} • ${records.length} bệnh án)</b> —
                    Trong hộp thoại in, chọn máy in đích <b>"Lưu dưới dạng PDF / Save as PDF"</b>.
                </div>
                <button type="button" onclick="window.print()">Lưu PDF / In ngay</button>
            </div>
            ${bodyHtml}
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

function openRecordFromLookup(maHoSoKham) {
    openReadOnlyRecordModal(maHoSoKham);
}

function ensureReadOnlyRecordModalDOM() {
    if (document.getElementById("doctor-readonly-record-modal")) return;

    const modal = document.createElement("div");
    modal.id = "doctor-readonly-record-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm hidden items-center justify-center p-4";
    modal.addEventListener("click", (e) => {
        if (e.target === modal) closeReadOnlyRecordModal();
    });

    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-sky-200 animate-[fadeIn_0.18s_ease-out]">
            <div class="px-6 py-4 bg-gradient-to-r from-teal-700 to-sky-700 text-white flex items-center justify-between gap-3 shrink-0">
                <div class="flex items-center gap-2.5">
                    <span class="material-symbols-outlined text-2xl">description</span>
                    <div>
                        <h3 id="ro-rec-title" class="font-heading font-extrabold text-base">Chi Tiết Hồ Sơ Bệnh Án</h3>
                        <p id="ro-rec-subtitle" class="text-[11px] text-teal-100">Chế độ chỉ xem • Không thể thêm, sửa hoặc xóa dữ liệu</p>
                    </div>
                </div>
                <button type="button" onclick="closeReadOnlyRecordModal()"
                        class="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">close</span>
                </button>
            </div>

            <div id="ro-rec-body" class="p-6 overflow-y-auto space-y-5 text-xs flex-1 bg-slate-50/60"></div>

            <div class="px-6 py-3.5 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
                <span class="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                    <span class="material-symbols-outlined text-sm text-sky-600">lock</span>
                    Hồ sơ đang ở chế độ chỉ đọc (Read-only)
                </span>
                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" onclick="exportDoctorRecordWord(currentReadOnlyRecordId)"
                            class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center gap-1.5 transition">
                        <span class="material-symbols-outlined text-sm">description</span>
                        <span>Tải file Word (.doc)</span>
                    </button>
                    <button type="button" onclick="printDoctorMedicalRecord(currentReadOnlyRecordId)"
                            class="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs inline-flex items-center gap-1.5 transition">
                        <span class="material-symbols-outlined text-sm">print</span>
                        <span>In / Xuất PDF</span>
                    </button>
                    <button type="button" onclick="closeReadOnlyRecordModal()"
                            class="px-5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs transition">
                        Đóng lại
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function openReadOnlyRecordModal(maHoSoKham) {
    if (!cachedDoctorData) return;
    const rec = (cachedDoctorData.queue_records || []).find(r => String(r.ma_ho_so_kham) === String(maHoSoKham));
    if (!rec) return;

    currentReadOnlyRecordId = rec.ma_ho_so_kham;
    ensureReadOnlyRecordModalDOM();

    document.getElementById("ro-rec-title").textContent = `Hồ Sơ Bệnh Án #${rec.ma_ho_so_kham} (STT #${rec.so_thu_tu_kham || 1})`;
    document.getElementById("ro-rec-subtitle").textContent =
        `Bệnh nhân: ${rec.ten_benh_nhan || "-"} • Phòng ${rec.so_phong || "-"} (${rec.ten_khoa || ""}) • Chế độ chỉ xem`;

    const clsOrders = rec.cls_orders || [];
    const clsHtml = clsOrders.length === 0
        ? `<div class="p-3 rounded-xl bg-white border border-slate-200 text-slate-400 italic">Không có chỉ định Cận lâm sàng.</div>`
        : clsOrders.map(c => {
            const imgs = (c.images || []).length > 0
                ? `<div class="flex flex-wrap gap-2 mt-2">` +
                    c.images.map(img => `
                        <a href="${img.duong_dan_anh_cls}" target="_blank" class="block">
                            <img src="${img.duong_dan_anh_cls}" class="w-20 h-20 object-cover rounded-lg border border-indigo-200 hover:scale-105 transition"/>
                        </a>
                    `).join("") +
                  `</div>`
                : "";
            return `
                <div class="p-3 rounded-xl bg-white border border-slate-200 space-y-1">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-bold text-indigo-900">${escapeDoctorHtml(c.ten_dich_vu_cls)} (#${escapeDoctorHtml(c.ma_chi_dinh_cls)})</span>
                        <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-bold text-[10px]">${escapeDoctorHtml(c.trang_thai_thuc_hien || "")}</span>
                    </div>
                    <p class="text-slate-700"><b>Kết quả:</b> ${escapeDoctorHtml(c.ket_qua_cls || "Chưa có kết quả")}</p>
                    ${imgs}
                </div>
            `;
        }).join("");

    const presItems = rec.prescription_items || [];
    const presHtml = presItems.length === 0
        ? `<div class="p-3 rounded-xl bg-white border border-slate-200 text-slate-400 italic">Chưa có đơn thuốc được kê cho hồ sơ này.</div>`
        : `
            <div class="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                <table class="w-full text-left border-collapse text-xs">
                    <thead>
                        <tr class="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                            <th class="p-2.5">Tên thuốc</th>
                            <th class="p-2.5 text-center">Số lượng</th>
                            <th class="p-2.5">Liều dùng & hướng dẫn</th>
                            <th class="p-2.5 text-right">Đơn giá</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-100">
                        ${presItems.map(item => {
                            const buyOutside = isSavedItemBuyOutside(item);
                            return `
                                <tr class="${buyOutside ? "bg-amber-50/70" : ""}">
                                    <td class="p-2.5 font-bold text-slate-900">
                                        ${escapeDoctorHtml(item.ten_thuoc || item.ma_thuoc)}
                                        ${buyOutside ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">Cần mua ngoài</span>` : ""}
                                        <div class="text-[10px] font-normal text-slate-500">${escapeDoctorHtml(item.hoat_chat || "")}</div>
                                    </td>
                                    <td class="p-2.5 text-center font-bold text-teal-700">${item.so_luong} ${escapeDoctorHtml(item.don_vi_tinh || "")}</td>
                                    <td class="p-2.5 text-slate-700">${escapeDoctorHtml(item.lieu_dung_huong_dan || "-")}</td>
                                    <td class="p-2.5 text-right font-semibold ${buyOutside ? "text-amber-700" : ""}">
                                        ${buyOutside ? "0đ (Mua ngoài)" : `${Number(item.don_gia_luc_ke || 0).toLocaleString("vi-VN")}đ`}
                                    </td>
                                </tr>
                            `;
                        }).join("")}
                    </tbody>
                </table>
            </div>
        `;

    document.getElementById("ro-rec-body").innerHTML = `
        <div class="p-4 rounded-xl bg-white border border-slate-200 space-y-2">
            <h4 class="font-heading font-bold text-sm text-teal-900 border-b border-slate-100 pb-2">1. Thông Tin Hành Chính & Khám Bệnh</h4>
            <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div><span class="text-slate-500">Họ tên:</span> <b class="text-slate-900 uppercase">${escapeDoctorHtml(rec.ten_benh_nhan || "-")}</b></div>
                <div><span class="text-slate-500">Mã BN:</span> <b class="text-teal-700">#${escapeDoctorHtml(rec.ma_benh_nhan || "-")}</b></div>
                <div><span class="text-slate-500">VNeID:</span> <b class="font-mono text-indigo-700">${escapeDoctorHtml(rec.vneid || "-")}</b></div>
                <div><span class="text-slate-500">Ngày sinh / GT:</span> <b>${rec.ngay_sinh ? String(rec.ngay_sinh).substring(0, 10) : "-"} (${escapeDoctorHtml(rec.gioi_tinh || "-")})</b></div>
                <div><span class="text-slate-500">SĐT:</span> <b>${escapeDoctorHtml(rec.so_dien_thoai || "-")}</b></div>
                <div><span class="text-slate-500">Thẻ BHYT:</span> <b class="text-emerald-700">${escapeDoctorHtml(rec.so_the_bhyt || "Không có")}</b></div>
                <div><span class="text-slate-500">Bác sĩ khám:</span> <b>${escapeDoctorHtml(rec.ten_bac_si || "-")}</b></div>
                <div><span class="text-slate-500">Tiếp nhận:</span> <b>${escapeDoctorHtml(rec.thoi_gian_tiep_nhan || "-")}</b></div>
                <div><span class="text-slate-500">Trạng thái:</span> <span class="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 font-bold text-[10px]">${escapeDoctorHtml(rec.trang_thai_hang_doi || "-")}</span></div>
            </div>
        </div>

        <div class="p-4 rounded-xl bg-white border border-slate-200 space-y-2.5">
            <h4 class="font-heading font-bold text-sm text-teal-900 border-b border-slate-100 pb-2">2. Chỉ Số Sinh Hiệu</h4>
            <div class="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center">
                <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[10px] text-slate-500">Mạch</div><div class="font-extrabold text-teal-700">${rec.mach || "--"} l/p</div></div>
                <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[10px] text-slate-500">Nhiệt độ</div><div class="font-extrabold text-amber-600">${rec.nhiet_do || "--"} °C</div></div>
                <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[10px] text-slate-500">Huyết áp</div><div class="font-extrabold text-rose-600">${rec.huyet_ap || "--"}</div></div>
                <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[10px] text-slate-500">Nhịp thở</div><div class="font-extrabold text-slate-800">${rec.nhip_tho || "--"} l/p</div></div>
                <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[10px] text-slate-500">Cân nặng</div><div class="font-extrabold text-slate-800">${rec.can_nang || "--"} kg</div></div>
                <div class="p-2 rounded-lg bg-slate-50 border border-slate-200"><div class="text-[10px] text-slate-500">Chiều cao</div><div class="font-extrabold text-slate-800">${rec.chieu_cao || "--"} cm</div></div>
            </div>
        </div>

        <div class="p-4 rounded-xl bg-white border border-slate-200 space-y-2">
            <h4 class="font-heading font-bold text-sm text-teal-900 border-b border-slate-100 pb-2">3. Khám Lâm Sàng & Kết Luận Chẩn Đoán</h4>
            <p><span class="font-bold text-rose-700">Tiền sử dị ứng / Bệnh nền:</span> ${escapeDoctorHtml(rec.tien_su_di_ung_benh_nen || "Không có")}</p>
            <p><span class="font-bold text-slate-700">Triệu chứng lâm sàng:</span> ${escapeDoctorHtml(rec.trieu_chung_lam_sang || "-")}</p>
            <p><span class="font-bold text-emerald-800">Kết luận chẩn đoán:</span> <b class="text-emerald-700">${escapeDoctorHtml(rec.ket_luan_chan_doan || "Chưa kết luận")}</b></p>
            <p class="whitespace-pre-line"><span class="font-bold text-slate-700">Lời dặn của Bác sĩ:</span> ${escapeDoctorHtml(rec.loi_dan_bac_si || "-")}</p>
            <p><span class="font-bold text-slate-700">Ngày hẹn tái khám:</span> ${escapeDoctorHtml(rec.ngay_hen_tai_kham || "Không hẹn")}</p>
        </div>

        <div class="space-y-2">
            <h4 class="font-heading font-bold text-sm text-indigo-900">4. Chỉ Định & Kết Quả Cận Lâm Sàng (${clsOrders.length})</h4>
            ${clsHtml}
        </div>

        <div class="space-y-2">
            <h4 class="font-heading font-bold text-sm text-teal-900">5. Đơn Thuốc Điều Trị Ngoại Trú (${presItems.length} loại thuốc)</h4>
            ${presHtml}
        </div>
    `;

    const modal = document.getElementById("doctor-readonly-record-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeReadOnlyRecordModal() {
    currentReadOnlyRecordId = null;
    const modal = document.getElementById("doctor-readonly-record-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

/**
 * Dựng nội dung HTML chuẩn mẫu Bệnh án ngoại trú A4 (dùng chung cho Xuất Word .doc và In/Xuất PDF 1 bệnh nhân)
 */
function buildPrintableMedicalRecordHtml(rec) {
    const clsOrders = rec.cls_orders || [];
    const presItems = rec.prescription_items || [];
    const now = new Date();
    const ngayIn = `Ngày ${String(now.getDate()).padStart(2, "0")} tháng ${String(now.getMonth() + 1).padStart(2, "0")} năm ${now.getFullYear()}`;
    const docName = rec.ten_bac_si || (getCurrentUser()?.ho_ten) || "Bác sĩ phụ trách";

    const clsRowsHtml = clsOrders.length === 0
        ? `<tr><td colspan="4" style="padding:8px; border:1px solid #94a3b8; text-align:center; color:#64748b; font-style:italic;">Không có chỉ định Cận lâm sàng</td></tr>`
        : clsOrders.map((c, idx) => `
            <tr>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">${idx + 1}</td>
                <td style="padding:7px; border:1px solid #94a3b8;"><b>${escapeDoctorHtml(c.ten_dich_vu_cls)}</b> (#${escapeDoctorHtml(c.ma_chi_dinh_cls)})</td>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">Phòng ${escapeDoctorHtml(c.phong_cls || "P201")}</td>
                <td style="padding:7px; border:1px solid #94a3b8;">${escapeDoctorHtml(c.ket_qua_cls || "Chưa có kết quả")}</td>
            </tr>
        `).join("");

    let tongTienThuoc = 0;
    const presRowsHtml = presItems.length === 0
        ? `<tr><td colspan="5" style="padding:8px; border:1px solid #94a3b8; text-align:center; color:#64748b; font-style:italic;">Không có đơn thuốc kê đơn</td></tr>`
        : presItems.map((item, idx) => {
            const buyOutside = isSavedItemBuyOutside(item);
            const thanhTien = buyOutside ? 0 : (Number(item.so_luong || 0) * Number(item.don_gia_luc_ke || 0));
            tongTienThuoc += thanhTien;
            return `
                <tr style="${buyOutside ? "background:#fffbeb;" : ""}">
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">${idx + 1}</td>
                    <td style="padding:7px; border:1px solid #94a3b8;">
                        <b>${escapeDoctorHtml(item.ten_thuoc || item.ma_thuoc)}</b>
                        ${buyOutside ? ` <span style="color:#b45309; font-weight:bold; font-size:10.5pt;">(Hết kho - Cần mua ngoài)</span>` : ""}
                        ${item.hoat_chat ? `<br/><span style="font-size:11px; color:#475569;">(${escapeDoctorHtml(item.hoat_chat)})</span>` : ""}
                    </td>
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:center;"><b>${item.so_luong}</b> ${escapeDoctorHtml(item.don_vi_tinh || "")}</td>
                    <td style="padding:7px; border:1px solid #94a3b8;">${escapeDoctorHtml(item.lieu_dung_huong_dan || "-")}</td>
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:right; ${buyOutside ? "color:#b45309; font-weight:bold;" : ""}">
                        ${buyOutside ? "0đ (Mua ngoài)" : `${thanhTien.toLocaleString("vi-VN")}đ`}
                    </td>
                </tr>
            `;
        }).join("") + `
            <tr style="background:#f8fafc; font-weight:bold;">
                <td colspan="4" style="padding:7px; border:1px solid #94a3b8; text-align:right;">Tổng tiền thuốc tính viện phí:</td>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:right; color:#0f766e;">${tongTienThuoc.toLocaleString("vi-VN")}đ</td>
            </tr>
        `;

    return `
        <div style="font-family: 'Times New Roman', Times, serif; color: #0f172a; font-size: 13pt; line-height: 1.45;">
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; margin-bottom:14px;">
                <tr>
                    <td width="58%" style="vertical-align:top;">
                        <div style="font-size:11pt; font-weight:bold;">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                        <div style="font-size:12pt; font-weight:bold; color:#0f766e;">TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</div>
                        <div style="font-size:10pt; color:#475569;">Địa chỉ: Phường Hải Châu, TP. Đà Nẵng • ĐT: (0236) 3822 292</div>
                    </td>
                    <td width="42%" style="vertical-align:top; text-align:right; font-size:11pt;">
                        <div><b>Mã hồ sơ:</b> #${escapeDoctorHtml(rec.ma_ho_so_kham)}</div>
                        <div><b>STT khám:</b> #${escapeDoctorHtml(rec.so_thu_tu_kham || 1)}</div>
                        <div><b>Ngày khám:</b> ${escapeDoctorHtml(extractRecordDateYmd(rec) || "-")}</div>
                    </td>
                </tr>
            </table>

            <div style="text-align:center; margin:14px 0 18px;">
                <div style="font-size:16pt; font-weight:bold; text-transform:uppercase;">HỒ SƠ BỆNH ÁN KHÁM CHỮA BỆNH NGOẠI TRÚ</div>
                <div style="font-size:11.5pt; font-weight:bold; color:#0f766e; margin-top:4px;">
                    ${escapeDoctorHtml(rec.ten_khoa || "Khoa Khám Bệnh")} — Phòng ${escapeDoctorHtml(rec.so_phong || "P102")}
                </div>
            </div>

            <div style="font-weight:bold; font-size:12.5pt; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:3px;">
                I. THÔNG TIN HÀNH CHÍNH BỆNH NHÂN
            </div>
            <table width="100%" cellpadding="4" cellspacing="0" style="border-collapse:collapse; font-size:12pt; margin-bottom:14px;">
                <tr>
                    <td width="50%"><b>Họ và tên:</b> <span style="text-transform:uppercase;">${escapeDoctorHtml(rec.ten_benh_nhan || "-")}</span></td>
                    <td width="50%"><b>Mã bệnh nhân:</b> #${escapeDoctorHtml(rec.ma_benh_nhan || "-")}</td>
                </tr>
                <tr>
                    <td><b>Ngày sinh:</b> ${rec.ngay_sinh ? escapeDoctorHtml(String(rec.ngay_sinh).substring(0, 10)) : "-"}  |  <b>Giới tính:</b> ${escapeDoctorHtml(rec.gioi_tinh || "-")}</td>
                    <td><b>Số định danh VNeID:</b> ${escapeDoctorHtml(rec.vneid || "-")}</td>
                </tr>
                <tr>
                    <td><b>Số điện thoại:</b> ${escapeDoctorHtml(rec.so_dien_thoai || "-")}</td>
                    <td><b>Số thẻ BHYT:</b> ${escapeDoctorHtml(rec.so_the_bhyt || "Không có BHYT")}</td>
                </tr>
                <tr>
                    <td colspan="2"><b>Địa chỉ:</b> ${escapeDoctorHtml(rec.dia_chi || "Phường Hải Châu, TP. Đà Nẵng")}</td>
                </tr>
                <tr>
                    <td colspan="2"><b>Tiền sử dị ứng / Bệnh nền:</b> ${escapeDoctorHtml(rec.tien_su_di_ung_benh_nen || "Không có")}</td>
                </tr>
            </table>

            <div style="font-weight:bold; font-size:12.5pt; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:3px;">
                II. CHỈ SỐ SINH HIỆU (KHÁM SÀNG LỌC)
            </div>
            <table width="100%" cellpadding="6" cellspacing="0" style="border-collapse:collapse; font-size:11.5pt; text-align:center; margin-bottom:14px;">
                <tr style="background:#f1f5f9; font-weight:bold;">
                    <td style="border:1px solid #94a3b8;">Mạch</td>
                    <td style="border:1px solid #94a3b8;">Nhiệt độ</td>
                    <td style="border:1px solid #94a3b8;">Huyết áp</td>
                    <td style="border:1px solid #94a3b8;">Nhịp thở</td>
                    <td style="border:1px solid #94a3b8;">Cân nặng</td>
                    <td style="border:1px solid #94a3b8;">Chiều cao</td>
                </tr>
                <tr>
                    <td style="border:1px solid #94a3b8;"><b>${rec.mach || "--"}</b> lần/phút</td>
                    <td style="border:1px solid #94a3b8;"><b>${rec.nhiet_do || "--"}</b> °C</td>
                    <td style="border:1px solid #94a3b8;"><b>${rec.huyet_ap || "--"}</b> mmHg</td>
                    <td style="border:1px solid #94a3b8;"><b>${rec.nhip_tho || "--"}</b> lần/phút</td>
                    <td style="border:1px solid #94a3b8;"><b>${rec.can_nang || "--"}</b> kg</td>
                    <td style="border:1px solid #94a3b8;"><b>${rec.chieu_cao || "--"}</b> cm</td>
                </tr>
            </table>

            <div style="font-weight:bold; font-size:12.5pt; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:3px;">
                III. KHÁM LÂM SÀNG & KẾT LUẬN CHẨN ĐOÁN
            </div>
            <div style="font-size:12pt; margin-bottom:14px;">
                <p style="margin:4px 0;"><b>Triệu chứng lâm sàng:</b> ${escapeDoctorHtml(rec.trieu_chung_lam_sang || "-")}</p>
                <p style="margin:4px 0;"><b>Kết luận chẩn đoán:</b> <b>${escapeDoctorHtml(rec.ket_luan_chan_doan || "Chưa kết luận")}</b></p>
                <p style="margin:4px 0; white-space:pre-line;"><b>Lời dặn của Bác sĩ:</b> ${escapeDoctorHtml(rec.loi_dan_bac_si || "-")}</p>
                <p style="margin:4px 0;"><b>Ngày hẹn tái khám:</b> ${escapeDoctorHtml(rec.ngay_hen_tai_kham || "Không hẹn tái khám")}</p>
            </div>

            <div style="font-weight:bold; font-size:12.5pt; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:3px;">
                IV. CHỈ ĐỊNH & KẾT QUẢ CẬN LÂM SÀNG (${clsOrders.length})
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:11.5pt; margin-bottom:14px;">
                <thead>
                    <tr style="background:#f1f5f9; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #94a3b8; width:8%;">STT</th>
                        <th style="padding:7px; border:1px solid #94a3b8; text-align:left; width:34%;">Tên dịch vụ Cận lâm sàng</th>
                        <th style="padding:7px; border:1px solid #94a3b8; width:16%;">Phòng</th>
                        <th style="padding:7px; border:1px solid #94a3b8; text-align:left;">Kết quả mô tả</th>
                    </tr>
                </thead>
                <tbody>${clsRowsHtml}</tbody>
            </table>

            <div style="font-weight:bold; font-size:12.5pt; margin-bottom:6px; border-bottom:1px solid #cbd5e1; padding-bottom:3px;">
                V. ĐƠN THUỐC ĐIỀU TRỊ NGOẠI TRÚ (${presItems.length} loại thuốc)
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:11.5pt; margin-bottom:22px;">
                <thead>
                    <tr style="background:#f1f5f9; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #94a3b8; width:7%;">STT</th>
                        <th style="padding:7px; border:1px solid #94a3b8; text-align:left; width:30%;">Tên thuốc & Hoạt chất</th>
                        <th style="padding:7px; border:1px solid #94a3b8; width:15%;">Số lượng</th>
                        <th style="padding:7px; border:1px solid #94a3b8; text-align:left;">Liều dùng & Cách uống</th>
                        <th style="padding:7px; border:1px solid #94a3b8; text-align:right; width:18%;">Thành tiền</th>
                    </tr>
                </thead>
                <tbody>${presRowsHtml}</tbody>
            </table>

            <table width="100%" cellpadding="4" cellspacing="0" style="border-collapse:collapse; margin-top:16px; font-size:12pt;">
                <tr>
                    <td width="50%" style="text-align:center; vertical-align:top;">
                        <b>NGƯỜI BỆNH / NGƯỜI NHÀ</b><br/>
                        <span style="font-size:10.5pt; font-style:italic;">(Ký, ghi rõ họ tên)</span>
                    </td>
                    <td width="50%" style="text-align:center; vertical-align:top;">
                        <span style="font-size:11pt; font-style:italic;">Đà Nẵng, ${ngayIn}</span><br/>
                        <b>BÁC SĨ KHÁM BỆNH</b><br/>
                        <span style="font-size:10.5pt; font-style:italic;">(Ký, ghi rõ họ tên)</span><br/><br/><br/><br/>
                        <b>${escapeDoctorHtml(docName)}</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

/**
 * Tải trực tiếp File Bệnh Án dạng Word (.doc) cho 1 bệnh nhân
 */
function exportDoctorRecordWord(maHoSoKham) {
    if (!cachedDoctorData || !maHoSoKham) return;
    const rec = (cachedDoctorData.queue_records || []).find(r => String(r.ma_ho_so_kham) === String(maHoSoKham));
    if (!rec) {
        showDoctorNoticeModal("Không Tìm Thấy Hồ Sơ", `Không tìm thấy hồ sơ #${maHoSoKham} để xuất file!`, true);
        return;
    }

    const bodyHtml = buildPrintableMedicalRecordHtml(rec);
    const wordDoc = `
        <html xmlns:o="urn:schemas-microsoft-com:office:office"
              xmlns:w="urn:schemas-microsoft-com:office:word"
              xmlns="http://www.w3.org/TR/REC-html40">
        <head>
            <meta charset="utf-8"/>
            <title>Ho_So_Benh_An_${rec.ma_ho_so_kham}</title>
            <style>
                @page { size: A4 portrait; margin: 18mm 16mm; }
                body { margin: 0; padding: 0; }
            </style>
        </head>
        <body>${bodyHtml}</body>
        </html>
    `;

    const blob = new Blob(["\uFEFF" + wordDoc], { type: "application/msword;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Benh_An_${rec.ma_ho_so_kham}_${rec.ma_benh_nhan || "BN"}.doc`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Mở cửa sổ In / Lưu PDF Bệnh Án chuẩn khổ A4 cho 1 bệnh nhân
 */
function printDoctorMedicalRecord(maHoSoKham) {
    if (!cachedDoctorData || !maHoSoKham) return;
    const rec = (cachedDoctorData.queue_records || []).find(r => String(r.ma_ho_so_kham) === String(maHoSoKham));
    if (!rec) return;

    const bodyHtml = buildPrintableMedicalRecordHtml(rec);
    const printWin = window.open("", "_blank", "width=900,height=780");
    if (!printWin) {
        window.print();
        return;
    }

    printWin.document.write(`
        <!DOCTYPE html>
        <html lang="vi">
        <head>
            <meta charset="utf-8"/>
            <title>Hồ Sơ Bệnh Án #${rec.ma_ho_so_kham} - ${rec.ten_benh_nhan || ""}</title>
            <style>
                @page { size: A4 portrait; margin: 16mm; }
                body { margin: 0; padding: 16px; background: #fff; }
            </style>
        </head>
        <body>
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

async function openPatientHistoryModal() {
    if (!currentSelectedRecord) {
        showDoctorNoticeModal("Chưa Chọn Bệnh Nhân", "Vui lòng chọn một bệnh nhân từ Danh sách chờ khám để xem lịch sử khám cũ!", true);
        return;
    }

    const modal = document.getElementById("patient-history-modal");
    const listBox = document.getElementById("patient-history-list");
    const titleEl = document.getElementById("history-modal-title");

    if (titleEl) {
        titleEl.textContent = `Lịch Sử Khám: ${currentSelectedRecord.ten_benh_nhan} (Mã BN: #${currentSelectedRecord.ma_benh_nhan})`;
    }
    if (listBox) {
        listBox.innerHTML = `<div class="p-4 text-center text-slate-400">Đang tải lịch sử khám từ MySQL...</div>`;
    }
    if (modal) modal.classList.remove("hidden");

    try {
        const res = await fetch(`${DOCTOR_API_BASE}/patient-history/${encodeURIComponent(currentSelectedRecord.ma_benh_nhan)}`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        const history = data.history || [];

        if (history.length === 0) {
            listBox.innerHTML = `<div class="p-4 text-center text-slate-500">Bệnh nhân chưa có lịch sử khám cũ.</div>`;
            return;
        }

        listBox.innerHTML = history.map(h => `
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <div class="flex items-center justify-between">
                    <span class="font-bold text-teal-700">Hồ sơ #${h.ma_ho_so_kham} • Phòng ${h.so_phong || "P102"} (${h.ten_khoa || ""})</span>
                    <span class="text-[11px] text-slate-500">${h.thoi_gian_tiep_nhan || ""}</span>
                </div>
                <p><b>Triệu chứng:</b> ${escapeDoctorHtml(h.trieu_chung_lam_sang || "-")}</p>
                <p><b>Chẩn đoán:</b> <span class="text-emerald-700 font-bold">${escapeDoctorHtml(h.ket_luan_chan_doan || "Đang khám")}</span></p>
                <p><b>Lời dặn BS:</b> ${escapeDoctorHtml(h.loi_dan_bac_si || "-")}</p>
            </div>
        `).join("");
    } catch (e) {
        listBox.innerHTML = `<div class="p-4 text-center text-rose-600">Không thể tải lịch sử khám của bệnh nhân.</div>`;
    }
}

function closePatientHistoryModal() {
    const modal = document.getElementById("patient-history-modal");
    if (modal) modal.classList.add("hidden");
}