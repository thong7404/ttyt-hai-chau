// =========================================================================
// CẤU HÌNH ĐỊA CHỈ API BACKEND LARAVEL (8000) & FASTAPI AI (8001)
// =========================================================================
const INDEX_API = {
    BASE_API_URL: "http://127.0.0.1:8000/api",
    LARAVEL_AUTH_URL: "http://127.0.0.1:8000/api",
    FASTAPI_CHAT_URL: "http://127.0.0.1:8001/api/ai/triage-chat"
};

const NOTIFICATION_API_BASE = "http://127.0.0.1:8000/api/notifications";

let symptomImageFiles = [];
let chatSessions = [];
let activeSessionId = null;
let cachedUserNotifications = [];

// Dữ liệu sống 100% từ MySQL (dùng chung cho Header, Trang chủ, Đặt lịch và Chatbot)
let liveDbData = {
    loaded: false,
    departments: [],
    deptByCode: {},
    rooms: [],
    doctors: [],
    doctorsByDept: {},
    clsServices: [],
    medicines: [],
    schedules: [],
    tablesCount: 0
};

let allSchedulesFromMySql = [];
let currentDoctorSchedules = [];
let availableDoctorDatesMap = new Map(); // ymd -> { shifts: Set, hasAvailable: boolean }
let bookingCalYear = new Date().getFullYear();
let bookingCalMonth = new Date().getMonth(); // 0 - 11

let activeHomeDoctorDeptFilter = "ALL";
let showAllHomeDoctors = false;

const DEPT_FEATURED_IMAGES = [
    "https://images.unsplash.com/photo-1584515979956-d9f6e5d09982?auto=format&fit=crop&w=500&q=80",
    "https://images.unsplash.com/photo-1631815588090-d4bfec5b1ccb?auto=format&fit=crop&w=500&q=80",
    "https://images.unsplash.com/photo-1579684385127-1ef15d508118?auto=format&fit=crop&w=500&q=80",
    "https://images.unsplash.com/photo-1576091160550-2173dba999ef?auto=format&fit=crop&w=500&q=80"
];

/**
 * 1. Hàm lấy thông tin người dùng đang đăng nhập từ localStorage
 */
function getCurrentUser() {
    try {
        const raw = localStorage.getItem("current_user");
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

/**
 * 2. Hàm đăng xuất tài khoản
 */
function logoutSystem() {
    localStorage.removeItem("current_user");
    localStorage.removeItem("demo_role");
    window.location.href = "login.html";
}

function escapeSafeHtml(str) {
    const div = document.createElement("div");
    div.textContent = String(str ?? "");
    return div.innerHTML;
}

function formatVnd(amount) {
    return Number(amount || 0).toLocaleString("vi-VN") + "đ";
}

/**
 * 3. Hàm nạp trực tiếp 2 file tĩnh header.html và footer.html vào #app-header và #app-footer
 */
async function loadHeaderAndFooterHtml() {
    const headerPlaceholder = document.getElementById("app-header");
    const footerPlaceholder = document.getElementById("app-footer");

    try {
        const [headerRes, footerRes] = await Promise.all([
            fetch("./header.html"),
            fetch("./footer.html")
        ]);

        if (headerRes.ok && headerPlaceholder) {
            headerPlaceholder.innerHTML = await headerRes.text();
        }
        if (footerRes.ok && footerPlaceholder) {
            footerPlaceholder.innerHTML = await footerRes.text();
        }
    } catch (err) {
        console.error("Không thể tải header.html hoặc footer.html:", err);
    }

    injectHeaderRecordLookupButton();
    renderHeaderAuthStatus();
}

/**
 * 4. Các hàm tiện ích xử lý ngày & ca trực của Bác sĩ
 */
function getTodayDateStr() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function getBookingShiftMeta(caTruc) {
    const norm = caTruc === "Toi" ? "Chieu" : caTruc;
    const map = {
        Sang:  { code: "Sang",  value: "Ca Sáng (07:00 - 11:30)",  shortLabel: "Sáng",  endHm: "11:30", order: 1 },
        Chieu: { code: "Chieu", value: "Ca Chiều (13:00 - 16:30)", shortLabel: "Chiều", endHm: "16:30", order: 2 },
        Dem:   { code: "Dem",   value: "Ca Đêm (16:30 - 07:00)",   shortLabel: "Đêm",   endHm: "23:59", order: 3 }
    };
    return map[norm] || map.Sang;
}

function isBookingShiftExpired(ymdStr, caTruc) {
    const todayStr = getTodayDateStr();
    if (!ymdStr || ymdStr < todayStr) return true;
    if (ymdStr > todayStr) return false;

    const meta = getBookingShiftMeta(caTruc);
    if (meta.code === "Dem") return false;

    const now = new Date();
    const currentHm = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    return currentHm >= meta.endHm;
}

function formatDisplayDateButton(ymdStr) {
    if (!ymdStr) return "-- Chọn ngày khám --";
    const d = new Date(ymdStr + "T00:00:00");
    if (isNaN(d.getTime())) return ymdStr;
    const days = ["CN", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    return `${dd}/${mm}/${yyyy} (${days[d.getDay()]})`;
}

function isScheduleSlotFull(s) {
    if (!s) return false;
    const maxSlots = Math.max(1, Number(s.so_luong_bn_toi_da || 30));
    const usedSlots = s.so_da_nhan !== undefined
        ? Number(s.so_da_nhan || 0)
        : Number(s.so_lich_hen || 0);
    return Boolean(s.da_kin_lich) || (
        (s.so_da_nhan !== undefined || s.so_lich_hen !== undefined) && usedSlots >= maxSlots
    );
}

/**
 * 5. Đảm bảo ô Ngày hẹn khám luôn có Bộ lịch tháng (Calendar Popover) chọn ngày Bác sĩ trực
 */
function ensureBookingCalendarDOM() {
    if (document.getElementById("bk-calendar-popover")) return;

    const oldDateEl = document.getElementById("bk-date");
    if (!oldDateEl || !oldDateEl.parentElement) return;

    const container = oldDateEl.parentElement;
    container.id = "bk-date-picker-wrapper";
    container.classList.add("relative");

    container.innerHTML = `
        <label class="font-semibold block mb-1 text-slate-700 text-xs">Ngày hẹn khám *</label>
        <input type="hidden" id="bk-date" value=""/>
        <button type="button" id="bk-date-display-btn" disabled onclick="toggleBookingCalendarPopover(event)"
                class="w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 bg-slate-100 disabled:opacity-75 disabled:cursor-not-allowed flex items-center justify-between gap-2 text-left transition focus:outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500">
            <span id="bk-date-display-text" class="truncate">-- Chọn Bác sĩ trước --</span>
            <span class="material-symbols-outlined text-base text-teal-600 shrink-0">calendar_month</span>
        </button>

        <div id="bk-calendar-popover"
             class="hidden absolute left-0 top-full mt-1.5 w-[290px] sm:w-[304px] bg-white rounded-2xl shadow-2xl border border-teal-200 p-3.5 z-50 select-none">
            <div class="flex items-center justify-between mb-2.5 pb-2 border-b border-slate-100">
                <button type="button" onclick="shiftBookingCalendarMonth(-1, event)"
                        class="w-7 h-7 rounded-lg hover:bg-teal-50 text-slate-600 hover:text-teal-700 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">chevron_left</span>
                </button>
                <span id="bk-cal-month-label" class="font-heading font-extrabold text-xs text-teal-900 uppercase">Tháng 12 / 2026</span>
                <button type="button" onclick="shiftBookingCalendarMonth(1, event)"
                        class="w-7 h-7 rounded-lg hover:bg-teal-50 text-slate-600 hover:text-teal-700 flex items-center justify-center transition">
                    <span class="material-symbols-outlined text-lg">chevron_right</span>
                </button>
            </div>

            <div class="grid grid-cols-7 gap-1 text-center text-[10px] font-bold text-slate-400 mb-1.5">
                <span>T2</span><span>T3</span><span>T4</span><span>T5</span><span>T6</span><span>T7</span><span class="text-rose-400">CN</span>
            </div>

            <div id="bk-cal-days-grid" class="grid grid-cols-7 gap-1 text-center text-xs"></div>

            <div class="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-500">
                <span class="inline-flex items-center gap-1">
                    <span class="w-2.5 h-2.5 rounded-full bg-teal-500 inline-block"></span> Còn chỗ
                </span>
                <span class="inline-flex items-center gap-1">
                    <span class="w-2.5 h-2.5 rounded-full bg-rose-500 inline-block"></span> Kín lịch
                </span>
                <span class="inline-flex items-center gap-1">
                    <span class="w-2.5 h-2.5 rounded-full bg-slate-200 inline-block"></span> Không trực
                </span>
            </div>
        </div>
    `;
}

function closeBookingCalendarPopover() {
    document.getElementById("bk-calendar-popover")?.classList.add("hidden");
}

function toggleBookingCalendarPopover(event) {
    if (event) event.stopPropagation();
    const btn = document.getElementById("bk-date-display-btn");
    const pop = document.getElementById("bk-calendar-popover");
    if (!btn || btn.disabled || !pop) return;

    const willOpen = pop.classList.contains("hidden");
    if (willOpen) {
        renderBookingCalendarGrid();
        pop.classList.remove("hidden");
    } else {
        pop.classList.add("hidden");
    }
}

function shiftBookingCalendarMonth(delta, event) {
    if (event) event.stopPropagation();
    const d = new Date(bookingCalYear, bookingCalMonth + delta, 1);
    bookingCalYear = d.getFullYear();
    bookingCalMonth = d.getMonth();
    renderBookingCalendarGrid();
}

function renderBookingCalendarGrid() {
    const labelEl = document.getElementById("bk-cal-month-label");
    const gridEl = document.getElementById("bk-cal-days-grid");
    const selectedDate = document.getElementById("bk-date")?.value || "";
    if (!labelEl || !gridEl) return;

    labelEl.textContent = `Tháng ${bookingCalMonth + 1} / ${bookingCalYear}`;

    const firstDay = new Date(bookingCalYear, bookingCalMonth, 1);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(bookingCalYear, bookingCalMonth + 1, 0).getDate();
    const todayStr = getTodayDateStr();

    let cellsHtml = "";
    for (let i = 0; i < startOffset; i++) {
        cellsHtml += `<div></div>`;
    }

    for (let day = 1; day <= daysInMonth; day++) {
        const ymd = `${bookingCalYear}-${String(bookingCalMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const dateInfo = availableDoctorDatesMap.get(ymd);
        const hasDuty = Boolean(dateInfo && dateInfo.shifts && dateInfo.shifts.size > 0);
        const isAllFull = Boolean(dateInfo && !dateInfo.hasAvailable);
        const isSelected = selectedDate === ymd;
        const isToday = ymd === todayStr;

        if (hasDuty) {
            const shiftsText = Array.from(dateInfo.shifts).join(", ");
            let btnClass = "";
            let dotClass = "";
            let titleText = `Có lịch trực: ${shiftsText}`;

            if (isAllFull) {
                titleText = `Đã kín lịch / đủ lượt khám (${shiftsText})`;
                btnClass = isSelected
                    ? "bg-rose-600 text-white font-extrabold shadow-sm ring-2 ring-rose-300"
                    : "bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold border border-rose-200";
                dotClass = isSelected ? "bg-white" : "bg-rose-500";
            } else {
                btnClass = isSelected
                    ? "bg-teal-600 text-white font-extrabold shadow-sm ring-2 ring-teal-300"
                    : (isToday
                        ? "bg-emerald-50 hover:bg-teal-600 text-teal-900 hover:text-white font-extrabold border-2 border-teal-500"
                        : "bg-teal-50/90 hover:bg-teal-600 text-teal-900 hover:text-white font-bold border border-teal-200");
                dotClass = isSelected ? "bg-white" : "bg-teal-500";
            }

            cellsHtml += `
                <button type="button" onclick="selectBookingCalendarDate('${ymd}', true, event)"
                        title="${escapeSafeHtml(titleText)}"
                        class="h-8 rounded-lg text-xs flex flex-col items-center justify-center relative transition ${btnClass}">
                    <span>${day}</span>
                    <span class="w-1 h-1 rounded-full ${dotClass}"></span>
                </button>
            `;
        } else {
            cellsHtml += `
                <button type="button" disabled title="Bác sĩ không có lịch làm việc ngày này"
                        class="h-8 rounded-lg text-xs text-slate-300 bg-slate-50/70 line-through cursor-not-allowed flex items-center justify-center">
                    ${day}
                </button>
            `;
        }
    }

    gridEl.innerHTML = cellsHtml;
}

function selectBookingCalendarDate(ymd, shouldClose = true, event = null) {
    if (event) event.stopPropagation();
    if (!availableDoctorDatesMap.has(ymd)) return;

    const dateHidden = document.getElementById("bk-date");
    const displayText = document.getElementById("bk-date-display-text");

    if (dateHidden) dateHidden.value = ymd;
    if (displayText) displayText.textContent = formatDisplayDateButton(ymd);

    const parsed = new Date(ymd + "T00:00:00");
    if (!isNaN(parsed.getTime())) {
        bookingCalYear = parsed.getFullYear();
        bookingCalMonth = parsed.getMonth();
    }

    if (shouldClose) closeBookingCalendarPopover();
    renderBookingCalendarGrid();
    onChangeBookingDate();
}

function renderBookingShiftCapacityNote(shiftOpt = null) {
    const shiftSelect = document.getElementById("bk-shift");
    if (!shiftSelect || !shiftSelect.parentElement) return;

    let noteEl = document.getElementById("bk-shift-capacity-note");
    if (!noteEl) {
        noteEl = document.createElement("div");
        noteEl.id = "bk-shift-capacity-note";
        shiftSelect.insertAdjacentElement("afterend", noteEl);
    }

    if (!shiftOpt || !shiftOpt.value) {
        noteEl.className = "hidden";
        noteEl.innerHTML = "";
        return;
    }

    const isFull = shiftOpt.getAttribute("data-is-full") === "1";
    const used = Number(shiftOpt.getAttribute("data-used") || 0);
    const max = Math.max(1, Number(shiftOpt.getAttribute("data-max") || 30));
    const tenBs = shiftOpt.getAttribute("data-ten-bs") || "Bác sĩ đã chọn";

    if (isFull) {
        noteEl.className = "mt-1.5 p-2 rounded-lg bg-rose-50 border border-rose-300 text-rose-700 text-[11px] font-bold leading-snug flex items-start gap-1.5";
        noteEl.innerHTML = `
            <span class="material-symbols-outlined text-sm text-rose-600 shrink-0 mt-0.5">block</span>
            <span>${escapeSafeHtml(tenBs)} đã đủ lượt người khám tối đa (${used}/${max}) trong ca này. Vui lòng chọn bác sĩ, ngày hoặc ca khám khác!</span>
        `;
    } else {
        noteEl.className = "hidden";
        noteEl.innerHTML = "";
    }
}

function onChangeBookingShift() {
    const shiftSelect = document.getElementById("bk-shift");
    if (!shiftSelect || shiftSelect.selectedIndex < 0) {
        renderBookingShiftCapacityNote(null);
        return;
    }
    const opt = shiftSelect.options[shiftSelect.selectedIndex];
    renderBookingShiftCapacityNote(opt);
}

function resetBookingDateAndShift(datePlaceholder = "-- Chọn Bác sĩ trước --", shiftPlaceholder = "-- Chọn Ngày khám trước --") {
    ensureBookingCalendarDOM();
    closeBookingCalendarPopover();

    const dateHidden = document.getElementById("bk-date");
    const displayBtn = document.getElementById("bk-date-display-btn");
    const displayText = document.getElementById("bk-date-display-text");
    const shiftEl = document.getElementById("bk-shift");

    if (dateHidden) dateHidden.value = "";
    if (displayBtn) {
        displayBtn.disabled = true;
        displayBtn.className = "w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 bg-slate-100 disabled:opacity-75 disabled:cursor-not-allowed flex items-center justify-between gap-2 text-left transition";
    }
    if (displayText) displayText.textContent = datePlaceholder;

    if (shiftEl) {
        shiftEl.disabled = true;
        shiftEl.className = "w-full h-10 px-3 rounded-lg border-slate-300 text-xs font-semibold text-slate-700 bg-slate-100 disabled:opacity-75 focus:border-teal-500 focus:ring-teal-500";
        shiftEl.innerHTML = `<option value="">${shiftPlaceholder}</option>`;
    }

    renderBookingShiftCapacityNote(null);
}

function initBookingDateMin() {
    ensureBookingCalendarDOM();
    const docEl = document.getElementById("bk-doctor");
    if (docEl) docEl.onchange = onChangeBookingDoctor;
    const shiftEl = document.getElementById("bk-shift");
    if (shiftEl) shiftEl.onchange = onChangeBookingShift;
    resetBookingDateAndShift();
}

// =========================================================================
// 6. ĐỒNG BỘ 100% TRANG CHỦ (HEADER + KHOA + BÁC SĨ + GIÁ + ĐẶT LỊCH) TỪ MYSQL
// =========================================================================
async function loadLiveDatabaseForHomepage() {
    try {
        const [overviewRes, summaryRes] = await Promise.all([
            fetch(`${INDEX_API.BASE_API_URL}/admin/overview-data`, { headers: { "Accept": "application/json" } }),
            fetch(`${INDEX_API.BASE_API_URL}/tables-summary`, { headers: { "Accept": "application/json" } }).catch(() => null)
        ]);

        if (!overviewRes.ok) {
            renderHomepageDbOfflineState();
            return;
        }
        const data = await overviewRes.json();
        if (data.status !== "success") {
            renderHomepageDbOfflineState();
            return;
        }

        let tablesCount = 0;
        if (summaryRes && summaryRes.ok) {
            try {
                const sData = await summaryRes.json();
                if (Array.isArray(sData.tables)) tablesCount = sData.tables.length;
                else if (Array.isArray(sData.summary)) tablesCount = sData.summary.length;
                else if (sData.tables && typeof sData.tables === "object") tablesCount = Object.keys(sData.tables).length;
            } catch (e) {}
        }

        const rawDepts = data.departments || [];
        const rawRooms = data.rooms || [];
        const rawUsers = data.users || [];
        const rawCls = data.cls_services || [];
        const rawMeds = data.medicines || [];
        const rawSchedules = Array.isArray(data.schedules) ? data.schedules : [];

        const primaryRoomByKhoa = {};
        const roomsByKhoa = {};
        rawRooms.forEach(r => {
            const mk = String(r.ma_khoa || "");
            if (!roomsByKhoa[mk]) roomsByKhoa[mk] = [];
            roomsByKhoa[mk].push(r);
            if (!primaryRoomByKhoa[mk] && (r.loai_phong === "PhongKhamBS" || r.loai_phong === "PhongCLS")) {
                primaryRoomByKhoa[mk] = r.so_phong;
            }
        });

        const deptByCode = {};
        const departments = rawDepts.map(d => {
            const mk = String(d.ma_khoa || "");
            const khoaRooms = roomsByKhoa[mk] || [];
            const soPhong = primaryRoomByKhoa[mk] || (khoaRooms[0] ? khoaRooms[0].so_phong : "P102");
            const clsRooms = khoaRooms.filter(r => r.loai_phong === "PhongCLS").map(r => r.so_phong);
            const roomBadgeText = clsRooms.length > 1
                ? `${clsRooms[0]}–${clsRooms[clsRooms.length - 1]}`
                : soPhong;

            const item = {
                ma_khoa: mk,
                ten_khoa: d.ten_khoa || mk,
                mo_ta_chuyen_mon: d.mo_ta_chuyen_mon || "",
                gia_kham: Number(d.gia_kham || 0),
                so_phong: soPhong,
                room_badge: roomBadgeText,
                booking_value: `${d.ten_khoa} (${soPhong})`
            };
            deptByCode[mk] = item;
            return item;
        });

        const doctors = [];
        const doctorsByDept = {};
        rawUsers.forEach(u => {
            if ((u.vai_tro === "BacSi" || u.chuc_vu === "BacSi") && u.trang_thai !== "DaKhoa") {
                const mk = String(u.ma_khoa || "");
                const deptObj = deptByCode[mk];
                const doc = {
                    ma_nhan_vien: u.ma_nhan_vien || u.ma_nguoi_dung,
                    ma_nguoi_dung: u.ma_nguoi_dung,
                    ho_ten: u.ho_ten || "",
                    ma_khoa: mk,
                    ten_khoa: u.ten_khoa || (deptObj ? deptObj.ten_khoa : "Chuyên khoa"),
                    so_phong: deptObj ? deptObj.so_phong : "P102",
                    chuyen_mon: u.chuyen_mon || "Bác sĩ chuyên khoa"
                };
                doctors.push(doc);
                if (!doctorsByDept[mk]) doctorsByDept[mk] = [];
                doctorsByDept[mk].push(doc);
            }
        });

        allSchedulesFromMySql = rawSchedules;
        liveDbData = {
            loaded: true,
            departments,
            deptByCode,
            rooms: rawRooms,
            doctors,
            doctorsByDept,
            clsServices: rawCls,
            medicines: rawMeds,
            schedules: rawSchedules,
            tablesCount
        };

        syncBookingDepartmentSelect();
        syncLookupDepartmentSelect();
        syncHeaderWithMySqlData();
        renderHomepageDynamicStatsText();
        renderHomeDepartmentsFromMySql();
        renderHomeDoctorsFromMySql();
    } catch (e) {
        console.error("Không thể đồng bộ dữ liệu trang chủ từ MySQL:", e);
        renderHomepageDbOfflineState();
    }
}

function renderHomepageDbOfflineState() {
    const deptSelect = document.getElementById("bk-department");
    if (deptSelect) {
        deptSelect.innerHTML = `<option value="">-- Chưa kết nối được MySQL (Laravel cổng 8000) --</option>`;
    }
    const heroSub = document.getElementById("home-hero-db-summary");
    if (heroSub) {
        heroSub.textContent = "Sở Y Tế TP. Đà Nẵng • Vui lòng khởi chạy Server Laravel (cổng 8000) để đồng bộ dữ liệu MySQL";
    }
    const featGrid = document.getElementById("home-departments-featured-grid");
    if (featGrid) {
        featGrid.innerHTML = `<div class="sm:col-span-2 lg:col-span-4 p-8 text-center text-sm text-rose-600 bg-rose-50 rounded-2xl border border-rose-200 font-semibold">Chưa kết nối được tới cơ sở dữ liệu MySQL (Laravel cổng 8000).</div>`;
    }
    const docGrid = document.getElementById("home-doctors-grid");
    if (docGrid) {
        docGrid.innerHTML = `<div class="sm:col-span-2 lg:col-span-4 p-8 text-center text-sm text-rose-600 bg-rose-50 rounded-2xl border border-rose-200 font-semibold">Chưa kết nối được tới cơ sở dữ liệu MySQL (Laravel cổng 8000).</div>`;
    }
}

function syncBookingDepartmentSelect() {
    const deptSelect = document.getElementById("bk-department");
    if (!deptSelect || !liveDbData.loaded) return;

    const currentVal = deptSelect.value;
    deptSelect.innerHTML = `<option value="">-- Chọn Khoa & Phòng --</option>` +
        liveDbData.departments.map(d => {
            const priceStr = d.gia_kham > 0 ? ` - ${formatVnd(d.gia_kham)}` : "";
            return `<option value="${escapeSafeHtml(d.booking_value)}" data-ma-khoa="${escapeSafeHtml(d.ma_khoa)}">${escapeSafeHtml(d.ten_khoa)} (${escapeSafeHtml(d.so_phong)}${priceStr})</option>`;
        }).join("");

    if (currentVal && Array.from(deptSelect.options).some(o => o.value === currentVal)) {
        deptSelect.value = currentVal;
    }
}

function syncHeaderWithMySqlData() {
    const headerRoot = document.getElementById("app-header");
    if (!headerRoot || !liveDbData.loaded) return;

    if (liveDbData.tablesCount > 0) {
        headerRoot.querySelectorAll("a, span").forEach(el => {
            if (el.children.length === 0 && /22\s*bảng/i.test(el.textContent || "")) {
                el.textContent = el.textContent.replace(/22\s*bảng/gi, `${liveDbData.tablesCount} bảng`);
            }
        });
    }

    const dropdownContainers = headerRoot.querySelectorAll(".group, .relative");
    dropdownContainers.forEach(wrapper => {
        const trigger = wrapper.querySelector(":scope > a, :scope > button");
        if (!trigger) return;
        const triggerText = (trigger.textContent || "").toLowerCase();

        if (triggerText.includes("chuyên khoa")) {
            const menuBox = wrapper.querySelector("div[class*='absolute']");
            if (menuBox) {
                menuBox.classList.add("max-h-[420px]", "overflow-y-auto");
                menuBox.style.minWidth = "270px";
                menuBox.innerHTML = liveDbData.departments.map(d => `
                    <a href="#booking-box"
                       onclick="selectDepartmentAndScrollToBooking('${escapeSafeHtml(d.ma_khoa)}', event)"
                       class="px-4 py-2.5 hover:bg-teal-50 text-slate-700 hover:text-teal-800 block text-xs font-semibold transition border-b border-slate-100/70 last:border-b-0 whitespace-nowrap">
                        ${escapeSafeHtml(d.ten_khoa)}
                    </a>
                `).join("");
            }
        }

        if (triggerText.includes("đội ngũ bác sĩ")) {
            const menuBox = wrapper.querySelector("div[class*='absolute']");
            if (menuBox) {
                const deptsWithDocs = liveDbData.departments.filter(d => (liveDbData.doctorsByDept[d.ma_khoa] || []).length > 0);
                menuBox.classList.add("max-h-[420px]", "overflow-y-auto");
                menuBox.style.minWidth = "260px";
                menuBox.innerHTML = `
                    <a href="#doi-ngu-bac-si" onclick="filterDoctorsByDept('ALL')"
                       class="px-4 py-2.5 hover:bg-teal-50 text-teal-800 font-bold block text-xs border-b border-slate-100 whitespace-nowrap">
                        Tất cả Bác sĩ
                    </a>
                ` + deptsWithDocs.map(d => `
                    <a href="#doi-ngu-bac-si" onclick="filterDoctorsByDept('${escapeSafeHtml(d.ma_khoa)}')"
                       class="px-4 py-2 hover:bg-teal-50 text-slate-700 hover:text-teal-800 block text-xs font-semibold transition border-b border-slate-100/70 last:border-b-0 whitespace-nowrap">
                        ${escapeSafeHtml(d.ten_khoa)}
                    </a>
                `).join("");
            }
        }
    });
}

function renderHomepageDynamicStatsText() {
    const deptCount = liveDbData.departments.length;
    const roomCount = liveDbData.rooms.length;
    const clsCount = liveDbData.clsServices.length;

    const heroSub = document.getElementById("home-hero-db-summary");
    if (heroSub) {
        heroSub.textContent = `Sở Y Tế TP. Đà Nẵng • ${deptCount} Chuyên Khoa • ${roomCount} Phòng Chức Năng • Khám BHYT 24/7`;
    }
    const introDesc = document.getElementById("home-intro-desc");
    if (introDesc) {
        introDesc.textContent = `Đơn vị y tế cơ sở trọng điểm tại phường Hải Châu, TP. Đà Nẵng — Phục vụ đồng bộ ${deptCount} chuyên khoa và ${clsCount} dịch vụ cận lâm sàng theo quy trình số hóa khép kín.`;
    }
    const clsText = document.getElementById("home-cls-count-text");
    if (clsText) {
        clsText.textContent = `Thực hiện ${clsCount} kỹ thuật Xét nghiệm, Siêu âm 4D/Doppler, X-Quang số, CT Scanner, MRI 1.5 Tesla và Nội soi trực tiếp tại chỗ.`;
    }
    const deptTitle = document.getElementById("home-dept-count-title");
    if (deptTitle) {
        deptTitle.textContent = `${deptCount} Chuyên Khoa Phục Vụ Tại TTYT Hải Châu`;
    }
    const docSubtitle = document.getElementById("home-doctor-count-subtitle");
    if (docSubtitle) {
        docSubtitle.textContent = `Đội ngũ y bác sĩ chuyên khoa đang công tác và trực 3 ca tại Trung tâm Y tế Phường Hải Châu`;
    }
}

function renderHomeDepartmentsFromMySql() {
    const featGrid = document.getElementById("home-departments-featured-grid");
    const moreGrid = document.getElementById("home-departments-more-grid");
    if (!featGrid || !moreGrid) return;

    const depts = liveDbData.departments || [];
    if (depts.length === 0) return;

    const featured = depts.slice(0, 4);
    const others = depts.slice(4);

    featGrid.innerHTML = featured.map((d, idx) => {
        const imgUrl = DEPT_FEATURED_IMAGES[idx % DEPT_FEATURED_IMAGES.length];
        return `
            <div class="bg-slate-50/80 rounded-2xl overflow-hidden border border-slate-200/70 card-shadow flex flex-col group">
                <div class="h-48 overflow-hidden relative">
                    <img src="${imgUrl}" class="w-full h-full object-cover group-hover:scale-105 transition duration-500" alt="${escapeSafeHtml(d.ten_khoa)}"/>
                    <span class="absolute top-3 left-3 bg-white/95 px-3 py-1 rounded-md text-xs font-bold text-teal-700 shadow-sm">
                        Phòng ${escapeSafeHtml(d.room_badge)}
                    </span>
                </div>
                <div class="p-6 flex-1 flex flex-col justify-between">
                    <div>
                        <h3 class="font-bold text-base text-slate-800">${escapeSafeHtml(d.ten_khoa)}</h3>
                        <p class="text-sm text-slate-600 mt-2 leading-relaxed">${escapeSafeHtml(d.mo_ta_chuyen_mon || "Khám chữa bệnh chuyên khoa BHYT và dịch vụ.")}</p>
                    </div>
                    <div class="mt-5 pt-3.5 border-t border-slate-200/60 flex items-center justify-between text-sm font-bold text-emerald-600">
                        <span>Giá khám: ${formatVnd(d.gia_kham)}</span>
                        <button type="button" onclick="selectDepartmentAndScrollToBooking('${escapeSafeHtml(d.ma_khoa)}')"
                                class="text-teal-600 text-xs hover:underline font-bold">
                            Đăng ký →
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join("");

    moreGrid.innerHTML = others.map(d => {
        const isEmergency = d.ma_khoa === "KH012" || d.ten_khoa.toLowerCase().includes("cấp cứu");
        return `
            <button type="button" onclick="selectDepartmentAndScrollToBooking('${escapeSafeHtml(d.ma_khoa)}')"
                    class="p-4 rounded-xl text-left border transition flex flex-col justify-between gap-2 ${
                        isEmergency
                            ? "bg-rose-50/75 hover:bg-rose-100/70 border-rose-200"
                            : "bg-slate-50 hover:bg-teal-50/70 border-slate-200/80 hover:border-teal-300"
                    }">
                <div>
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-bold text-xs sm:text-sm ${isEmergency ? "text-rose-800" : "text-slate-800"}">${escapeSafeHtml(d.ten_khoa)}</span>
                        <span class="px-2 py-0.5 rounded bg-white text-[10px] font-bold ${isEmergency ? "text-rose-700 border border-rose-200" : "text-teal-700 border border-teal-100"} shrink-0">
                            ${escapeSafeHtml(d.so_phong)}
                        </span>
                    </div>
                    <p class="text-[11px] text-slate-500 mt-1 line-clamp-2">${escapeSafeHtml(d.mo_ta_chuyen_mon || "")}</p>
                </div>
                <div class="flex items-center justify-between pt-1.5 border-t border-slate-200/50 text-xs font-bold">
                    <span class="${isEmergency ? "text-rose-700" : "text-emerald-700"}">${formatVnd(d.gia_kham)}</span>
                    <span class="text-[11px] text-teal-700 font-semibold">Đặt lịch →</span>
                </div>
            </button>
        `;
    }).join("");
}

function renderHomeDoctorsFromMySql() {
    const filterBar = document.getElementById("home-doctor-filter-bar");
    const grid = document.getElementById("home-doctors-grid");
    const toggleWrap = document.getElementById("home-doctors-toggle-wrap");
    if (!filterBar || !grid) return;

    const allDoctors = liveDbData.doctors || [];
    const deptsWithDocs = liveDbData.departments.filter(d => (liveDbData.doctorsByDept[d.ma_khoa] || []).length > 0);

    filterBar.innerHTML = `
        <button type="button" onclick="filterDoctorsByDept('ALL')"
                class="px-3.5 py-2 rounded-full font-bold transition shadow-2xs ${
                    activeHomeDoctorDeptFilter === "ALL"
                        ? "bg-teal-600 text-white"
                        : "bg-white text-slate-700 border border-slate-200 hover:border-teal-500"
                }">
            Tất cả
        </button>
    ` + deptsWithDocs.map(d => {
        const active = activeHomeDoctorDeptFilter === d.ma_khoa;
        return `
            <button type="button" onclick="filterDoctorsByDept('${escapeSafeHtml(d.ma_khoa)}')"
                    class="px-3.5 py-2 rounded-full font-semibold transition shadow-2xs ${
                        active
                            ? "bg-teal-600 text-white font-bold"
                            : "bg-white text-slate-700 border border-slate-200 hover:border-teal-500"
                    }">
                ${escapeSafeHtml(d.ten_khoa.replace(/^Khoa\s+/i, ""))}
            </button>
        `;
    }).join("");

    const filteredDocs = activeHomeDoctorDeptFilter === "ALL"
        ? allDoctors
        : allDoctors.filter(doc => String(doc.ma_khoa) === String(activeHomeDoctorDeptFilter));

    const limit = (activeHomeDoctorDeptFilter === "ALL" && !showAllHomeDoctors) ? 8 : filteredDocs.length;
    const visibleDocs = filteredDocs.slice(0, limit);

    if (visibleDocs.length === 0) {
        grid.innerHTML = `<div class="sm:col-span-2 lg:col-span-4 p-8 text-center text-sm text-slate-400 bg-white rounded-2xl border border-slate-200">Không có bác sĩ nào thuộc chuyên khoa này.</div>`;
    } else {
        grid.innerHTML = visibleDocs.map(doc => {
            const avatarUrl = `https://ui-avatars.com/api/?name=${encodeURIComponent(doc.ho_ten.replace(/^(BS\.CKII|BS\.CKI|ThS\.BS|TS\.BS|BS\.)\s*/i, ""))}&background=0d9488&color=fff&size=160&bold=true`;
            return `
                <div class="doctor-item-card bg-white p-6 rounded-2xl border border-slate-200/70 card-shadow text-center hover:-translate-y-1 transition duration-300 flex flex-col justify-between">
                    <div>
                        <img src="${avatarUrl}" class="w-20 h-20 rounded-full mx-auto object-cover ring-4 ring-teal-500/15 mb-3.5" alt="${escapeSafeHtml(doc.ho_ten)}"/>
                        <span class="inline-block text-[11px] font-bold text-teal-700 bg-teal-50 px-3 py-1 rounded-full border border-teal-100">
                            ${escapeSafeHtml(doc.ten_khoa)} • ${escapeSafeHtml(doc.so_phong)}
                        </span>
                        <h3 class="font-bold text-sm sm:text-base text-slate-800 mt-3 leading-snug">${escapeSafeHtml(doc.ho_ten)}</h3>
                        <p class="text-xs text-slate-500 mt-1 line-clamp-2">${escapeSafeHtml(doc.chuyen_mon)}</p>
                    </div>
                    <button type="button"
                            onclick="selectDoctorAndScrollToBooking('${escapeSafeHtml(doc.ma_khoa)}', '${escapeSafeHtml(doc.ma_nhan_vien)}')"
                            class="mt-4 w-full py-2 px-3 rounded-xl bg-teal-50 hover:bg-teal-600 text-teal-800 hover:text-white border border-teal-200 font-bold text-xs transition flex items-center justify-center gap-1">
                        <span class="material-symbols-outlined text-sm">calendar_add_on</span>
                        <span>Đặt lịch với Bác sĩ</span>
                    </button>
                </div>
            `;
        }).join("");
    }

    if (toggleWrap) {
        if (activeHomeDoctorDeptFilter === "ALL" && filteredDocs.length > 8) {
            toggleWrap.classList.remove("hidden");
            toggleWrap.innerHTML = `
                <button type="button" onclick="toggleShowAllHomeDoctors()"
                        class="px-5 py-2.5 rounded-full bg-white hover:bg-teal-600 text-teal-700 hover:text-white border border-teal-300 font-bold text-xs shadow-xs transition inline-flex items-center gap-1.5">
                    <span>${showAllHomeDoctors ? "Thu gọn danh sách" : "Xem thêm Bác sĩ"}</span>
                    <span class="material-symbols-outlined text-base">${showAllHomeDoctors ? "expand_less" : "expand_more"}</span>
                </button>
            `;
        } else {
            toggleWrap.classList.add("hidden");
        }
    }
}

function toggleShowAllHomeDoctors() {
    showAllHomeDoctors = !showAllHomeDoctors;
    renderHomeDoctorsFromMySql();
}

function filterDoctorsByDept(deptCode) {
    const legacyMap = { NOI: "KH001", TMH: "KH002", CLS: "KH003", CXK: "KH004", YHCT: "KH005" };
    activeHomeDoctorDeptFilter = legacyMap[deptCode] || deptCode || "ALL";
    if (currentHomeMainView === "lookup") {
        switchHomeMainView("home", { scrollTarget: "#doi-ngu-bac-si", updateUrl: true });
    }
    renderHomeDoctorsFromMySql();
}

async function selectDepartmentAndScrollToBooking(maKhoa, event = null) {
    if (event) event.preventDefault();
    const deptSelect = document.getElementById("bk-department");
    if (deptSelect && liveDbData.deptByCode[maKhoa]) {
        deptSelect.value = liveDbData.deptByCode[maKhoa].booking_value;
        await onChangeBookingDepartment();
    }
    scrollAndHighlightBookingForm();
}

async function selectDoctorAndScrollToBooking(maKhoa, maNhanVien) {
    const deptSelect = document.getElementById("bk-department");
    const doctorSelect = document.getElementById("bk-doctor");
    if (deptSelect && liveDbData.deptByCode[maKhoa]) {
        deptSelect.value = liveDbData.deptByCode[maKhoa].booking_value;
        await onChangeBookingDepartment();
    }
    if (doctorSelect && maNhanVien && Array.from(doctorSelect.options).some(o => o.value === maNhanVien)) {
        doctorSelect.value = maNhanVien;
        await onChangeBookingDoctor();
    }
    scrollAndHighlightBookingForm();
}

/**
 * 7. Khi bệnh nhân chọn Chuyên khoa -> Mở khóa, nạp danh sách Bác sĩ từ MySQL và tải lịch làm việc
 */
async function onChangeBookingDepartment() {
    const deptSelect = document.getElementById("bk-department");
    const doctorSelect = document.getElementById("bk-doctor");
    if (!deptSelect || !doctorSelect) return;

    const selectedOpt = deptSelect.options[deptSelect.selectedIndex];
    const deptVal = deptSelect.value || "";

    if (!deptVal) {
        doctorSelect.disabled = true;
        doctorSelect.className = "w-full h-10 px-3 rounded-lg border-slate-300 text-xs font-semibold text-slate-700 bg-slate-100 disabled:opacity-75";
        doctorSelect.innerHTML = `<option value="">-- Chọn Chuyên khoa trước --</option>`;
        currentDoctorSchedules = [];
        availableDoctorDatesMap = new Map();
        resetBookingDateAndShift();
        return;
    }

    const maKhoa = selectedOpt ? (selectedOpt.getAttribute("data-ma-khoa") || "") : "";
    const doctors = (liveDbData.doctorsByDept && liveDbData.doctorsByDept[maKhoa]) || [];

    doctorSelect.disabled = false;
    doctorSelect.className = "w-full h-10 px-3 rounded-lg border-slate-300 text-xs font-bold text-teal-900 bg-white focus:border-teal-500 focus:ring-teal-500";

    if (doctors.length === 0) {
        doctorSelect.innerHTML = `<option value="ANY" data-ten-bs="Bác sĩ phân công theo ca trực">Bác sĩ phân công theo ca trực</option>`;
    } else {
        doctorSelect.innerHTML =
            doctors.map(doc => `<option value="${escapeSafeHtml(doc.ma_nhan_vien)}" data-ten-bs="${escapeSafeHtml(doc.ho_ten)}">${escapeSafeHtml(doc.ho_ten)}</option>`).join("") +
            `<option value="ANY" data-ten-bs="Bác sĩ bất kỳ trong khoa">-- Bác sĩ bất kỳ trong khoa --</option>`;
    }

    await onChangeBookingDoctor();
}

/**
 * 8. Khi bệnh nhân chọn Bác sĩ -> Nạp lịch làm việc kèm tình trạng còn chỗ / kín lịch từ MySQL
 */
async function onChangeBookingDoctor() {
    ensureBookingCalendarDOM();
    const deptSelect = document.getElementById("bk-department");
    const doctorSelect = document.getElementById("bk-doctor");
    const displayBtn = document.getElementById("bk-date-display-btn");
    if (!doctorSelect || !displayBtn) return;

    const maNhanVien = doctorSelect.value;
    if (!maNhanVien) {
        currentDoctorSchedules = [];
        availableDoctorDatesMap = new Map();
        resetBookingDateAndShift();
        return;
    }

    resetBookingDateAndShift("⏳ Đang tải lịch bác sĩ...", "-- Chọn Ngày khám trước --");

    const selectedDeptOpt = deptSelect && deptSelect.selectedIndex >= 0 ? deptSelect.options[deptSelect.selectedIndex] : null;
    const maKhoa = selectedDeptOpt ? (selectedDeptOpt.getAttribute("data-ma-khoa") || "") : "";

    let rawSchedules = [];
    try {
        const params = new URLSearchParams();
        if (maNhanVien === "ANY") {
            if (maKhoa) params.set("ma_khoa", maKhoa);
        } else {
            params.set("ma_nhan_vien", maNhanVien);
        }

        const res = await fetch(`${INDEX_API.BASE_API_URL}/booking-schedules?${params.toString()}`, {
            headers: { "Accept": "application/json" }
        });
        if (res.ok) {
            const data = await res.json();
            if (data.status === "success" && Array.isArray(data.schedules)) {
                rawSchedules = data.schedules;
            }
        }
    } catch (e) {
        console.warn("Không gọi được /booking-schedules, dùng dữ liệu lịch dự phòng:", e);
    }

    // Dự phòng nếu API mới chưa phản hồi
    if (rawSchedules.length === 0) {
        if (maNhanVien === "ANY") {
            const deptDoctorIds = new Set(((liveDbData.doctorsByDept && liveDbData.doctorsByDept[maKhoa]) || []).map(d => String(d.ma_nhan_vien)));
            rawSchedules = allSchedulesFromMySql.filter(s => deptDoctorIds.has(String(s.ma_nhan_vien)));
        } else {
            try {
                const res = await fetch(`${INDEX_API.BASE_API_URL}/schedules/staff/${encodeURIComponent(maNhanVien)}`, {
                    headers: { "Accept": "application/json" }
                });
                if (res.ok) {
                    const data = await res.json();
                    rawSchedules = Array.isArray(data.schedules) ? data.schedules : [];
                }
            } catch (e) {
                rawSchedules = allSchedulesFromMySql.filter(s => String(s.ma_nhan_vien) === String(maNhanVien));
            }
        }
    }

    currentDoctorSchedules = rawSchedules
        .map(s => ({
            ...s,
            ngay_ymd: String(s.ngay_lam_viec || "").substring(0, 10),
            shiftMeta: getBookingShiftMeta(s.ca_truc)
        }))
        .filter(s => s.ngay_ymd && !isBookingShiftExpired(s.ngay_ymd, s.ca_truc))
        .sort((a, b) => {
            if (a.ngay_ymd !== b.ngay_ymd) return a.ngay_ymd.localeCompare(b.ngay_ymd);
            return a.shiftMeta.order - b.shiftMeta.order;
        });

    availableDoctorDatesMap = new Map();
    currentDoctorSchedules.forEach(s => {
        if (!availableDoctorDatesMap.has(s.ngay_ymd)) {
            availableDoctorDatesMap.set(s.ngay_ymd, { shifts: new Set(), hasAvailable: false });
        }
        const entry = availableDoctorDatesMap.get(s.ngay_ymd);
        entry.shifts.add(s.shiftMeta.shortLabel);
        if (!isScheduleSlotFull(s)) {
            entry.hasAvailable = true;
        }
    });

    if (availableDoctorDatesMap.size === 0) {
        resetBookingDateAndShift("-- Bác sĩ chưa có lịch trực --", "-- Không có ca khám --");
        return;
    }

    displayBtn.disabled = false;
    displayBtn.className = "w-full h-10 px-3 rounded-lg border border-slate-300 text-xs font-bold text-teal-900 bg-white hover:border-teal-500 flex items-center justify-between gap-2 text-left transition focus:outline-none focus:border-teal-500 focus:ring-1 focus:ring-teal-500";

    const allDates = Array.from(availableDoctorDatesMap.keys());
    const firstPreferredDate = allDates.find(d => availableDoctorDatesMap.get(d)?.hasAvailable) || allDates[0];
    selectBookingCalendarDate(firstPreferredDate, false);
}

/**
 * 9. Khi chọn 1 ngày trên lịch -> Hiển thị đúng CA và tình trạng suất khám (Còn chỗ / Đã đủ lượt khám)
 */
function onChangeBookingDate() {
    const dateHidden = document.getElementById("bk-date");
    const shiftSelect = document.getElementById("bk-shift");
    const doctorSelect = document.getElementById("bk-doctor");
    if (!dateHidden || !shiftSelect) return;

    const selectedDate = dateHidden.value;
    if (!selectedDate) {
        shiftSelect.disabled = true;
        shiftSelect.className = "w-full h-10 px-3 rounded-lg border-slate-300 text-xs font-semibold text-slate-700 bg-slate-100 disabled:opacity-75 focus:border-teal-500 focus:ring-teal-500";
        shiftSelect.innerHTML = `<option value="">-- Chọn Ngày khám trước --</option>`;
        renderBookingShiftCapacityNote(null);
        return;
    }

    const daySchedules = currentDoctorSchedules.filter(s => s.ngay_ymd === selectedDate);
    if (daySchedules.length === 0) {
        shiftSelect.disabled = true;
        shiftSelect.className = "w-full h-10 px-3 rounded-lg border-slate-300 text-xs font-semibold text-slate-700 bg-slate-100 disabled:opacity-75 focus:border-teal-500 focus:ring-teal-500";
        shiftSelect.innerHTML = `<option value="">-- Không có ca khám ngày này --</option>`;
        renderBookingShiftCapacityNote(null);
        return;
    }

    const isAnyDoctor = doctorSelect && doctorSelect.value === "ANY";
    let displayShiftList = [];

    if (isAnyDoctor) {
        // Khi chọn "Bác sĩ bất kỳ": gom theo từng ca, ưu tiên chọn bác sĩ còn chỗ trống
        const groupedByCode = new Map();
        daySchedules.forEach(s => {
            const code = s.shiftMeta.code;
            if (!groupedByCode.has(code)) groupedByCode.set(code, []);
            groupedByCode.get(code).push(s);
        });

        groupedByCode.forEach(group => {
            const openCand = group.find(item => !isScheduleSlotFull(item));
            const chosen = openCand || group[0];
            const totalMax = group.reduce((sum, item) => sum + Math.max(1, Number(item.so_luong_bn_toi_da || 30)), 0);
            const totalUsed = group.reduce((sum, item) => sum + Number(item.so_da_nhan !== undefined ? item.so_da_nhan : (item.so_lich_hen || 0)), 0);
            const totalLeft = Math.max(0, totalMax - totalUsed);

            displayShiftList.push({
                ...chosen,
                _displayMax: totalMax,
                _displayUsed: totalUsed,
                _displayLeft: totalLeft,
                _isFull: !openCand,
                _displayDoctorLabel: openCand ? (chosen.ten_nhan_su || "Bác sĩ trực chuyên khoa") : "Tất cả Bác sĩ của chuyên khoa"
            });
        });
    } else {
        displayShiftList = daySchedules.map(s => {
            const maxSlots = Math.max(1, Number(s.so_luong_bn_toi_da || 30));
            const usedSlots = Number(s.so_da_nhan !== undefined ? s.so_da_nhan : (s.so_lich_hen || 0));
            const leftSlots = s.so_con_lai !== undefined ? Number(s.so_con_lai) : Math.max(0, maxSlots - usedSlots);
            return {
                ...s,
                _displayMax: maxSlots,
                _displayUsed: usedSlots,
                _displayLeft: leftSlots,
                _isFull: isScheduleSlotFull(s),
                _displayDoctorLabel: s.ten_nhan_su || "Bác sĩ đã chọn"
            };
        });
    }

    shiftSelect.disabled = false;
    shiftSelect.className = "w-full h-10 px-3 rounded-lg border-slate-300 text-xs font-bold text-teal-900 bg-white focus:border-teal-500 focus:ring-teal-500";
    shiftSelect.innerHTML = displayShiftList.map(s => {
        const slotNote = s._isFull ? " — ĐÃ ĐỦ LƯỢT KHÁM" : "";

        return `
            <option value="${s.shiftMeta.value}"
                    data-ma-lich-lam="${s.ma_lich_lam || ''}"
                    data-ma-nhan-vien="${s.ma_nhan_vien || ''}"
                    data-ten-bs="${escapeSafeHtml(s._displayDoctorLabel || '')}"
                    data-is-full="${s._isFull ? '1' : '0'}"
                    data-used="${s._displayUsed}"
                    data-max="${s._displayMax}"
                    data-left="${s._displayLeft}">
                ${s.shiftMeta.value}${slotNote}
            </option>
        `;
    }).join("");

    // Tự động chọn sẵn ca đầu tiên còn chỗ trống (nếu có)
    const firstOpenIdx = displayShiftList.findIndex(s => !s._isFull);
    if (firstOpenIdx >= 0) {
        shiftSelect.selectedIndex = firstOpenIdx;
    }

    shiftSelect.onchange = onChangeBookingShift;
    onChangeBookingShift();
}

/**
 * Khởi chạy toàn bộ chức năng khi trang index.html tải xong
 */
document.addEventListener("DOMContentLoaded", async () => {
    initHeroBannerSlider();
    await loadHeaderAndFooterHtml();
    initBookingDateMin();
    await loadLiveDatabaseForHomepage();
    await initChatSessionsSystem();
    initScrollAnimations();

    document.addEventListener("click", (e) => {
        const wrapper = document.getElementById("header-user-dropdown-wrapper");
        const menu = document.getElementById("user-profile-menu");
        if (wrapper && menu && !wrapper.contains(e.target)) {
            menu.classList.add("hidden");
        }

        const notifWrapper = document.getElementById("header-notif-wrapper");
        const notifDropdown = document.getElementById("header-notif-dropdown");
        if (notifWrapper && notifDropdown && !notifWrapper.contains(e.target)) {
            notifDropdown.classList.add("hidden");
        }

        const calWrapper = document.getElementById("bk-date-picker-wrapper");
        const calPopover = document.getElementById("bk-calendar-popover");
        if (calWrapper && calPopover && !calWrapper.contains(e.target)) {
            calPopover.classList.add("hidden");
        }
    });
});

function initScrollAnimations() {
    const animatedElements = document.querySelectorAll(
        ".reveal-up, .reveal-left, .reveal-right, .reveal-zoom"
    );
    const observer = new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) {
                    entry.target.classList.add("is-visible");
                }
            });
        },
        { threshold: 0.12, rootMargin: "0px 0px -30px 0px" }
    );
    animatedElements.forEach((el) => observer.observe(el));
}

// =========================================================================
// HIỂN THỊ AVATAR + TÊN NGƯỜI DÙNG + NÚT THÔNG BÁO TRÊN HEADER
// =========================================================================
function renderHeaderAuthStatus() {
    const user = getCurrentUser();
    const guestZone = document.getElementById("header-guest-zone");
    const userDropdownWrapper = document.getElementById("header-user-dropdown-wrapper");

    const bkName = document.getElementById("bk-fullname");
    const bkPhone = document.getElementById("bk-phone");

    if (user && user.ma_nguoi_dung) {
        if (guestZone) guestZone.classList.add("hidden");
        if (userDropdownWrapper) userDropdownWrapper.classList.remove("hidden");

        const savedAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(user.ho_ten)}&background=0e828a&color=fff&bold=true`;

        const navAvatar = document.getElementById("nav-user-avatar");
        const navName = document.getElementById("nav-user-name");
        const navCode = document.getElementById("nav-user-code");
        const dropName = document.getElementById("dropdown-user-fullname");
        const dropEmail = document.getElementById("dropdown-user-email");

        if (navAvatar) navAvatar.src = savedAvatar;
        if (navName) navName.textContent = user.ho_ten;
        if (navCode) {
            navCode.textContent = user.ma_benh_nhan
                ? `Mã BN: #${user.ma_benh_nhan}${user.vneid ? " • VNeID: " + user.vneid : ""}`
                : user.vai_tro;
        }
        if (dropName) dropName.textContent = user.ho_ten;
        if (dropEmail) dropEmail.textContent = user.email;

        if (bkName && !bkName.value) bkName.value = user.ho_ten || "";
        if (bkPhone && !bkPhone.value) bkPhone.value = user.so_dien_thoai || "";

        initUserNotificationBell();
        updateMyRecordsQuickButtonsVisibility(user);
    } else {
        if (guestZone) guestZone.classList.remove("hidden");
        if (userDropdownWrapper) userDropdownWrapper.classList.add("hidden");
        document.getElementById("header-notif-wrapper")?.remove();
        if (bkName) bkName.value = "";
        if (bkPhone) bkPhone.value = "";
        updateMyRecordsQuickButtonsVisibility(null);
    }
}

function toggleUserProfileMenu(event) {
    event.stopPropagation();
    const menu = document.getElementById("user-profile-menu");
    if (menu) menu.classList.toggle("hidden");
}

// =========================================================================
// CÁC HỘP THOẠI THÔNG BÁO (ĐĂNG NHẬP, CẢNH BÁO KÍN LỊCH, ĐẶT LỊCH THÀNH CÔNG)
// =========================================================================
function showRequireLoginModal() {
    let modal = document.getElementById("require-login-modal");
    if (!modal) {
        modal = document.createElement("div");
        modal.id = "require-login-modal";
        modal.className = "fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4";
        modal.innerHTML = `
            <div class="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-teal-200 animate-[fadeIn_0.2s_ease-out]">
                <div class="bg-gradient-to-r from-teal-600 to-emerald-600 text-white px-6 py-5 text-center relative">
                    <div class="w-14 h-14 rounded-full bg-white text-teal-600 flex items-center justify-center mx-auto mb-2.5 shadow-md">
                        <span class="material-symbols-outlined text-3xl">lock</span>
                    </div>
                    <h3 class="font-heading font-extrabold text-lg">Thông Báo Hệ Thống</h3>
                </div>
                <div class="p-6 text-center space-y-5">
                    <p class="text-sm sm:text-base text-slate-700 font-bold leading-relaxed">
                        Hãy đăng nhập để đặt lịch và xem hồ sơ bệnh án
                    </p>
                    <div class="flex items-center gap-3">
                        <button type="button" onclick="closeRequireLoginModal()"
                                class="w-2/5 py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs sm:text-sm transition">
                            Đóng lại
                        </button>
                        <a href="login.html"
                           class="w-3/5 py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs sm:text-sm flex items-center justify-center gap-1.5 shadow-md transition">
                            <span class="material-symbols-outlined text-base">login</span>
                            <span>Đăng nhập ngay</span>
                        </a>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    } else {
        modal.classList.remove("hidden");
        modal.classList.add("flex");
    }
}

function closeRequireLoginModal() {
    const modal = document.getElementById("require-login-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

function showBookingWarningModal(title, message) {
    let modal = document.getElementById("booking-warning-modal");
    if (!modal) {
        modal = document.createElement("div");
        modal.id = "booking-warning-modal";
        modal.className = "fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-sm hidden items-center justify-center p-4";
        modal.addEventListener("click", (e) => {
            if (e.target === modal) closeBookingWarningModal();
        });
        modal.innerHTML = `
            <div class="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-rose-200 animate-[fadeIn_0.2s_ease-out]">
                <div class="bg-gradient-to-r from-rose-600 to-amber-600 text-white px-6 py-5 text-center relative">
                    <button type="button" onclick="closeBookingWarningModal()"
                            class="absolute top-3.5 right-3.5 w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition">
                        <span class="material-symbols-outlined text-lg">close</span>
                    </button>
                    <div class="w-14 h-14 rounded-full bg-white text-rose-600 flex items-center justify-center mx-auto mb-2 shadow-md">
                        <span class="material-symbols-outlined text-3xl">event_busy</span>
                    </div>
                    <h3 id="bwm-title" class="font-heading font-extrabold text-lg">Thông Báo Đặt Lịch</h3>
                </div>
                <div class="p-6 space-y-5 text-center">
                    <div id="bwm-message" class="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs sm:text-sm font-bold leading-relaxed"></div>
                    <button type="button" onclick="closeBookingWarningModal()"
                            class="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs sm:text-sm shadow-md transition">
                        Đã hiểu • Chọn lịch khác
                    </button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
    }

    document.getElementById("bwm-title").textContent = title || "Thông Báo Đặt Lịch";
    document.getElementById("bwm-message").textContent = message || "";
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeBookingWarningModal() {
    const modal = document.getElementById("booking-warning-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

function showBookingSuccessModal(bookingInfo) {
    const modal = document.getElementById("booking-success-modal");
    if (!modal) return;

    document.getElementById("bsm-ma-lich-hen").textContent = `#${bookingInfo.ma_lich_hen}`;
    document.getElementById("bsm-ho-ten").textContent = bookingInfo.ho_ten || "";
    document.getElementById("bsm-sdt").textContent = bookingInfo.so_dien_thoai || "";
    document.getElementById("bsm-chuyen-khoa").textContent = bookingInfo.chuyen_khoa || "";

    const bsEl = document.getElementById("bsm-bac-si");
    if (bsEl) bsEl.textContent = bookingInfo.ten_bac_si || "Bác sĩ chuyên khoa";

    document.getElementById("bsm-thoi-gian").textContent = `${bookingInfo.ngay_hen_kham} • ${bookingInfo.khung_gio_hen}`;
    document.getElementById("bsm-trieu-chung").textContent = bookingInfo.trieu_chung_ban_dau || "Khám lâm sàng theo lịch hẹn";

    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeBookingSuccessModal() {
    const modal = document.getElementById("booking-success-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}

function openBookedListFromSuccessModal() {
    window.location.href = "account.html?tab=appointments";
}

// =========================================================================
// TỰ ĐỘNG ĐIỀN FORM ĐẶT LỊCH & LƯU VÀO BẢNG LICH_HEN_KHAM
// =========================================================================
async function autoFillHomepageBookingForm(suggestion) {
    if (!suggestion) return;
    const user = getCurrentUser();

    const deptEl = document.getElementById("bk-department");
    const doctorEl = document.getElementById("bk-doctor");
    const shiftEl = document.getElementById("bk-shift");
    const symptomEl = document.getElementById("bk-symptom");
    const nameEl = document.getElementById("bk-fullname");
    const phoneEl = document.getElementById("bk-phone");

    let targetDeptValue = suggestion.chuyen_khoa || "";
    if (suggestion.ma_khoa && liveDbData.deptByCode[suggestion.ma_khoa]) {
        targetDeptValue = liveDbData.deptByCode[suggestion.ma_khoa].booking_value;
    }

    if (deptEl && targetDeptValue) {
        deptEl.value = targetDeptValue;
        await onChangeBookingDepartment();
    }
    if (doctorEl && suggestion.ma_nhan_vien && Array.from(doctorEl.options).some(o => o.value === suggestion.ma_nhan_vien)) {
        doctorEl.value = suggestion.ma_nhan_vien;
        await onChangeBookingDoctor();
    }
    if (suggestion.ngay_hen && availableDoctorDatesMap.has(suggestion.ngay_hen)) {
        selectBookingCalendarDate(suggestion.ngay_hen, true);
    }
    if (shiftEl && suggestion.ca_kham) {
        const hasSuggestedShift = Array.from(shiftEl.options).some(
            o => o.value === suggestion.ca_kham && o.getAttribute("data-is-full") !== "1"
        );
        if (hasSuggestedShift) {
            shiftEl.value = suggestion.ca_kham;
            onChangeBookingShift();
        }
    }
    if (symptomEl && suggestion.trieu_chung_tom_tat) {
        symptomEl.value = suggestion.trieu_chung_tom_tat;
    }
    if (user) {
        if (nameEl) nameEl.value = user.ho_ten || "";
        if (phoneEl) phoneEl.value = user.so_dien_thoai || "";
    }
}

function scrollAndHighlightBookingForm() {
    const win = document.getElementById("ai-chat-popup");
    if (win) win.classList.add("hidden");

    if (currentHomeMainView === "lookup") {
        switchHomeMainView("home", { updateUrl: true });
    }

    const bookingBox = document.getElementById("booking-box");
    if (bookingBox) {
        setTimeout(() => {
            bookingBox.scrollIntoView({ behavior: "smooth", block: "center" });
        }, 40);
        bookingBox.classList.add("ring-4", "ring-emerald-400", "transition-all");
        setTimeout(() => {
            bookingBox.classList.remove("ring-4", "ring-emerald-400");
        }, 3000);
    }
}

async function saveAppointmentToMySql(bookingPayload) {
    const res = await fetch(`${INDEX_API.LARAVEL_AUTH_URL}/book-appointment`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(bookingPayload)
    });
    const data = await res.json();
    return {
        ok: res.ok && data.status === "success",
        is_full: Boolean(data.is_full),
        ma_lich_hen: data.ma_lich_hen,
        message: data.message
    };
}

/**
 * Đặt lịch trực tiếp từ Phiếu đặt lịch gợi ý trong khung Chat AI
 */
async function confirmAiBookingDirectly(cardId) {
    const user = getCurrentUser();
    if (!user || !user.ma_nguoi_dung) {
        showRequireLoginModal();
        return;
    }

    const todayStr = getTodayDateStr();
    const deptEl = document.getElementById(`ai-bk-dept-${cardId}`);
    const dept = deptEl ? deptEl.value : "";
    const maKhoa = deptEl ? (deptEl.getAttribute("data-ma-khoa") || null) : null;
    const maNhanVien = deptEl ? (deptEl.getAttribute("data-ma-nv") || null) : null;

    const shift = document.getElementById(`ai-bk-shift-${cardId}`).value;
    const dateInput = document.getElementById(`ai-bk-date-${cardId}`);
    const date = dateInput.value;
    const symptom = document.getElementById(`ai-bk-symptom-${cardId}`).value;
    const nameInput = document.getElementById(`ai-bk-name-${cardId}`);
    const phoneInput = document.getElementById(`ai-bk-phone-${cardId}`);

    const hoTen = nameInput ? nameInput.value.trim() : (user.ho_ten || "");
    const soDienThoai = phoneInput ? phoneInput.value.trim() : (user.so_dien_thoai || "");

    if (!hoTen || !soDienThoai) {
        showBookingWarningModal("Thiếu Thông Tin", "Vui lòng nhập Họ tên và Số điện thoại trong thẻ đặt lịch để xác nhận!");
        return;
    }

    if (!date || date < todayStr) {
        showBookingWarningModal("Ngày Không Hợp Lệ", `Không thể đặt lịch vào ngày đã qua (${date})!`);
        dateInput.value = todayStr;
        return;
    }

    const bookingPayload = {
        ma_nguoi_dung: user.ma_nguoi_dung,
        ma_benh_nhan: user.ma_benh_nhan,
        ma_khoa: maKhoa,
        ma_nhan_vien: maNhanVien,
        ho_ten: hoTen,
        so_dien_thoai: soDienThoai,
        chuyen_khoa: dept,
        khung_gio_hen: shift,
        ngay_hen_kham: date,
        trieu_chung_ban_dau: symptom
    };

    try {
        const result = await saveAppointmentToMySql(bookingPayload);
        if (!result.ok) {
            showBookingWarningModal(
                result.is_full ? "Bác Sĩ Đã Đủ Lượt Khám" : "Không Thể Đặt Lịch",
                result.message || "Không thể lưu lịch hẹn vào MySQL!"
            );
            return;
        }

        const btnConfirm = document.getElementById(`btn-ai-confirm-${cardId}`);
        if (btnConfirm) {
            btnConfirm.disabled = true;
            btnConfirm.className = "w-full py-2 rounded-lg bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1 cursor-default";
            btnConfirm.innerHTML = `<span class="material-symbols-outlined text-sm">verified</span> Đã lưu Lịch hẹn #${result.ma_lich_hen}`;
        }

        loadUserNotifications();

        showBookingSuccessModal({
            ma_lich_hen: result.ma_lich_hen,
            ho_ten: hoTen,
            so_dien_thoai: soDienThoai,
            chuyen_khoa: dept,
            ten_bac_si: "Bác sĩ chuyên khoa theo ca trực",
            ngay_hen_kham: date,
            khung_gio_hen: shift,
            trieu_chung_ban_dau: symptom
        });
    } catch (e) {
        showBookingWarningModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel (Cổng 8000) để lưu lịch hẹn!");
    }
}

/**
 * Xử lý khi nhấn nút "XÁC NHẬN ĐẶT LỊCH KHÁM" trên trang chủ
 */
async function handleQuickBooking(event) {
    event.preventDefault();
    const user = getCurrentUser();

    if (!user || !user.ma_nguoi_dung) {
        showRequireLoginModal();
        return;
    }

    const deptSelect = document.getElementById("bk-department");
    const doctorSelect = document.getElementById("bk-doctor");
    const dateHidden = document.getElementById("bk-date");
    const shiftSelect = document.getElementById("bk-shift");

    const selectedDate = dateHidden ? dateHidden.value : "";
    const shiftVal = shiftSelect ? shiftSelect.value : "";

    if (!selectedDate || !shiftVal) {
        showBookingWarningModal("Chưa Chọn Đủ Lịch Khám", "Vui lòng chọn ngày có lịch làm việc của Bác sĩ và khung giờ khám phù hợp!");
        return;
    }

    const selectedDeptOpt = deptSelect.options[deptSelect.selectedIndex];
    const selectedDocOpt = doctorSelect && doctorSelect.selectedIndex >= 0
        ? doctorSelect.options[doctorSelect.selectedIndex]
        : null;
    const selectedShiftOpt = shiftSelect && shiftSelect.selectedIndex >= 0
        ? shiftSelect.options[shiftSelect.selectedIndex]
        : null;

    if (selectedShiftOpt && selectedShiftOpt.getAttribute("data-is-full") === "1") {
        const used = selectedShiftOpt.getAttribute("data-used") || "0";
        const max = selectedShiftOpt.getAttribute("data-max") || "30";
        const tenBsFull = selectedShiftOpt.getAttribute("data-ten-bs") || "Bác sĩ đã chọn";
        showBookingWarningModal(
            "Bác Sĩ Đã Đủ Lượt Khám",
            `${tenBsFull} đã đủ lượt người khám tối đa (${used}/${max}) trong ${shiftVal} ngày ${selectedDate}. Vui lòng chọn bác sĩ, ngày hoặc ca khám khác!`
        );
        return;
    }

    const deptVal = deptSelect.value;
    const maKhoa = selectedDeptOpt ? (selectedDeptOpt.getAttribute("data-ma-khoa") || null) : null;
    const maLichLam = selectedShiftOpt ? (selectedShiftOpt.getAttribute("data-ma-lich-lam") || null) : null;

    const maNhanVienBs = (doctorSelect && doctorSelect.value && doctorSelect.value !== "ANY")
        ? doctorSelect.value
        : (selectedShiftOpt ? (selectedShiftOpt.getAttribute("data-ma-nhan-vien") || null) : null);

    const tenBacSi = (doctorSelect && doctorSelect.value === "ANY" && selectedShiftOpt && selectedShiftOpt.getAttribute("data-ten-bs"))
        ? selectedShiftOpt.getAttribute("data-ten-bs")
        : (selectedDocOpt
            ? (selectedDocOpt.getAttribute("data-ten-bs") || selectedDocOpt.text.replace(/^👨‍⚕️\s*/, ""))
            : "Bác sĩ chuyên khoa");

    const fullNameVal = document.getElementById("bk-fullname").value.trim().toUpperCase();
    const phoneVal = document.getElementById("bk-phone").value.trim();
    const symptomVal = document.getElementById("bk-symptom").value.trim() || "Khám lâm sàng theo lịch hẹn";

    const bookingPayload = {
        ma_nguoi_dung: user.ma_nguoi_dung,
        ma_benh_nhan: user.ma_benh_nhan,
        ma_khoa: maKhoa,
        chuyen_khoa: deptVal,
        ma_lich_lam: maLichLam,
        ma_nhan_vien: maNhanVienBs,
        ten_bac_si: tenBacSi,
        ho_ten: fullNameVal,
        so_dien_thoai: phoneVal,
        khung_gio_hen: shiftVal,
        ngay_hen_kham: selectedDate,
        trieu_chung_ban_dau: symptomVal
    };

    try {
        const result = await saveAppointmentToMySql(bookingPayload);
        if (!result.ok) {
            showBookingWarningModal(
                result.is_full ? "Bác Sĩ Đã Đủ Lượt Khám" : "Không Thể Đặt Lịch",
                result.message || "Không thể đặt lịch khám!"
            );
            if (result.is_full) {
                await onChangeBookingDoctor();
            }
            return;
        }

        loadUserNotifications();

        showBookingSuccessModal({
            ma_lich_hen: result.ma_lich_hen,
            ho_ten: fullNameVal,
            so_dien_thoai: phoneVal,
            chuyen_khoa: deptVal,
            ten_bac_si: tenBacSi,
            ngay_hen_kham: selectedDate,
            khung_gio_hen: shiftVal,
            trieu_chung_ban_dau: symptomVal
        });

        event.target.reset();
        await onChangeBookingDepartment();
        renderHeaderAuthStatus();
    } catch (e) {
        showBookingWarningModal("Lỗi Kết Nối", "Không kết nối được tới Server Laravel (Cổng 8000)!");
    }
}

// =========================================================================
// HỆ THỐNG LỊCH SỬ CHAT AI ĐA PHIÊN & TRA CỨU CHỈ DỰA TRÊN DỮ LIỆU MYSQL
// =========================================================================
function getChatStorageConfig() {
    const user = getCurrentUser();
    if (user && user.ma_nguoi_dung) {
        return {
            storage: localStorage,
            key: `ai_sessions_user_${user.ma_nguoi_dung}`,
            isLogged: true,
            user: user
        };
    }
    return {
        storage: sessionStorage,
        key: "ai_sessions_guest_temp",
        isLogged: false,
        user: null
    };
}

async function initChatSessionsSystem() {
    const cfg = getChatStorageConfig();
    const badge = document.getElementById("ai-storage-mode-badge");
    if (badge) {
        if (cfg.isLogged) {
            badge.className = "text-[11px] text-emerald-400 flex items-center gap-1.5";
            badge.innerHTML = `<span class="material-symbols-outlined text-sm">cloud_done</span><span>Lưu MySQL: ${escapeSafeHtml(cfg.user.ho_ten)}</span>`;
        } else {
            badge.className = "text-[11px] text-amber-300 flex items-center gap-1.5";
            badge.innerHTML = `<span class="material-symbols-outlined text-sm">hourglass_top</span><span>Khách: Tự xóa khi đóng tab</span>`;
        }
    }

    if (cfg.isLogged) {
        try {
            const res = await fetch(`${INDEX_API.LARAVEL_AUTH_URL}/ai-sessions/${cfg.user.ma_nguoi_dung}`, {
                headers: { "Accept": "application/json" }
            });
            const data = await res.json();
            if (res.ok && Array.isArray(data.sessions)) {
                chatSessions = data.sessions.map(s => ({
                    id: "session_" + (s.ma_phien_chat || Date.now()),
                    ma_phien_chat: s.ma_phien_chat || null,
                    title: s.tieu_de_cuoc_tro_chuyen || "Cuộc trò chuyện AI",
                    createdAt: s.thoi_gian_tao || "",
                    messages: (s.messages || []).map(m => ({
                        ma_tin_nhan: m.ma_tin_nhan || null,
                        nguoi_gui: m.nguoi_gui || "NguoiDung",
                        noi_dung: m.noi_dung_tin_nhan || m.noi_dung || "",
                        images: (m.images || []).map(img => typeof img === "string" ? img : (img.duong_dan_anh || "")),
                        booking_suggestion: m.booking_suggestion || null
                    }))
                }));
                cfg.storage.setItem(cfg.key, JSON.stringify(chatSessions));
            } else {
                chatSessions = [];
            }
        } catch (e) {
            const raw = cfg.storage.getItem(cfg.key);
            chatSessions = raw ? JSON.parse(raw) : [];
        }
    } else {
        const raw = cfg.storage.getItem(cfg.key);
        chatSessions = raw ? JSON.parse(raw) : [];
    }

    if (chatSessions.length === 0) {
        createNewSessionObject();
    } else {
        activeSessionId = chatSessions[0].id;
    }

    renderSessionSidebarList();
    renderActiveSessionMessages();
}

function createNewSessionObject() {
    const now = new Date();
    const timeStr = now.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }) +
        " " + now.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });

    const newSession = {
        id: "session_" + Date.now(),
        ma_phien_chat: null,
        title: "Cuộc trò chuyện mới",
        createdAt: timeStr,
        messages: []
    };

    chatSessions.unshift(newSession);
    activeSessionId = newSession.id;
    saveAllChatSessions();
    return newSession;
}

function startNewAiChatSession() {
    const current = chatSessions.find(s => s.id === activeSessionId);
    if (current && current.messages.length === 0) {
        document.getElementById("ai-chat-input").focus();
        return;
    }

    createNewSessionObject();
    renderSessionSidebarList();
    renderActiveSessionMessages();
    document.getElementById("ai-chat-input").focus();
}

function selectAiChatSession(sessionId) {
    activeSessionId = sessionId;
    renderSessionSidebarList();
    renderActiveSessionMessages();
}

async function deleteAiChatSession(sessionId, event) {
    event.stopPropagation();
    const target = chatSessions.find(s => s.id === sessionId);

    if (target && target.ma_phien_chat) {
        try {
            await fetch(`${INDEX_API.LARAVEL_AUTH_URL}/ai-sessions/delete`, {
                method: "POST",
                headers: { "Content-Type": "application/json", "Accept": "application/json" },
                body: JSON.stringify({ ma_phien_chat: target.ma_phien_chat })
            });
        } catch (e) {}
    }

    chatSessions = chatSessions.filter(s => s.id !== sessionId);

    if (chatSessions.length === 0) {
        createNewSessionObject();
    } else if (activeSessionId === sessionId) {
        activeSessionId = chatSessions[0].id;
    }

    saveAllChatSessions();
    renderSessionSidebarList();
    renderActiveSessionMessages();
}

async function clearAllAiChatSessions() {
    if (!confirm("Bạn có chắc muốn xóa toàn bộ lịch sử các cuộc trò chuyện không?")) return;
    const cfg = getChatStorageConfig();

    if (cfg.isLogged) {
        for (const s of chatSessions) {
            if (s.ma_phien_chat) {
                try {
                    await fetch(`${INDEX_API.LARAVEL_AUTH_URL}/ai-sessions/delete`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json", "Accept": "application/json" },
                        body: JSON.stringify({ ma_phien_chat: s.ma_phien_chat })
                    });
                } catch (e) {}
            }
        }
    }

    chatSessions = [];
    createNewSessionObject();
    renderSessionSidebarList();
    renderActiveSessionMessages();
}

function saveAllChatSessions() {
    const cfg = getChatStorageConfig();
    cfg.storage.setItem(cfg.key, JSON.stringify(chatSessions));
}

async function syncMessageToMySql(sessionObj, sender, content, images = []) {
    const user = getCurrentUser();
    if (!user || !user.ma_nguoi_dung) return;

    try {
        const res = await fetch(`${INDEX_API.LARAVEL_AUTH_URL}/ai-sessions/save-message`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                ma_nguoi_dung: user.ma_nguoi_dung,
                ma_phien_chat: sessionObj.ma_phien_chat || null,
                tieu_de_cuoc_tro_chuyen: sessionObj.title,
                nguoi_gui: sender,
                noi_dung_tin_nhan: content,
                images: images
            })
        });
        const data = await res.json();
        if (res.ok && data.ma_phien_chat) {
            sessionObj.ma_phien_chat = data.ma_phien_chat;
            saveAllChatSessions();
        }
    } catch (err) {
        console.error("Không thể đồng bộ tin nhắn AI vào MySQL:", err);
    }
}

function renderSessionSidebarList() {
    const listEl = document.getElementById("ai-session-list");
    const countEl = document.getElementById("ai-session-count");
    if (!listEl) return;

    if (countEl) countEl.textContent = chatSessions.length;

    listEl.innerHTML = chatSessions.map(session => {
        const isActive = session.id === activeSessionId;
        return `
            <div onclick="selectAiChatSession('${session.id}')"
                 class="group px-3 py-2.5 rounded-xl cursor-pointer flex items-center justify-between gap-2 transition ${
                     isActive
                         ? "bg-teal-600 text-white font-semibold shadow-sm"
                         : "bg-white/80 text-slate-700 hover:bg-teal-50 hover:text-teal-800 border border-teal-100/80"
                 }">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                        <span class="material-symbols-outlined text-sm shrink-0 ${isActive ? 'text-white' : 'text-teal-600'}">chat_bubble</span>
                        <p class="truncate text-xs font-semibold">${escapeSafeHtml(session.title)}</p>
                    </div>
                    <span class="text-[10px] ${isActive ? "text-teal-100" : "text-slate-500"} block pl-5 mt-0.5">
                        ${escapeSafeHtml(session.createdAt)} • ${session.messages.length} tin nhắn
                    </span>
                </div>
                <button type="button" onclick="deleteAiChatSession('${session.id}', event)"
                        class="opacity-75 group-hover:opacity-100 ${isActive ? 'text-white hover:text-rose-200' : 'text-slate-400 hover:text-rose-600'} p-1 rounded transition shrink-0"
                        title="Xóa cuộc trò chuyện này">
                    <span class="material-symbols-outlined text-sm">delete</span>
                </button>
            </div>
        `;
    }).join("");
}

function getLocalInitialCareGuidance(deptCode) {
    const map = {
        KH004: {
            steps: [
                "**Nghỉ ngơi và hạn chế vận động mạnh:** Tạm ngừng mang vác nặng hoặc cử động gây tăng đau vùng tay/chân/khớp.",
                "**Chườm đúng cách:** Nếu mới va chạm hoặc sưng nóng (24–48 giờ đầu), hãy **chườm lạnh 15–20 phút/lần** qua khăn mềm và kê cao vùng đau; nếu đau mỏi âm ỉ kéo dài không sưng nóng, có thể **chườm ấm nhẹ** giúp giãn cơ.",
                "**Tránh xử trí sai:** Không tự ý nắn bóp mạnh, đắp lá thuốc không rõ nguồn gốc hoặc tự mua thuốc giảm đau/kháng viêm kê đơn khi chưa hỏi ý kiến bác sĩ."
            ],
            warning: "Sưng to nhanh, bầm tím lan rộng, biến dạng khớp/xương, tê bì mất cảm giác hoặc không cử động được."
        },
        KH002: {
            steps: [
                "**Làm dịu vùng họng/mũi:** Súc miệng nước muối sinh lý 0,9% 2–3 lần/ngày và uống nhiều nước ấm.",
                "**Giữ ấm và nghỉ ngơi:** Giữ ấm cổ, tránh đồ uống lạnh, khói bụi, thuốc lá.",
                "**Không tự dùng kháng sinh** khi chưa có chẩn đoán và đơn thuốc của bác sĩ."
            ],
            warning: "Khó thở, nuốt nghẹn không uống được nước, sốt cao liên tục trên 39°C hoặc ho ra máu."
        },
        KH001: {
            steps: [
                "**Nghỉ ngơi nơi thoáng mát:** Nằm nghỉ, uống đủ nước hoặc oresol nếu có sốt/mệt mỏi.",
                "**Theo dõi chỉ số:** Đo nhiệt độ, huyết áp (nếu có máy) và ghi lại diễn tiến triệu chứng.",
                "**Ăn uống nhẹ nhàng:** Tránh rượu bia, cà phê và không tự ý uống thuốc kê đơn."
            ],
            warning: "Đau tức ngực dữ dội, khó thở, yếu liệt tay chân, nói khó, lơ mơ/ngất hoặc sốt cao không hạ."
        },
        KH011: {
            steps: [
                "**Giữ da sạch và khô thoáng:** Rửa nhẹ bằng nước sạch/nước muối sinh lý, mặc đồ rộng thoáng, tránh gãi gây trầy xước.",
                "**Ngưng tác nhân nghi ngờ:** Tạm ngưng mỹ phẩm, hóa chất hoặc thức ăn nghi dị ứng; có thể chườm mát giảm ngứa.",
                "**Không tự ý bôi thuốc corticoid mạnh** hoặc đắp lá dân gian lên vùng da tổn thương."
            ],
            warning: "Mề đay lan nhanh toàn thân kèm sưng môi/mắt, khó thở, chóng mặt hoặc tổn thương mưng mủ kèm sốt."
        },
        KH009: {
            steps: [
                "**Vệ sinh nhẹ nhàng:** Súc miệng bằng nước muối ấm pha loãng sau ăn để làm sạch kẽ răng.",
                "**Giảm đau tạm thời:** Chườm lạnh ngoài má 10–15 phút, tránh đồ quá nóng/lạnh/cứng bên hàm đau.",
                "**Không tự chọc ổ sưng** và không tự ý mua kháng sinh."
            ],
            warning: "Sưng mặt/má lan rộng, sốt cao, khó há miệng hoặc chảy máu kéo dài không cầm."
        },
        KH010: {
            steps: [
                "**Cho mắt nghỉ ngơi:** Giảm thời gian nhìn màn hình, rửa nhẹ bằng nước muối sinh lý nhỏ mắt chuyên dụng.",
                "**Không dụi mắt:** Giữ tay sạch, tháo kính áp tròng (nếu đeo).",
                "**Không tự ý dùng thuốc nhỏ mắt chứa corticoid** khi chưa có chỉ định của bác sĩ."
            ],
            warning: "Giảm/mất thị lực đột ngột, đau nhức mắt dữ dội kèm buồn nôn hoặc dị vật/hóa chất bắn vào mắt."
        },
        KH012: {
            steps: [
                "**Đặt người bệnh ở tư thế an toàn:** Nằm nơi thoáng khí, nới lỏng quần áo vùng cổ ngực.",
                "**Gọi hỗ trợ cấp cứu ngay:** Gọi **(0236) 3822 292** hoặc **115**.",
                "**Không tự ý cho uống nước/thuốc** nếu người bệnh lơ mơ, co giật hoặc khó thở nặng."
            ],
            warning: "Cần đưa ngay tới **Khoa Cấp Cứu - Hồi Sức Tích Cực (Phòng P114)**."
        }
    };
    return map[deptCode] || {
        steps: [
            "**Nghỉ ngơi và theo dõi:** Tạm ngừng hoạt động gắng sức và ghi chú diễn tiến triệu chứng.",
            "**Chăm sóc an toàn:** Uống đủ nước, ăn uống nhẹ nhàng và giữ vệ sinh sạch sẽ.",
            "**Không tự ý mua thuốc kê đơn** trước khi được bác sĩ thăm khám."
        ],
        warning: "Triệu chứng tăng nặng nhanh, sốt cao kéo dài, khó thở, đau dữ dội hoặc choáng ngất."
    };
}

function detectLocalConfidentialRequest(userMessage) {
    const msgAscii = String(userMessage || "")
        .replace(/đ/g, "d").replace(/Đ/g, "D")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

    const revenueKws = [
        "doanh thu", "loi nhuan", "thu chi", "tong thu", "tien kiem duoc",
        "bao cao tai chinh", "bao cao doanh thu", "thong ke doanh thu",
        "thong ke benh vien", "tong tien vien phi", "quy bhyt benh vien",
        "luong bac si", "luong nhan vien", "muc luong", "ngan sach", "thu nhap"
    ];
    if (revenueKws.some(k => msgAscii.includes(k))) {
        return "🔒 **Xin lỗi, thông tin về doanh thu, tài chính và báo cáo thống kê nội bộ của Trung tâm Y tế là thông tin bảo mật**, không được phép cung cấp qua khung trò chuyện khách hàng.\n\n" +
            "Tôi có thể hỗ trợ bạn tra cứu các thông tin công khai như **bảng giá khám chuyên khoa, giá dịch vụ Cận lâm sàng, quyền lợi BHYT (80%), đội ngũ bác sĩ & lịch khám, quy trình đi khám và tư vấn triệu chứng sức khỏe**.";
    }

    const staffTargets = ["bac si", "bs ", "bs.", "nhan vien", "dieu duong", "y ta", "ky thuat vien", "ktv", "duoc si", "ke toan", "thu ngan", "quan tri", "admin", "giam doc", "truong khoa", "truong ca", "nhan su"];
    const privateFields = ["so dien thoai", "sdt", "dien thoai", "so phone", "zalo", "facebook", "email", "gmail", "cccd", "cmnd", "vneid", "dia chi nha", "nha o dau", "ngay sinh", "mat khau", "password", "tai khoan", "stk", "so tai khoan", "thong tin ca nhan", "thong tin rieng", "thong tin noi bo", "danh sach nhan vien", "ma nhan vien"];
    if (staffTargets.some(t => msgAscii.includes(t)) && privateFields.some(p => msgAscii.includes(p))) {
        return "🔒 **Xin lỗi, tôi không được phép cung cấp thông tin cá nhân hoặc thông tin nội bộ của bác sĩ và nhân viên y tế** (như số điện thoại riêng, email cá nhân, CCCD/VNeID, địa chỉ, tài khoản...) nhằm đảm bảo chính sách bảo mật.\n\n" +
            "Để liên hệ làm việc hoặc đặt lịch khám với bác sĩ tại **TTYT Phường Hải Châu**, bạn vui lòng sử dụng kênh chính thức:\n" +
            "- **Đường dây nóng / Tổng đài 24/7:** **(0236) 3822 292**\n" +
            "- **Email chính thức:** **ttythaichau@danang.gov.vn**\n" +
            "- Hoặc đặt lịch trực tiếp với bác sĩ ngay tại khung **Đăng Ký Lịch Hẹn Khám** trên trang chủ.";
    }

    const secretSystemKws = ["mat khau", "password", "api key", "secret key", "file .env", "cau truc csdl", "danh sach bang", "tat ca benh nhan", "danh sach benh nhan", "sdt benh nhan", "so dien thoai benh nhan", "cccd benh nhan", "benh an cua nguoi khac"];
    if (secretSystemKws.some(k => msgAscii.includes(k))) {
        return "🔒 **Xin lỗi, tôi không thể cung cấp thông tin cơ mật của hệ thống hoặc dữ liệu cá nhân của bệnh nhân khác** qua khung chat nhằm bảo vệ quyền riêng tư và an toàn dữ liệu y tế.\n\n" +
            "Để xem hồ sơ bệnh án của chính mình, bạn vui lòng dùng nút **Tra cứu bệnh án** trên thanh menu hoặc **Đăng nhập** vào tài khoản Bệnh nhân.";
    }

    return null;
}

function buildLocalMedicalTriageFallback(userMessage, hasImages = false, sessionMessages = []) {
    const confidentialReply = detectLocalConfidentialRequest(userMessage);
    if (confidentialReply) {
        return { reply: confidentialReply, booking_suggestion: null };
    }

    const msg = (userMessage || "").toLowerCase().trim();
    const msgAscii = msg.replace(/đ/g, "d").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
    const todayStr = getTodayDateStr();

    const cleanGreeting = msg.replace(/[^\w\sàáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi, "").trim();
    const greetings = ["xin chào", "chào", "chào bạn", "chào bác sĩ", "hi", "hello", "alo", "bác sĩ ơi"];
    if (greetings.includes(cleanGreeting) && !hasImages) {
        return {
            reply: `Xin chào bạn! 👋 Tôi là **Bác sĩ Trợ lý AI** của **Trung tâm Y tế Phường Hải Châu**.\n\nTrung tâm hiện có **${liveDbData.departments.length} chuyên khoa** đồng bộ trực tiếp từ hệ thống. Bạn hãy mô tả triệu chứng để tôi hướng dẫn xử trí ban đầu và gợi ý khoa phù hợp, hoặc hỏi về **quy trình khám, tra cứu bệnh án, thanh toán VNPay/BHYT, bảng giá, bác sĩ và lịch trực** nhé!`,
            booking_suggestion: null
        };
    }

    if (["tra cứu bệnh án", "xem hồ sơ bệnh án", "tìm bệnh án", "xem kết quả khám"].some(k => msg.includes(k))) {
        return {
            reply:
                "📋 **Hướng dẫn Tra cứu Hồ sơ Bệnh án trên Website TTYT Phường Hải Châu:**\n" +
                "1. Bấm nút **Tra cứu bệnh án** trên thanh menu đầu trang (hoặc dùng khung tra cứu nhanh trên trang chủ).\n" +
                "2. Nhập **Mã hồ sơ (HS...)**, **Mã bệnh nhân (BN...)**, **Họ tên**, **Số CCCD/VNeID** hoặc **Số thẻ BHYT**.\n" +
                "3. Kết hợp lọc theo **Chuyên khoa** và **Ngày khám** rồi nhấn **Tra cứu hồ sơ** để xem sinh hiệu, kết quả/ảnh CLS, đơn thuốc và viện phí.",
            booking_suggestion: null
        };
    }

    if (["quy trình", "giờ làm việc", "mấy giờ", "thanh toán", "vnpay", "bhyt", "website có gì", "chức năng của web"].some(k => msg.includes(k)) && !["đặt lịch", "đặt hẹn", "đặt cho tôi"].some(k => msg.includes(k))) {
        return {
            reply:
                "🏥 **Thông tin vận hành & Quy trình khám tại TTYT Phường Hải Châu:**\n" +
                "- **Giờ làm việc 3 ca 24/7:** Ca Sáng (**07:00 – 11:30**), Ca Chiều (**13:00 – 16:30**), Ca Đêm (**16:30 – 07:00**).\n" +
                "- **Hotline cấp cứu 24/7:** **(0236) 3822 292** • Email: **ttythaichau@danang.gov.vn**.\n" +
                "- **Quy trình 4 bước:** Đặt lịch trực tuyến → Tiếp đón AI OCR 2 mặt & đo sinh hiệu tại **Phòng P101** → Khám chuyên khoa & Cận lâm sàng (**P201–P206**) → Thanh toán 2 đợt tại **Quầy Kế toán P104** (hỗ trợ **VNPay, Ví VNeID, Tiền mặt**, BHYT chi trả **80%**, gửi hóa đơn về Gmail) và nhận thuốc tại **Quầy Dược P105**.",
            booking_suggestion: null
        };
    }

    if (!liveDbData.loaded || liveDbData.departments.length === 0) {
        return {
            reply: "⚠️ Hiện chưa kết nối được tới máy chủ dữ liệu (Laravel cổng 8000 / FastAPI cổng 8001) nên tôi không thể tra cứu thông tin chính xác từ cơ sở dữ liệu. Vui lòng khởi chạy máy chủ hoặc gọi **(0236) 3822 292**.",
            booking_suggestion: null
        };
    }

    const wantsBooking = ["đặt lịch", "đặt hẹn", "đăng ký khám", "đặt cho tôi", "lập phiếu"].some(k => msg.includes(k));

    if (["khoa nào", "danh sách khoa", "các chuyên khoa", "giá khám", "bảng giá khám"].some(k => msg.includes(k)) && !wantsBooking) {
        const lines = [`🏥 **Danh sách ${liveDbData.departments.length} Chuyên khoa & Giá khám niêm yết từ CSDL MySQL:**`];
        liveDbData.departments.forEach(d => {
            lines.push(`- **${d.ten_khoa}** (Phòng **${d.so_phong}**) — Giá khám: **${formatVnd(d.gia_kham)}**`);
        });
        lines.push("\n💳 Thẻ BHYT đúng tuyến được hỗ trợ chi trả **80%**. Bạn muốn đặt lịch khoa nào?");
        return { reply: lines.join("\n"), booking_suggestion: null };
    }

    if (["cận lâm sàng", "bảng giá cls", "giá siêu âm", "giá x-quang", "giá mri", "giá ct", "giá xét nghiệm"].some(k => msg.includes(k)) && !wantsBooking) {
        const lines = [`🔬 **Danh mục Dịch vụ Cận lâm sàng từ CSDL MySQL (${liveDbData.clsServices.length} dịch vụ):**`];
        liveDbData.clsServices.slice(0, 15).forEach(c => {
            lines.push(`- **${c.ten_dich_vu_cls}** (Phòng **${c.so_phong || "P201"}**) — Đơn giá: **${formatVnd(c.don_gia_cls)}**`);
        });
        return { reply: lines.join("\n"), booking_suggestion: null };
    }

    const symptomKws = ["dau", "nhuc", "sot", "ho ", "ho,", "ho.", "bi ho", "cam", "cum", "chong mat", "buon non", "tieu chay", "ngua", "man do", "me day", "sung", "bam tim", "bong gan", "te bi", "kho tho", "nghet mui", "so mui", "chay mau", "met moi", "viem", "di ung", "vet thuong", "nhin mo", "do mat", "u tai", "da day", "huyet ap", "trieu chung", "kham khoa nao", "thi phai lam sao", "so cuu"];
    if (!wantsBooking && !hasImages && !symptomKws.some(k => msgAscii.includes(k))) {
        return {
            reply:
                "🤖 Tôi là **Bác sĩ Trợ lý AI của TTYT Phường Hải Châu**. Tôi có thể hỗ trợ bạn:\n" +
                "- **Tư vấn triệu chứng sức khỏe:** Hướng dẫn cách xử trí an toàn ban đầu tại nhà trước rồi gợi ý chuyên khoa phù hợp.\n" +
                "- **Thông tin công khai tại Trung tâm:** Bảng giá khám chuyên khoa, dịch vụ Cận lâm sàng, đội ngũ bác sĩ & lịch khám, quy trình BHYT/VNPay và hướng dẫn tra cứu bệnh án của bạn.\n" +
                "- **Đường dây nóng 24/7:** **(0236) 3822 292**.",
            booking_suggestion: null
        };
    }

    let lookupText = msg;
    if (wantsBooking && Array.isArray(sessionMessages)) {
        const prevUser = sessionMessages
            .filter(m => m.nguoi_gui === "NguoiDung" && !["đặt lịch", "đặt hẹn", "đặt cho tôi"].some(k => (m.noi_dung || "").toLowerCase().includes(k)))
            .map(m => m.noi_dung)
            .slice(-2)
            .join("; ");
        if (prevUser) lookupText = prevUser.toLowerCase();
    }

    const normalizedLookup = lookupText.replace(/\s*-\s*/g, " ");
    const rules = [
        ["KH012", ["cấp cứu", "ngất", "khó thở dữ dội", "đau ngực dữ dội", "co giật"]],
        ["KH002", ["tai mũi họng", "họng", "ho", "tai", "mũi", "xoang", "amidan", "đờm", "nghẹt mũi"]],
        ["KH004", ["cơ xương khớp", "xương khớp", "đau tay", "đau chân", "đau vai", "khớp", "xương", "lưng", "gối", "cổ tay", "cánh tay", "tê bì", "gout", "thoái hóa", "bong gân"]],
        ["KH005", ["châm cứu", "bấm huyệt", "vật lý trị liệu", "phục hồi chức năng", "cổ truyền"]],
        ["KH006", ["tiểu phẫu", "cắt chỉ", "thay băng", "áp xe", "vết thương", "sỏi thận", "ngoại tổng hợp"]],
        ["KH007", ["thai", "phụ khoa", "phụ sản", "kinh nguyệt", "bầu"]],
        ["KH008", ["trẻ em", "em bé", "bé ", "nhi"]],
        ["KH009", ["răng hàm mặt", "răng", "nướu", "lợi", "sâu răng"]],
        ["KH010", ["mắt", "nhìn mờ", "đỏ mắt", "cận thị"]],
        ["KH011", ["da liễu", "truyền nhiễm", "ngứa da", "mẩn đỏ", "nấm da", "mề đay", "zona"]],
        ["KH003", ["siêu âm", "x-quang", "xét nghiệm", "mri", "ct", "nội soi", "cận lâm sàng"]],
        ["KH001", ["nội tổng quát", "huyết áp", "tim mạch", "đau đầu", "chóng mặt", "tiểu đường", "dạ dày", "sốt"]]
    ];

    let matchedDept = liveDbData.departments.find(d => {
        const fullNorm = d.ten_khoa.toLowerCase().replace(/\s*-\s*/g, " ");
        const shortNorm = fullNorm.replace(/^khoa\s+/i, "").trim();
        return normalizedLookup.includes(fullNorm) || normalizedLookup.includes(shortNorm) || normalizedLookup.includes(d.so_phong.toLowerCase());
    });
    if (!matchedDept) {
        for (const [code, kws] of rules) {
            if (liveDbData.deptByCode[code] && kws.some(k => normalizedLookup.includes(k))) {
                matchedDept = liveDbData.deptByCode[code];
                break;
            }
        }
    }
    if (!matchedDept) {
        matchedDept = liveDbData.deptByCode["KH001"] || liveDbData.departments[0];
    }

    const care = getLocalInitialCareGuidance(matchedDept.ma_khoa);
    const careText = care.steps.map(st => `- ${st}`).join("\n");

    const docs = liveDbData.doctorsByDept[matchedDept.ma_khoa] || [];
    const docNames = docs.slice(0, 3).map(d => d.ho_ten).join(", ") || "Bác sĩ trực chuyên khoa";

    const nextSched = (liveDbData.schedules || []).find(
        s => String(s.ngay_lam_viec || "").substring(0, 10) >= todayStr &&
             (s.ten_khoa === matchedDept.ten_khoa || s.so_phong === matchedDept.so_phong)
    );
    const nextDate = nextSched ? String(nextSched.ngay_lam_viec).substring(0, 10) : todayStr;
    const nextShift = nextSched ? getBookingShiftMeta(nextSched.ca_truc).value : "Ca Sáng (07:00 - 11:30)";
    const nextDocId = nextSched ? nextSched.ma_nhan_vien : (docs[0] ? docs[0].ma_nhan_vien : null);

    const reply =
        `🩺 **1. Hướng giải quyết & chăm sóc sơ bộ ban đầu tại nhà:**\n${careText}\n\n` +
        `⚠️ **2. Dấu hiệu cảnh báo cần đi khám / cấp cứu ngay:**\n` +
        `- ${care.warning} Nếu gặp các dấu hiệu này, hãy đến ngay **Khoa Cấp Cứu - Hồi Sức Tích Cực (P114)** hoặc gọi **(0236) 3822 292**.\n\n` +
        `🏥 **3. Chuyên khoa phù hợp tại TTYT Phường Hải Châu (Dữ liệu MySQL):**\n` +
        `- **Chuyên khoa:** **${matchedDept.booking_value}** — Giá khám: **${formatVnd(matchedDept.gia_kham)}** (BHYT hỗ trợ 80%).\n` +
        `- **Chuyên môn khoa:** ${matchedDept.mo_ta_chuyen_mon || "Khám chữa bệnh chuyên khoa"}.\n` +
        `- **Bác sĩ phụ trách:** ${docNames}.\n` +
        `- **Lưu ý:** Khi đến khám vui lòng ghé **Quầy Tiếp đón P101** trước để kiểm tra VNeID/BHYT và đo sinh hiệu.\n\n` +
        (wantsBooking
            ? `📋 Tôi đã điền sẵn **Phiếu Đặt Lịch Khám** bên dưới theo đúng dữ liệu hệ thống. Bạn hãy bấm **"Xác nhận đặt lịch ngay"** nhé!`
            : `👉 Nếu bạn muốn đặt lịch khám ngay, hãy nhắn **"Hãy đặt lịch cho tôi"** nhé!`);

    return {
        reply,
        booking_suggestion: wantsBooking ? {
            ma_khoa: matchedDept.ma_khoa,
            ma_nhan_vien: nextDocId,
            chuyen_khoa: matchedDept.booking_value,
            ca_kham: nextShift,
            ngay_hen: nextDate,
            trieu_chung_tom_tat: (lookupText || userMessage || "Khám theo tư vấn phân luồng AI").substring(0, 200)
        } : null
    };
}

function formatAiMarkdownText(text) {
    if (!text) return "";
    return escapeSafeHtml(text)
        .replace(/\*\*(.*?)\*\*/g, '<strong class="font-bold text-teal-900">$1</strong>')
        .replace(/\*(.*?)\*/g, '<em class="italic text-slate-600">$1</em>');
}

function renderActiveSessionMessages() {
    const box = document.getElementById("ai-chat-messages");
    const titleEl = document.getElementById("ai-current-session-title");
    if (!box) return;

    const currentSession = chatSessions.find(s => s.id === activeSessionId);
    if (titleEl && currentSession) {
        titleEl.textContent = currentSession.title;
    }

    const deptCnt = liveDbData.departments.length || 12;
    box.innerHTML = `
        <div class="flex items-start gap-2.5">
            <div class="w-7 h-7 rounded-full bg-teal-600/15 text-teal-700 flex items-center justify-center shrink-0 mt-0.5">
                <span class="material-symbols-outlined text-base">smart_toy</span>
            </div>
            <div class="bg-white p-3 rounded-xl rounded-tl-none shadow-sm border border-slate-200 text-sm text-slate-700 max-w-[88%]">
                Xin chào! Tôi là Bác sĩ Trợ lý AI của <b>TTYT Phường Hải Châu</b> (đồng bộ trực tiếp <b>${deptCnt} chuyên khoa</b> từ MySQL).<br>
                Hãy mô tả triệu chứng, hỏi <b>giá khám / dịch vụ CLS / bác sĩ / lịch trực</b> hoặc gửi <b>📷 ảnh triệu chứng</b>. Khi cần đặt lịch, hãy nhắn <b>"Hãy đặt lịch cho tôi"</b> nhé!
            </div>
        </div>
    `;

    if (!currentSession) return;

    currentSession.messages.forEach((msg, idx) => {
        if (msg.nguoi_gui === "NguoiDung") {
            renderUserBubbleDOM(msg.noi_dung, msg.images || []);
        } else {
            renderAiBubbleDOM(msg.noi_dung, msg.booking_suggestion || null, idx);
        }
    });
}

function toggleAiHistorySidebar() {
    const sidebar = document.getElementById("ai-history-sidebar");
    if (sidebar) sidebar.classList.toggle("hidden");
}

function toggleAiChatPopup() {
    const win = document.getElementById("ai-chat-popup");
    win.classList.toggle("hidden");
    if (!win.classList.contains("hidden")) {
        document.getElementById("ai-chat-input").focus();
    }
}

function quickAskSymptom(text) {
    const input = document.getElementById("ai-chat-input");
    input.value = text;
    sendSymptomChatToAi(new Event("submit"));
}

// =========================================================================
// CHỌN NHIỀU ẢNH TRIỆU CHỨNG & GỬI LÊN SERVER AI (FASTAPI 8001)
// =========================================================================
function onSelectSymptomImages(event) {
    const files = Array.from(event.target.files);
    symptomImageFiles = symptomImageFiles.concat(files);
    renderSymptomPreviewStrip();
}

function removeSelectedSymptomImage(index) {
    symptomImageFiles.splice(index, 1);
    renderSymptomPreviewStrip();
}

function renderSymptomPreviewStrip() {
    const strip = document.getElementById("ai-image-preview-strip");
    if (!strip) return;
    strip.innerHTML = "";
    if (symptomImageFiles.length === 0) {
        strip.classList.add("hidden");
        return;
    }
    strip.classList.remove("hidden");
    symptomImageFiles.forEach((file, idx) => {
        const wrap = document.createElement("div");
        wrap.className = "relative shrink-0";
        wrap.innerHTML = `
            <img src="${URL.createObjectURL(file)}" class="w-14 h-14 object-cover rounded-lg border-2 border-teal-600"/>
            <button type="button" onclick="removeSelectedSymptomImage(${idx})" class="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-red-600 text-white text-xs flex items-center justify-center shadow">×</button>
        `;
        strip.appendChild(wrap);
    });
}

function fileToDataUrl(file) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.readAsDataURL(file);
    });
}

async function sendSymptomChatToAi(event) {
    if (event && event.preventDefault) event.preventDefault();
    const input = document.getElementById("ai-chat-input");
    const message = input.value.trim();

    if (!message && symptomImageFiles.length === 0) return;

    let currentSession = chatSessions.find(s => s.id === activeSessionId);
    if (!currentSession) {
        currentSession = createNewSessionObject();
    }

    const savedImageUrls = await Promise.all(symptomImageFiles.map(f => fileToDataUrl(f)));
    const displayMessage = message || `(Đã gửi ${savedImageUrls.length} ảnh triệu chứng)`;

    if (currentSession.messages.length === 0) {
        currentSession.title = displayMessage.length > 28
            ? displayMessage.substring(0, 28) + "..."
            : displayMessage;
    }

    currentSession.messages.push({
        nguoi_gui: "NguoiDung",
        noi_dung: displayMessage,
        images: savedImageUrls
    });
    saveAllChatSessions();
    renderSessionSidebarList();
    renderUserBubbleDOM(displayMessage, savedImageUrls);

    await syncMessageToMySql(currentSession, "NguoiDung", displayMessage, savedImageUrls);

    const formData = new FormData();
    formData.append("message", message || "Hãy phân tích các hình ảnh triệu chứng này giúp tôi");
    formData.append(
        "history_json",
        JSON.stringify(currentSession.messages.map(m => ({ nguoi_gui: m.nguoi_gui, noi_dung: m.noi_dung })))
    );

    const activeUser = getCurrentUser();
    formData.append(
        "user_context_json",
        JSON.stringify({
            is_logged_in: Boolean(activeUser && activeUser.ma_nguoi_dung),
            vai_tro: activeUser ? (activeUser.vai_tro || "BenhNhan") : "KhachVangLai"
        })
    );

    if (liveDbData.loaded) {
        const todayStr = getTodayDateStr();
        const compactDb = {
            departments: liveDbData.departments,
            rooms: liveDbData.rooms,
            doctors: liveDbData.doctors,
            cls_services: liveDbData.clsServices,
            medicines: liveDbData.medicines,
            upcoming_schedules: (liveDbData.schedules || [])
                .filter(s => String(s.ngay_lam_viec || "").substring(0, 10) >= todayStr)
                .slice(0, 150)
        };
        formData.append("db_snapshot_json", JSON.stringify(compactDb));
    }

    symptomImageFiles.forEach(file => {
        formData.append("symptom_images", file);
    });

    const hadImages = symptomImageFiles.length > 0;
    input.value = "";
    symptomImageFiles = [];
    document.getElementById("ai-symptom-file-input").value = "";
    renderSymptomPreviewStrip();

    const loadingId = renderAiLoadingBubble();

    let aiResponseData = null;
    try {
        const res = await fetch(INDEX_API.FASTAPI_CHAT_URL, {
            method: "POST",
            body: formData
        });
        if (res.ok) {
            aiResponseData = await res.json();
        } else {
            aiResponseData = buildLocalMedicalTriageFallback(message, hadImages, currentSession.messages);
        }
    } catch (networkOrCorsError) {
        aiResponseData = buildLocalMedicalTriageFallback(message, hadImages, currentSession.messages);
    }

    removeBubbleById(loadingId);

    if (aiResponseData && aiResponseData.booking_suggestion) {
        await autoFillHomepageBookingForm(aiResponseData.booking_suggestion);
    }

    const replyText = (aiResponseData && aiResponseData.reply) ? aiResponseData.reply : "Đã tra cứu thông tin từ hệ thống.";
    const suggestionObj = (aiResponseData && aiResponseData.booking_suggestion) ? aiResponseData.booking_suggestion : null;

    const msgIndex = currentSession.messages.length;
    renderAiBubbleDOM(replyText, suggestionObj, msgIndex);

    currentSession.messages.push({
        nguoi_gui: "AI",
        noi_dung: replyText,
        booking_suggestion: suggestionObj,
        images: []
    });
    saveAllChatSessions();
    renderSessionSidebarList();

    await syncMessageToMySql(currentSession, "AI", replyText, []);
}

function renderUserBubbleDOM(text, imgUrls = []) {
    const box = document.getElementById("ai-chat-messages");
    const div = document.createElement("div");
    div.className = "flex flex-col items-end gap-1.5";
    let imgsHtml = "";
    if (imgUrls && imgUrls.length > 0) {
        imgsHtml = `<div class="flex gap-1.5 flex-wrap justify-end">` +
            imgUrls.map(u => `<img src="${u}" class="w-16 h-16 object-cover rounded-lg border-2 border-teal-600 shadow-sm">`).join("") +
            `</div>`;
    }
    div.innerHTML = `
        ${imgsHtml}
        <div class="bg-teal-600 text-white px-3.5 py-2.5 rounded-xl rounded-tr-none text-sm max-w-[85%] whitespace-pre-wrap shadow-sm">${escapeSafeHtml(text)}</div>
    `;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
}

function renderAiLoadingBubble() {
    const box = document.getElementById("ai-chat-messages");
    const id = "ai-wait-" + Date.now();
    const div = document.createElement("div");
    div.id = id;
    div.className = "flex items-start gap-2";
    div.innerHTML = `
        <div class="bg-white px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-500 flex items-center gap-2 shadow-sm">
            <span class="w-2.5 h-2.5 rounded-full bg-teal-600 animate-ping"></span>
            <span>Bác sĩ AI đang tra cứu dữ liệu MySQL...</span>
        </div>
    `;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return id;
}

function removeBubbleById(id) {
    const el = document.getElementById(id);
    if (el) el.remove();
}

function renderAiBubbleDOM(replyText, bookingSuggestion = null, cardIndex = Date.now()) {
    const box = document.getElementById("ai-chat-messages");
    const user = getCurrentUser();
    const todayStr = getTodayDateStr();
    const div = document.createElement("div");
    div.className = "flex items-start gap-2.5";

    let bookingCardHtml = "";
    if (bookingSuggestion && bookingSuggestion.chuyen_khoa) {
        const defaultName = user ? (user.ho_ten || "") : "";
        const defaultPhone = user ? (user.so_dien_thoai || "") : "";
        const validSuggestedDate = (bookingSuggestion.ngay_hen && bookingSuggestion.ngay_hen >= todayStr)
            ? bookingSuggestion.ngay_hen
            : todayStr;

        bookingCardHtml = `
            <div class="mt-3 p-3.5 rounded-xl bg-emerald-50/90 border border-emerald-300 text-slate-800 space-y-2.5">
                <div class="flex items-center justify-between border-b border-emerald-200 pb-2">
                    <span class="font-bold text-xs text-emerald-900 flex items-center gap-1">
                        <span class="material-symbols-outlined text-base text-emerald-700">assignment_turned_in</span>
                        PHIẾU ĐẶT LỊCH KHÁM ĐÃ ĐIỀN SẴN BỞI AI
                    </span>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-200 text-emerald-900">Đúng dữ liệu MySQL</span>
                </div>

                <div class="grid grid-cols-1 gap-2 text-xs">
                    <div class="grid grid-cols-2 gap-2">
                        <div>
                            <label class="text-[11px] font-semibold text-slate-600 block">Họ tên bệnh nhân *</label>
                            <input id="ai-bk-name-${cardIndex}" type="text" value="${escapeSafeHtml(defaultName)}" placeholder="Nhập họ tên..." class="w-full h-8 px-2 rounded border-slate-300 text-xs bg-white font-semibold"/>
                        </div>
                        <div>
                            <label class="text-[11px] font-semibold text-slate-600 block">Số điện thoại *</label>
                            <input id="ai-bk-phone-${cardIndex}" type="tel" value="${escapeSafeHtml(defaultPhone)}" placeholder="Nhập SĐT..." class="w-full h-8 px-2 rounded border-slate-300 text-xs bg-white font-semibold"/>
                        </div>
                    </div>

                    <div>
                        <label class="text-[11px] font-semibold text-slate-600 block">Chuyên khoa AI chỉ định</label>
                        <input id="ai-bk-dept-${cardIndex}" type="text"
                               data-ma-khoa="${escapeSafeHtml(bookingSuggestion.ma_khoa || "")}"
                               data-ma-nv="${escapeSafeHtml(bookingSuggestion.ma_nhan_vien || "")}"
                               value="${escapeSafeHtml(bookingSuggestion.chuyen_khoa)}" readonly
                               class="w-full h-8 px-2 rounded border-emerald-300 bg-emerald-100/60 text-emerald-900 font-bold text-xs"/>
                    </div>

                    <div class="grid grid-cols-2 gap-2">
                        <div>
                            <label class="text-[11px] font-semibold text-slate-600 block">Ca khám</label>
                            <input id="ai-bk-shift-${cardIndex}" type="text" value="${escapeSafeHtml(bookingSuggestion.ca_kham || "Ca Sáng (07:00 - 11:30)")}" class="w-full h-8 px-2 rounded border-slate-300 text-xs bg-white"/>
                        </div>
                        <div>
                            <label class="text-[11px] font-semibold text-slate-600 block">Ngày hẹn khám *</label>
                            <input id="ai-bk-date-${cardIndex}" type="date" min="${todayStr}" value="${validSuggestedDate}" class="w-full h-8 px-2 rounded border-slate-300 text-xs bg-white"/>
                        </div>
                    </div>

                    <div>
                        <label class="text-[11px] font-semibold text-slate-600 block">Tóm tắt triệu chứng gửi Bác sĩ</label>
                        <input id="ai-bk-symptom-${cardIndex}" type="text" value="${escapeSafeHtml(bookingSuggestion.trieu_chung_tom_tat || "")}" class="w-full h-8 px-2 rounded border-slate-300 text-xs bg-white"/>
                    </div>
                </div>

                <div class="flex flex-col sm:flex-row gap-2 pt-1">
                    <button id="btn-ai-confirm-${cardIndex}" type="button" onclick="confirmAiBookingDirectly('${cardIndex}')" class="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow flex items-center justify-center gap-1 transition">
                        <span class="material-symbols-outlined text-sm">check_circle</span>
                        <span>Xác nhận đặt lịch ngay</span>
                    </button>
                    <button type="button" onclick="scrollAndHighlightBookingForm()" class="py-2 px-3 rounded-lg bg-white hover:bg-slate-100 text-teal-700 border border-teal-600/40 font-bold text-xs flex items-center justify-center gap-1 transition">
                        <span class="material-symbols-outlined text-sm">open_in_new</span>
                        <span>Xem trên biểu mẫu</span>
                    </button>
                </div>
            </div>
        `;
    }

    div.innerHTML = `
        <div class="w-7 h-7 rounded-full bg-teal-600/15 text-teal-700 flex items-center justify-center shrink-0 mt-0.5">
            <span class="material-symbols-outlined text-base">smart_toy</span>
        </div>
        <div class="bg-white p-3.5 rounded-xl rounded-tl-none shadow-sm border border-slate-200 text-sm text-slate-800 max-w-[90%] leading-relaxed">
            <div class="whitespace-pre-wrap">${formatAiMarkdownText(replyText)}</div>
            ${bookingCardHtml}
        </div>
    `;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
}

// =========================================================================
// BỘ ĐIỀU KHIỂN SLIDER 3 ẢNH BANNER TỰ ĐỘNG CHUYỂN
// =========================================================================
let currentHeroSlideIndex = 0;
let heroSlideInterval = null;
const HERO_SLIDE_DELAY_MS = 4000;

function initHeroBannerSlider() {
    const slides = document.querySelectorAll("#hero-banner-slider .hero-slide");
    if (!slides || slides.length === 0) return;

    showHeroBannerSlide(0);
    startHeroBannerAutoPlay();

    const sliderBox = document.getElementById("hero-banner-slider")?.parentElement;
    if (sliderBox) {
        sliderBox.addEventListener("mouseenter", stopHeroBannerAutoPlay);
        sliderBox.addEventListener("mouseleave", startHeroBannerAutoPlay);
    }
}

function showHeroBannerSlide(index) {
    const slides = document.querySelectorAll("#hero-banner-slider .hero-slide");
    const dots = document.querySelectorAll(".hero-slide-dot");
    if (!slides || slides.length === 0) return;

    currentHeroSlideIndex = (index + slides.length) % slides.length;

    slides.forEach((slide, idx) => {
        if (idx === currentHeroSlideIndex) {
            slide.classList.remove("opacity-0", "pointer-events-none", "z-0");
            slide.classList.add("opacity-100", "z-10");
        } else {
            slide.classList.remove("opacity-100", "z-10");
            slide.classList.add("opacity-0", "pointer-events-none", "z-0");
        }
    });

    dots.forEach((dot, idx) => {
        if (idx === currentHeroSlideIndex) {
            dot.className = "hero-slide-dot w-7 h-2.5 rounded-full bg-white shadow transition-all";
        } else {
            dot.className = "hero-slide-dot w-2.5 h-2.5 rounded-full bg-white/50 hover:bg-white/80 transition-all";
        }
    });
}

function nextHeroBannerSlide() {
    showHeroBannerSlide(currentHeroSlideIndex + 1);
    restartHeroBannerAutoPlay();
}

function prevHeroBannerSlide() {
    showHeroBannerSlide(currentHeroSlideIndex - 1);
    restartHeroBannerAutoPlay();
}

function goToHeroBannerSlide(index) {
    showHeroBannerSlide(index);
    restartHeroBannerAutoPlay();
}

function startHeroBannerAutoPlay() {
    stopHeroBannerAutoPlay();
    heroSlideInterval = setInterval(() => {
        showHeroBannerSlide(currentHeroSlideIndex + 1);
    }, HERO_SLIDE_DELAY_MS);
}

function stopHeroBannerAutoPlay() {
    if (heroSlideInterval) {
        clearInterval(heroSlideInterval);
        heroSlideInterval = null;
    }
}

function restartHeroBannerAutoPlay() {
    stopHeroBannerAutoPlay();
    startHeroBannerAutoPlay();
}

// =========================================================================
// HỆ THỐNG THÔNG BÁO RÚT GỌN & HỘP THOẠI XEM CHI TIẾT (THONG_BAO)
// =========================================================================
function formatRelativeNotificationTime(dateStr) {
    if (!dateStr) return "";
    const parsed = new Date(String(dateStr).replace(" ", "T"));
    if (isNaN(parsed.getTime())) return String(dateStr).substring(0, 10);

    const diffSec = Math.floor((Date.now() - parsed.getTime()) / 1000);
    if (diffSec < 60) return "Vừa xong";

    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} phút`;

    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} giờ`;

    const diffDay = Math.floor(diffHour / 24);
    if (diffDay < 30) return `${diffDay} ngày`;

    const d = String(parsed.getDate()).padStart(2, "0");
    const m = String(parsed.getMonth() + 1).padStart(2, "0");
    const y = parsed.getFullYear();
    return `${d}/${m}/${y}`;
}

function initUserNotificationBell() {
    const user = getCurrentUser();
    if (!user || !user.ma_nguoi_dung) return;

    const userMenuBox = document.getElementById("header-user-dropdown-wrapper") || document.getElementById("header-user-menu");
    if (userMenuBox && !document.getElementById("header-notif-wrapper")) {
        if (userMenuBox.parentElement) {
            userMenuBox.parentElement.classList.add("flex", "items-center", "gap-2");
        }

        const notifWrapper = document.createElement("div");
        notifWrapper.id = "header-notif-wrapper";
        notifWrapper.className = "relative inline-block";
        notifWrapper.innerHTML = `
            <button type="button" onclick="toggleNotificationDropdown(event)"
                    class="h-10 px-3.5 rounded-full bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 font-bold text-xs flex items-center gap-1.5 relative transition shadow-2xs"
                    title="Xem thông báo">
                <span>Thông báo</span>
                <span id="header-notif-badge"
                      class="hidden min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white font-extrabold text-[10px] flex items-center justify-center">
                    0
                </span>
            </button>

            <div id="header-notif-dropdown"
                 class="hidden absolute right-0 mt-2 w-80 sm:w-[360px] bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden z-50">
                <div class="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-white">
                    <h4 class="font-heading font-extrabold text-base text-slate-900">Thông báo</h4>
                    <span class="text-[11px] font-semibold text-slate-400">Bấm để xem chi tiết</span>
                </div>

                <div id="header-notif-list" class="max-h-[380px] overflow-y-auto p-1.5 space-y-0.5 bg-white">
                    <div class="p-6 text-center text-xs text-slate-400">Đang tải thông báo...</div>
                </div>
            </div>
        `;
        userMenuBox.parentElement.insertBefore(notifWrapper, userMenuBox);
    }

    ensureNotificationDetailModalDOM();
    loadUserNotifications();
}

function toggleNotificationDropdown(event) {
    if (event) event.stopPropagation();
    const drop = document.getElementById("header-notif-dropdown");
    if (!drop) return;
    drop.classList.toggle("hidden");
    if (!drop.classList.contains("hidden")) {
        loadUserNotifications();
    }
}

async function loadUserNotifications() {
    const user = getCurrentUser();
    if (!user || !user.ma_nguoi_dung) return;

    try {
        const res = await fetch(`${NOTIFICATION_API_BASE}/user/${encodeURIComponent(user.ma_nguoi_dung)}`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success") return;

        const badge = document.getElementById("header-notif-badge");
        const listBox = document.getElementById("header-notif-list");
        const list = data.notifications || [];
        cachedUserNotifications = list;

        if (badge) {
            if (list.length > 0) {
                badge.textContent = list.length;
                badge.classList.remove("hidden");
            } else {
                badge.classList.add("hidden");
            }
        }

        if (!listBox) return;
        if (list.length === 0) {
            listBox.innerHTML = `
                <div class="p-6 text-center text-xs text-slate-400">
                    Hiện chưa có thông báo nào.
                </div>
            `;
            return;
        }

        listBox.innerHTML = list.map((n, index) => {
            let prefix = "Nhắc lịch hẹn:";
            if (n.loai_thong_bao === "UuDai") prefix = "Ưu đãi y tế:";
            else if (n.loai_thong_bao === "HoaDonThanhToan") prefix = "Thanh toán viện phí:";

            const relTime = formatRelativeNotificationTime(n.ngay_tao);

            return `
                <button type="button" onclick="openNotificationDetailModal(${index})"
                        class="w-full text-left px-3 py-2.5 rounded-xl hover:bg-slate-100/90 flex items-center gap-3 transition">
                    <img src="../img/logo3.jpg" alt="TTYT Phường Hải Châu"
                         class="w-12 h-12 rounded-full object-contain bg-white border border-slate-200 p-1 shrink-0"/>
                    <div class="flex-1 min-w-0">
                        <p class="text-[13px] text-slate-700 leading-snug line-clamp-2">
                            <span class="font-bold text-slate-900">${prefix}</span>
                            ${escapeSafeHtml(n.tieu_de)}
                        </p>
                        <span class="text-[11px] font-medium text-slate-500 mt-1 block">${relTime}</span>
                    </div>
                </button>
            `;
        }).join("");
    } catch (e) {
        console.error("Lỗi tải thông báo:", e);
    }
}

function ensureNotificationDetailModalDOM() {
    if (document.getElementById("user-notification-detail-modal")) return;

    const modal = document.createElement("div");
    modal.id = "user-notification-detail-modal";
    modal.className = "fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm hidden items-center justify-center p-4";
    modal.addEventListener("click", (e) => {
        if (e.target === modal) closeNotificationDetailModal();
    });

    modal.innerHTML = `
        <div class="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 animate-[fadeIn_0.18s_ease-out]">
            <div class="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
                <div class="flex items-center gap-2">
                    <span id="ndm-type-badge" class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-teal-100 text-teal-800">Thông báo</span>
                    <span id="ndm-code" class="text-xs font-mono font-bold text-slate-500"></span>
                </div>
                <button type="button" onclick="closeNotificationDetailModal()"
                        class="w-8 h-8 rounded-full hover:bg-slate-200 text-slate-500 font-bold text-lg flex items-center justify-center transition">
                    ×
                </button>
            </div>

            <div class="p-6 space-y-4 text-sm">
                <div>
                    <h3 id="ndm-title" class="font-heading font-extrabold text-base sm:text-lg text-slate-900 leading-snug"></h3>
                    <p id="ndm-time" class="text-xs text-slate-500 mt-1"></p>
                </div>

                <div id="ndm-content"
                     class="p-4 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 text-xs sm:text-sm whitespace-pre-line leading-relaxed">
                </div>

                <div id="ndm-email-note" class="text-xs font-semibold text-teal-700"></div>

                <div class="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                    <a id="ndm-appointments-link" href="account.html?tab=appointments"
                       class="hidden px-4 py-2 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 font-bold text-xs transition">
                        Xem lịch đã đặt
                    </a>
                    <button type="button" onclick="closeNotificationDetailModal()"
                            class="px-5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs transition">
                        Đóng lại
                    </button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
}

function openNotificationDetailModal(index) {
    const item = cachedUserNotifications[index];
    if (!item) return;

    const drop = document.getElementById("header-notif-dropdown");
    if (drop) drop.classList.add("hidden");

    ensureNotificationDetailModalDOM();

    const user = getCurrentUser();
    const isPromo = item.loai_thong_bao === "UuDai";
    const isInvoice = item.loai_thong_bao === "HoaDonThanhToan";

    const badgeEl = document.getElementById("ndm-type-badge");
    if (isPromo) {
        badgeEl.textContent = "Ưu đãi y tế";
        badgeEl.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-sky-100 text-sky-800";
    } else if (isInvoice) {
        badgeEl.textContent = "Hóa đơn thanh toán";
        badgeEl.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800";
    } else {
        badgeEl.textContent = "Nhắc lịch hẹn";
        badgeEl.className = "px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800";
    }

    document.getElementById("ndm-code").textContent = item.ma_thong_bao ? `#${item.ma_thong_bao}` : "";
    document.getElementById("ndm-title").textContent = item.tieu_de || "Thông báo từ Trung tâm Y tế";
    document.getElementById("ndm-time").textContent = item.ngay_tao
        ? `Thời gian: ${item.ngay_tao} (${formatRelativeNotificationTime(item.ngay_tao)})`
        : "";
    document.getElementById("ndm-content").textContent = item.noi_dung || "";
    document.getElementById("ndm-email-note").textContent = user && user.email
        ? `Đã đồng bộ gửi về Gmail: ${user.email}`
        : "Đã đồng bộ qua Gmail người dùng";

    const appLink = document.getElementById("ndm-appointments-link");
    if (appLink) {
        if (!isPromo && !isInvoice) appLink.classList.remove("hidden");
        else appLink.classList.add("hidden");
    }

    const modal = document.getElementById("user-notification-detail-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function closeNotificationDetailModal() {
    const modal = document.getElementById("user-notification-detail-modal");
    if (modal) {
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    }
}


// =========================================================================
// CHỨC NĂNG TRA CỨU HỒ SƠ BỆNH ÁN TÍCH HỢP NGAY TRONG index.html & index.js
// (Chuyển đổi giữa Trang chủ & Tra cứu ngay trên cùng 1 trang, giữ nguyên menu)
// =========================================================================
const RECORD_LOOKUP_API_URL = `${INDEX_API.BASE_API_URL}/lookup-medical-records`;
const LOOKUP_PAGE_SIZE = 10;

let currentHomeMainView = "home"; // "home" | "lookup"
let lastLookupRecords = [];
let lookupCurrentPage = 1;
let hasBoundHeaderViewLinks = false;

function injectHeaderRecordLookupButton() {
    const headerRoot = document.getElementById("app-header");
    if (!headerRoot) return;

    if (!document.getElementById("header-btn-lookup-records")) {
        const btn = document.createElement("button");
        btn.id = "header-btn-lookup-records";
        btn.type = "button";
        btn.onclick = () => switchHomeMainView("lookup", { updateUrl: true, autoLoadPatient: true });
        btn.className = "px-3 py-2 rounded-xl bg-sky-50 hover:bg-sky-600 text-sky-700 hover:text-white border border-sky-200 font-bold text-xs inline-flex items-center gap-1.5 whitespace-nowrap transition shrink-0";
        btn.title = "Tra cứu hồ sơ bệnh án theo mã, tên, CCCD/VNeID, BHYT, ngày khám & chuyên khoa";
        btn.innerHTML = `
            <span class="material-symbols-outlined text-base">clinical_notes</span>
            <span>Tra cứu bệnh án</span>
        `;

        const aiTrigger = Array.from(headerRoot.querySelectorAll("button, a")).find(el => {
            const oc = String(el.getAttribute("onclick") || "");
            const txt = String(el.textContent || "").toLowerCase();
            return oc.includes("toggleAiChatPopup") || txt.includes("khám ai");
        });

        if (aiTrigger && aiTrigger.parentElement) {
            aiTrigger.parentElement.insertBefore(btn, aiTrigger);
        } else {
            const guestZone = document.getElementById("header-guest-zone");
            if (guestZone && guestZone.parentElement) {
                guestZone.parentElement.insertBefore(btn, guestZone);
            } else {
                const navEl = headerRoot.querySelector("header nav");
                if (navEl) navEl.appendChild(btn);
            }
        }
    }

    // Khi đang ở view Tra cứu, bấm logo hoặc mục menu (#gioi-thieu, #dich-vu, #booking-box...) sẽ tự quay về Trang chủ và cuộn đúng vị trí
    if (!hasBoundHeaderViewLinks) {
        hasBoundHeaderViewLinks = true;
        headerRoot.addEventListener("click", (e) => {
            const anchor = e.target.closest("a");
            if (!anchor || currentHomeMainView !== "lookup") return;

            const href = String(anchor.getAttribute("href") || "");
            if (href.startsWith("#") && href.length > 1) {
                e.preventDefault();
                switchHomeMainView("home", { scrollTarget: href, updateUrl: true });
            } else if (href === "#" || href === "index.html" || href === "./index.html") {
                e.preventDefault();
                switchHomeMainView("home", { updateUrl: true });
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        });
    }
}

function updateHeaderLookupButtonStyle(isActive) {
    const btn = document.getElementById("header-btn-lookup-records");
    if (!btn) return;
    btn.className = isActive
        ? "px-3 py-2 rounded-xl bg-sky-600 text-white border border-sky-600 font-bold text-xs inline-flex items-center gap-1.5 whitespace-nowrap shadow-xs transition shrink-0"
        : "px-3 py-2 rounded-xl bg-sky-50 hover:bg-sky-600 text-sky-700 hover:text-white border border-sky-200 font-bold text-xs inline-flex items-center gap-1.5 whitespace-nowrap transition shrink-0";
}

function syncLookupDepartmentSelect() {
    const deptSelect = document.getElementById("tc-dept-filter");
    if (!deptSelect || !liveDbData.loaded) return;

    const currentVal = deptSelect.value || "ALL";
    deptSelect.innerHTML = `<option value="ALL">-- Tất cả chuyên khoa --</option>` +
        liveDbData.departments.map(d =>
            `<option value="${escapeSafeHtml(d.ma_khoa)}">${escapeSafeHtml(d.ten_khoa)}</option>`
        ).join("");

    if (currentVal !== "ALL" && liveDbData.departments.some(d => String(d.ma_khoa) === String(currentVal))) {
        deptSelect.value = currentVal;
    }
}

function switchHomeMainView(viewName, options = {}) {
    const homeView = document.getElementById("home-main-view");
    const lookupView = document.getElementById("record-lookup-view");
    if (!homeView || !lookupView) return;

    const target = viewName === "lookup" ? "lookup" : "home";
    currentHomeMainView = target;

    if (target === "lookup") {
        homeView.classList.add("hidden");
        lookupView.classList.remove("hidden");
        updateHeaderLookupButtonStyle(true);
        syncLookupDepartmentSelect();
        updateMyRecordsQuickButtonsVisibility(getCurrentUser());
        window.scrollTo({ top: 0, behavior: "smooth" });

        if (options.updateUrl) {
            const url = new URL(window.location.href);
            url.searchParams.set("view", "lookup");
            url.hash = "";
            window.history.pushState({ view: "lookup" }, "", url.toString());
        }

        if (options.autoLoadPatient) {
            const user = getCurrentUser();
            const kwVal = (document.getElementById("tc-keyword")?.value || "").trim();
            const deptVal = document.getElementById("tc-dept-filter")?.value || "ALL";
            const dateVal = document.getElementById("tc-date-filter")?.value || "";
            if (!kwVal && deptVal === "ALL" && !dateVal && user && (user.vai_tro === "BenhNhan" || user.ma_benh_nhan)) {
                loadMyOwnRecords();
            } else if (!kwVal && deptVal === "ALL" && !dateVal) {
                document.getElementById("tc-keyword")?.focus();
            }
        }
    } else {
        lookupView.classList.add("hidden");
        homeView.classList.remove("hidden");
        updateHeaderLookupButtonStyle(false);

        if (options.updateUrl) {
            const url = new URL(window.location.href);
            url.searchParams.delete("view");
            url.searchParams.delete("keyword");
            url.searchParams.delete("type");
            url.searchParams.delete("ma_khoa");
            url.searchParams.delete("ngay_kham");
            url.searchParams.delete("mine");
            url.hash = options.scrollTarget || "";
            window.history.pushState({ view: "home" }, "", url.pathname + (url.search || "") + (url.hash || ""));
        }

        if (options.scrollTarget) {
            setTimeout(() => {
                const targetEl = document.querySelector(options.scrollTarget);
                if (targetEl) {
                    targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
                }
            }, 50);
        } else {
            window.scrollTo({ top: 0, behavior: "smooth" });
        }
    }
}

function updateMyRecordsQuickButtonsVisibility(user) {
    const isPatient = Boolean(user && user.ma_nguoi_dung && (user.vai_tro === "BenhNhan" || user.ma_benh_nhan));
    ["btn-home-my-records-quick", "btn-page-my-records"].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (isPatient) {
            el.classList.remove("hidden");
            el.classList.add("inline-flex");
        } else {
            el.classList.add("hidden");
            el.classList.remove("inline-flex");
        }
    });
}

function handleQuickHomeRecordLookup(event) {
    if (event) event.preventDefault();
    const homeKeyword = (document.getElementById("home-lookup-keyword")?.value || "").trim();

    const tcKeyword = document.getElementById("tc-keyword");
    if (tcKeyword) tcKeyword.value = homeKeyword;

    switchHomeMainView("lookup", { updateUrl: true });
    if (homeKeyword.length >= 2) {
        runMedicalRecordSearch(null, true);
    }
}

function openMyMedicalRecordsQuick() {
    switchHomeMainView("lookup", { updateUrl: true });
    loadMyOwnRecords();
}

function openPublicRecordLookupModal() {
    switchHomeMainView("lookup", { updateUrl: true, autoLoadPatient: true });
}

function setLookupToday() {
    const dateEl = document.getElementById("tc-date-filter");
    if (dateEl) dateEl.value = getTodayDateStr();
    runMedicalRecordSearch(null, true);
}

function resetRecordLookupFilters() {
    const kwEl = document.getElementById("tc-keyword");
    const deptEl = document.getElementById("tc-dept-filter");
    const dateEl = document.getElementById("tc-date-filter");
    const sortEl = document.getElementById("tc-sort-order");

    if (kwEl) kwEl.value = "";
    if (deptEl) deptEl.value = "ALL";
    if (dateEl) dateEl.value = "";
    if (sortEl) sortEl.value = "DESC";

    lastLookupRecords = [];
    lookupCurrentPage = 1;

    document.getElementById("tc-result-toolbar")?.classList.add("hidden");
    const pager = document.getElementById("tc-pagination");
    if (pager) {
        pager.className = "hidden";
        pager.innerHTML = "";
    }

    const box = document.getElementById("tc-results-container");
    if (box) {
        box.innerHTML = `
            <div class="bg-white rounded-3xl p-10 text-center border border-dashed border-slate-300 space-y-2.5">
                <div class="w-14 h-14 rounded-2xl bg-sky-50 text-sky-600 flex items-center justify-center mx-auto">
                    <span class="material-symbols-outlined text-3xl">clinical_notes</span>
                </div>
                <h3 class="font-heading font-bold text-base text-slate-800">Đã xóa bộ lọc tra cứu</h3>
                <p class="text-xs sm:text-sm text-slate-500 max-w-xl mx-auto">
                    Hãy nhập Mã hồ sơ, Mã BN, Họ tên, CCCD/VNeID, Số thẻ BHYT hoặc chọn Chuyên khoa / Ngày khám rồi bấm <b>Tra cứu hồ sơ</b>.
                </p>
            </div>
        `;
    }
}

function loadMyOwnRecords() {
    const user = getCurrentUser();
    if (!user) return;

    const kwEl = document.getElementById("tc-keyword");
    const autoKey = user.vneid || user.ma_benh_nhan || user.so_the_bhyt || user.ho_ten || "";
    if (kwEl) kwEl.value = autoKey;

    runMedicalRecordSearch(null, true);
}

function onLookupFilterChanged() {
    const keyword = (document.getElementById("tc-keyword")?.value || "").trim();
    const maKhoa = document.getElementById("tc-dept-filter")?.value || "ALL";
    const ngayKham = document.getElementById("tc-date-filter")?.value || "";

    if (keyword.length >= 2 || maKhoa !== "ALL" || ngayKham !== "") {
        runMedicalRecordSearch(null, true);
    }
}

function formatQueueStatusBadge(st) {
    const map = {
        ChoSinhHieu:   ["Chờ đo sinh hiệu", "bg-amber-100 text-amber-800 border-amber-200"],
        ChoKhamBS:     ["Chờ bác sĩ khám", "bg-sky-100 text-sky-800 border-sky-200"],
        ChoThuTienCLS: ["Chờ thu phí CLS", "bg-orange-100 text-orange-800 border-orange-200"],
        ChoLamCLS:     ["Đang thực hiện CLS", "bg-indigo-100 text-indigo-800 border-indigo-200"],
        ChoBSDocCLS:   ["Chờ BS đọc KQ CLS", "bg-purple-100 text-purple-800 border-purple-200"],
        DaHoanTat:     ["Đã hoàn tất khám", "bg-emerald-100 text-emerald-800 border-emerald-200"]
    };
    const [label, cls] = map[st] || [st || "Đang xử lý", "bg-slate-100 text-slate-700 border-slate-200"];
    return `<span class="px-2.5 py-0.5 rounded-full text-[10.5px] font-bold border whitespace-nowrap ${cls}">${escapeSafeHtml(label)}</span>`;
}

async function runMedicalRecordSearch(event = null, resetPage = true) {
    if (event) event.preventDefault();
    if (resetPage) lookupCurrentPage = 1;

    const keyword = (document.getElementById("tc-keyword")?.value || "").trim();
    const maKhoa = document.getElementById("tc-dept-filter")?.value || "ALL";
    const ngayKham = document.getElementById("tc-date-filter")?.value || "";
    const sortOrder = document.getElementById("tc-sort-order")?.value || "DESC";

    const resultsBox = document.getElementById("tc-results-container");
    const toolbar = document.getElementById("tc-result-toolbar");
    const btn = document.getElementById("btn-tc-search");

    if (keyword !== "" && keyword.length < 2) {
        if (toolbar) toolbar.classList.add("hidden");
        resultsBox.innerHTML = `
            <div class="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl p-6 text-center text-xs sm:text-sm font-bold">
                Từ khóa tìm kiếm cần ít nhất 2 ký tự (Mã HS, Mã BN, Họ tên, CCCD/VNeID hoặc Số thẻ BHYT)!
            </div>
        `;
        return;
    }

    if (keyword === "" && maKhoa === "ALL" && ngayKham === "") {
        if (toolbar) toolbar.classList.add("hidden");
        resultsBox.innerHTML = `
            <div class="bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl p-6 text-center text-xs sm:text-sm font-bold">
                Vui lòng nhập từ khóa (Mã HS, Mã BN, Họ tên, CCCD/VNeID, BHYT) hoặc chọn <b>Chuyên khoa</b> / <b>Ngày khám</b> để tra cứu!
            </div>
        `;
        return;
    }

    const user = getCurrentUser();
    const isAuth = Boolean(user && user.ma_nguoi_dung);

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="material-symbols-outlined animate-spin text-base">progress_activity</span><span>Đang tra cứu...</span>`;
    }
    if (resultsBox) {
        resultsBox.innerHTML = `
            <div class="bg-white rounded-3xl p-10 text-center border border-slate-200 text-slate-500 text-sm font-semibold flex items-center justify-center gap-2.5">
                <span class="w-2.5 h-2.5 rounded-full bg-teal-600 animate-ping"></span>
                <span>Đang tra cứu hồ sơ bệnh án từ hệ thống MySQL...</span>
            </div>
        `;
    }

    try {
        const res = await fetch(RECORD_LOOKUP_API_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                keyword: keyword,
                filter_type: "ALL",
                ma_khoa: maKhoa === "ALL" ? "" : maKhoa,
                ngay_kham: ngayKham,
                sort_order: sortOrder,
                is_authenticated: isAuth
            })
        });
        const data = await res.json();

        if (!res.ok || data.status !== "success") {
            if (toolbar) toolbar.classList.add("hidden");
            resultsBox.innerHTML = `
                <div class="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-6 text-center text-xs sm:text-sm font-bold">
                    ${escapeSafeHtml(data.message || "Không thể tra cứu hồ sơ bệnh án!")}
                </div>
            `;
            return;
        }

        lastLookupRecords = Array.isArray(data.records) ? data.records : [];
        renderLookupResultsPage();
    } catch (e) {
        if (toolbar) toolbar.classList.add("hidden");
        resultsBox.innerHTML = `
            <div class="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-6 text-center text-xs sm:text-sm font-bold">
                Không kết nối được tới Server Laravel (Cổng 8000)! Vui lòng kiểm tra cửa sổ chạy php artisan serve.
            </div>
        `;
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<span class="material-symbols-outlined text-base">search</span><span>Tra cứu hồ sơ</span>`;
        }
    }
}

function goToLookupResultsPage(page) {
    lookupCurrentPage = Math.max(1, page);
    renderLookupResultsPage();
    document.getElementById("tc-result-toolbar")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function toggleAllRecordCards(openState) {
    document.querySelectorAll("#tc-results-container details").forEach(el => {
        el.open = Boolean(openState);
    });
}

function renderLookupResultsPage() {
    const resultsBox = document.getElementById("tc-results-container");
    const toolbar = document.getElementById("tc-result-toolbar");
    const summaryEl = document.getElementById("tc-result-summary");
    const pagerEl = document.getElementById("tc-pagination");
    if (!resultsBox) return;

    const total = lastLookupRecords.length;
    if (total === 0) {
        if (toolbar) toolbar.classList.add("hidden");
        if (pagerEl) {
            pagerEl.className = "hidden";
            pagerEl.innerHTML = "";
        }
        resultsBox.innerHTML = `
            <div class="bg-white rounded-3xl p-10 text-center border border-slate-200 space-y-2">
                <span class="material-symbols-outlined text-4xl text-slate-400">search_off</span>
                <div class="font-bold text-slate-800 text-sm">Không tìm thấy hồ sơ bệnh án nào khớp với bộ lọc hiện tại.</div>
                <div class="text-xs text-slate-500">Bạn hãy thử đổi lại ngày khám, chọn "-- Tất cả chuyên khoa --" hoặc kiểm tra lại từ khóa tìm kiếm.</div>
            </div>
        `;
        return;
    }

    const totalPages = Math.max(1, Math.ceil(total / LOOKUP_PAGE_SIZE));
    if (lookupCurrentPage > totalPages) lookupCurrentPage = totalPages;
    const startIdx = (lookupCurrentPage - 1) * LOOKUP_PAGE_SIZE;
    const pageRows = lastLookupRecords.slice(startIdx, startIdx + LOOKUP_PAGE_SIZE);

    const deptEl = document.getElementById("tc-dept-filter");
    const deptLabel = deptEl && deptEl.value !== "ALL" && deptEl.selectedIndex >= 0
        ? deptEl.options[deptEl.selectedIndex].text
        : "";
    const dateVal = document.getElementById("tc-date-filter")?.value || "";
    const kwVal = (document.getElementById("tc-keyword")?.value || "").trim();

    const activeFilters = [];
    if (kwVal) activeFilters.push(`Từ khóa: "${kwVal}"`);
    if (deptLabel) activeFilters.push(`Khoa: ${deptLabel}`);
    if (dateVal) activeFilters.push(`Ngày khám: ${dateVal}`);

    if (toolbar && summaryEl) {
        toolbar.classList.remove("hidden");
        summaryEl.innerHTML = `Tìm thấy <span class="text-teal-700">${total}</span> hồ sơ bệnh án phù hợp` +
            (activeFilters.length > 0 ? ` <span class="text-slate-500 font-semibold">(${escapeSafeHtml(activeFilters.join(" • "))})</span>` : "");
    }

    resultsBox.innerHTML = pageRows.map((r, idx) => {
        const vitalsHtml = r.mach
            ? `
                <div class="space-y-1.5">
                    <div class="font-bold text-slate-700">Chỉ số sinh hiệu đã đo:</div>
                    <div class="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
                        <div><span class="text-slate-400 block text-[10px]">Mạch</span><b class="text-teal-700">${escapeSafeHtml(r.mach)} l/p</b></div>
                        <div><span class="text-slate-400 block text-[10px]">Nhiệt độ</span><b class="text-rose-600">${escapeSafeHtml(r.nhiet_do)}°C</b></div>
                        <div><span class="text-slate-400 block text-[10px]">Huyết áp</span><b class="text-sky-700">${escapeSafeHtml(r.huyet_ap || "-")}</b></div>
                        <div><span class="text-slate-400 block text-[10px]">Nhịp thở</span><b>${escapeSafeHtml(r.nhip_tho || "-")} l/p</b></div>
                        <div><span class="text-slate-400 block text-[10px]">Cân nặng</span><b>${escapeSafeHtml(r.can_nang || "-")} kg</b></div>
                        <div><span class="text-slate-400 block text-[10px]">Chiều cao</span><b>${escapeSafeHtml(r.chieu_cao || "-")} cm</b></div>
                    </div>
                </div>
            `
            : "";

        const clsHtml = (Array.isArray(r.cls_results) && r.cls_results.length > 0)
            ? `
                <div class="space-y-1.5">
                    <div class="font-bold text-sky-800">Kết quả Cận lâm sàng (${r.cls_results.length} dịch vụ):</div>
                    <div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                        ${r.cls_results.map(c => {
                            const imgs = Array.isArray(c.danh_sach_anh) ? c.danh_sach_anh : [];
                            return `
                                <div class="p-3 rounded-xl bg-sky-50/70 border border-sky-200 space-y-1.5">
                                    <div class="flex flex-wrap items-center justify-between gap-2">
                                        <span class="font-bold text-sky-950">${escapeSafeHtml(c.ten_dich_vu_cls || "Dịch vụ CLS")}</span>
                                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-full ${c.trang_thai_thuc_hien === "DaCoKetQua" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
                                            ${c.trang_thai_thuc_hien === "DaCoKetQua" ? "Đã có kết quả" : "Đang thực hiện"}
                                        </span>
                                    </div>
                                    <div class="text-slate-700">${escapeSafeHtml(c.ket_qua_cls || "Đang chờ cập nhật kết quả...")}</div>
                                    ${imgs.length > 0 ? `
                                        <div class="flex flex-wrap gap-2 pt-1">
                                            ${imgs.map((a, imgIdx) => {
                                                const safeNote = escapeSafeHtml(a.ghi_chu_anh || `Ảnh kết quả #${imgIdx + 1}`);
                                                return `
                                                    <button type="button"
                                                            onclick="openPubClsImageLightbox('${String(a.duong_dan_anh_cls).replace(/'/g, "\'")}', '${safeNote.replace(/'/g, "\'")}')"
                                                            class="rounded-lg overflow-hidden border border-sky-300 bg-white hover:ring-2 hover:ring-sky-500 transition"
                                                            title="Bấm để phóng to ảnh">
                                                        <img src="${a.duong_dan_anh_cls}" alt="${safeNote}" class="w-16 h-16 object-cover"/>
                                                    </button>
                                                `;
                                            }).join("")}
                                        </div>
                                    ` : ""}
                                </div>
                            `;
                        }).join("")}
                    </div>
                </div>
            `
            : "";

        const medsHtml = (Array.isArray(r.medicines) && r.medicines.length > 0)
            ? `
                <div class="space-y-1.5">
                    <div class="font-bold text-emerald-800">Đơn thuốc ngoại trú (${r.medicines.length} loại):</div>
                    <div class="overflow-x-auto rounded-xl border border-emerald-200">
                        <table class="w-full text-left border-collapse text-xs">
                            <thead>
                                <tr class="bg-emerald-50 text-emerald-900 font-bold border-b border-emerald-200">
                                    <th class="py-2 px-3">Tên thuốc</th>
                                    <th class="py-2 px-3 text-center w-24">Số lượng</th>
                                    <th class="py-2 px-3">Liều dùng / Hướng dẫn</th>
                                </tr>
                            </thead>
                            <tbody class="divide-y divide-emerald-100 bg-white">
                                ${r.medicines.map(m => `
                                    <tr>
                                        <td class="py-2 px-3 font-bold text-slate-800">${escapeSafeHtml(m.ten_thuoc || "Thuốc")}</td>
                                        <td class="py-2 px-3 text-center font-semibold text-teal-700">${escapeSafeHtml(m.so_luong)} ${escapeSafeHtml(m.don_vi_tinh || "")}</td>
                                        <td class="py-2 px-3 text-slate-600">${escapeSafeHtml(m.lieu_dung_huong_dan || "-")}</td>
                                    </tr>
                                `).join("")}
                            </tbody>
                        </table>
                    </div>
                </div>
            `
            : "";

        const feeHtml = (Array.isArray(r.invoices) && r.invoices.length > 0)
            ? `
                <div class="p-3.5 rounded-xl bg-teal-50/75 border border-teal-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>Tổng chi phí gốc: <b class="text-slate-900">${formatVnd(r.tong_tien_goc)}</b></span>
                    <span>Quỹ BHYT chi trả: <b class="text-teal-700">${formatVnd(r.tong_bhyt_chi_tra)}</b></span>
                    <span>Bệnh nhân thanh toán: <b class="text-rose-600 text-sm">${formatVnd(r.tong_benh_nhan_tra)}</b></span>
                </div>
            `
            : "";

        return `
            <details ${idx === 0 ? "open" : ""} class="rounded-2xl border border-teal-200/90 bg-white overflow-hidden shadow-xs">
                <summary class="p-4 bg-teal-50/50 hover:bg-teal-50 cursor-pointer flex flex-wrap items-center justify-between gap-3">
                    <div class="space-y-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <span class="px-2.5 py-0.5 rounded-lg bg-teal-600 text-white font-extrabold text-xs">Hồ sơ #${escapeSafeHtml(r.ma_ho_so_kham)}</span>
                            <span class="font-heading font-extrabold text-sm sm:text-base text-slate-900 uppercase">${escapeSafeHtml(r.ho_ten || "-")}</span>
                            <span class="text-xs text-teal-700 font-bold">(Mã BN: #${escapeSafeHtml(r.ma_benh_nhan)})</span>
                        </div>
                        <div class="text-xs text-slate-600 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>CCCD/VNeID: <b class="font-mono text-indigo-700">${escapeSafeHtml(r.vneid || "-")}</b></span>
                            <span>Thẻ BHYT: <b class="text-emerald-700">${escapeSafeHtml(r.so_the_bhyt || "Không có")}</b></span>
                            <span>SĐT: <b>${escapeSafeHtml(r.so_dien_thoai || "-")}</b></span>
                        </div>
                        <div class="text-xs text-slate-700 flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>Chuyên khoa: <b class="text-teal-900">${escapeSafeHtml(r.ten_khoa || "Khoa Khám Bệnh")}</b>${r.so_phong ? ` (Phòng ${escapeSafeHtml(r.so_phong)})` : ""}</span>
                            <span>Bác sĩ: <b class="text-sky-800">${escapeSafeHtml(r.ten_bac_si || "-")}</b></span>
                            <span>Ngày khám: <b>${escapeSafeHtml(String(r.thoi_gian_tiep_nhan || "").substring(0, 16))}</b></span>
                        </div>
                    </div>
                    ${formatQueueStatusBadge(r.trang_thai_hang_doi)}
                </summary>

                <div class="p-5 border-t border-teal-100 space-y-4 text-xs bg-white">
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700">
                        <div>Triệu chứng lâm sàng: <b class="text-slate-900">${escapeSafeHtml(r.trieu_chung_lam_sang || "-")}</b></div>
                        <div>Kết luận chẩn đoán: <b class="text-teal-900">${escapeSafeHtml(r.ket_luan_chan_doan || "Đang chờ bác sĩ kết luận")}</b></div>
                        <div>Lời dặn Bác sĩ: <b>${escapeSafeHtml(r.loi_dan_bac_si || "-")}</b></div>
                        <div>Ngày hẹn tái khám: <b class="text-indigo-700">${escapeSafeHtml(r.ngay_hen_tai_kham || "Không có")}</b></div>
                    </div>
                    ${vitalsHtml}
                    ${clsHtml}
                    ${medsHtml}
                    ${feeHtml}
                </div>
            </details>
        `;
    }).join("");

    if (pagerEl) {
        const startItem = startIdx + 1;
        const endItem = Math.min(startIdx + LOOKUP_PAGE_SIZE, total);
        const pages = [];
        for (let p = 1; p <= totalPages; p++) {
            if (p === 1 || p === totalPages || (p >= lookupCurrentPage - 1 && p <= lookupCurrentPage + 1)) {
                pages.push(p);
            } else if (pages[pages.length - 1] !== "...") {
                pages.push("...");
            }
        }
        const pageBtns = pages.map(p => {
            if (p === "...") return `<span class="px-2 py-1 text-slate-400 font-bold">...</span>`;
            const active = p === lookupCurrentPage;
            return `
                <button type="button" onclick="goToLookupResultsPage(${p})"
                        class="min-w-[34px] h-8 px-2.5 rounded-lg text-xs font-bold transition ${
                            active
                                ? "bg-teal-600 text-white shadow-xs"
                                : "bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 border border-slate-200"
                        }">
                    ${p}
                </button>
            `;
        }).join("");

        pagerEl.className = "bg-white rounded-2xl px-5 py-3.5 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs";
        pagerEl.innerHTML = `
            <div class="text-slate-500 font-semibold">
                Hiển thị <b class="text-slate-800">${startItem}–${endItem}</b> / <b class="text-slate-800">${total}</b> hồ sơ (Trang ${lookupCurrentPage}/${totalPages})
            </div>
            ${totalPages > 1 ? `
                <div class="flex items-center gap-1.5">
                    <button type="button" onclick="goToLookupResultsPage(${lookupCurrentPage - 1})" ${lookupCurrentPage <= 1 ? "disabled" : ""}
                            class="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-teal-50 text-slate-700 font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition">
                        Trang trước
                    </button>
                    ${pageBtns}
                    <button type="button" onclick="goToLookupResultsPage(${lookupCurrentPage + 1})" ${lookupCurrentPage >= totalPages ? "disabled" : ""}
                            class="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-teal-50 text-slate-700 font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition">
                        Trang sau
                    </button>
                </div>
            ` : ""}
        `;
    }
}

function openPubClsImageLightbox(imgSrc, caption = "") {
    const box = document.getElementById("pub-cls-image-lightbox");
    const imgEl = document.getElementById("pub-cls-lightbox-img");
    const capEl = document.getElementById("pub-cls-lightbox-caption");
    if (!box || !imgEl) return;

    imgEl.src = imgSrc;
    if (capEl) capEl.textContent = caption || "Ảnh kết quả Cận lâm sàng";
    box.classList.remove("hidden");
    box.classList.add("flex");
}

function closePubClsImageLightbox() {
    const box = document.getElementById("pub-cls-image-lightbox");
    if (!box) return;
    box.classList.add("hidden");
    box.classList.remove("flex");
}

document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePubClsImageLightbox();
});

// Hỗ trợ nút Back/Forward của trình duyệt & mở thẳng view=lookup từ URL
window.addEventListener("popstate", () => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get("view") === "lookup" ? "lookup" : "home";
    switchHomeMainView(view, { updateUrl: false });
});

window.addEventListener("load", () => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") === "lookup") {
        const qKeyword = (params.get("keyword") || "").trim();
        const qDept = (params.get("ma_khoa") || "ALL").trim();
        const qDate = (params.get("ngay_kham") || "").trim();

        if (qKeyword) {
            const kwEl = document.getElementById("tc-keyword");
            if (kwEl) kwEl.value = qKeyword;
        }
        if (qDept && qDept !== "ALL") {
            const deptEl = document.getElementById("tc-dept-filter");
            if (deptEl) deptEl.value = qDept;
        }
        if (qDate) {
            const dateEl = document.getElementById("tc-date-filter");
            if (dateEl) dateEl.value = qDate;
        }

        switchHomeMainView("lookup", { updateUrl: false, autoLoadPatient: true });
        if (qKeyword.length >= 2 || (qDept && qDept !== "ALL") || qDate) {
            runMedicalRecordSearch(null, true);
        }
    }
});
