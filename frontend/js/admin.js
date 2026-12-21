const ADMIN_API_BASE = "http://127.0.0.1:8000/api/admin";

const ADMIN_RECORDS_PAGE_SIZE = 10;

let cachedAdminData = null;

// Biến điều khiển Bảng Ma Trận Phân Ca 50+ Nhân sự
let adminWeekOffset = 0;
let adminRoleFilter = "ALL";
let selectedStaffSet = new Set();
let staffDefaultRoomMap = {};

// Biến điều khiển Phân quyền Khoa - CLS & Thuốc (KHOA_DICH_VU_CLS, KHOA_THUOC)
let activeMappingMaKhoa = null;
let activeMappingSubTab = "CLS"; // 'CLS' | 'MED'
let mappingSelectedClsSet = new Set();
let mappingSelectedMedSet = new Set();
let mappingDirtyCls = false;
let mappingDirtyMed = false;

// Biến điều khiển Giám sát Hồ sơ Bệnh án (Phân trang & Xem chi tiết)
let adminRecordsCurrentPage = 1;
let currentAdminViewedRecord = null;

// Biến điều khiển Thống kê theo Tuần / Tháng / Năm / Toàn bộ & Biểu đồ Chart.js
let adminStatsMode = "month"; // 'week' | 'month' | 'year' | 'all'
let adminStatsRefDate = "";
let cachedAdminStats = null;
let adminCharts = {
    revenueTimeline: null,
    revenueBreakdown: null,
    deptRanking: null,
    topMedicines: null
};

function getCurrentUser() {
    try {
        const raw = localStorage.getItem("current_user");
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function normalizeAdminSearchText(str) {
    return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .toLowerCase()
        .trim();
}

function escapeAdminHtml(str) {
    const div = document.createElement("div");
    div.textContent = String(str ?? "");
    return div.innerHTML;
}

function formatDmyFromYmdAdmin(ymd) {
    if (!ymd || ymd.length < 10) return ymd || "-";
    const [y, m, d] = ymd.substring(0, 10).split("-");
    return `${d}/${m}/${y}`;
}

function getWeekRangeFromYmdAdmin(ymdStr) {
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
        start: formatYmdDate(monday),
        end: formatYmdDate(sunday)
    };
}

function extractAdminRecordDateYmd(rec) {
    const raw = rec?.thoi_gian_tiep_nhan || rec?.thoi_gian_hoan_tat || "";
    return String(raw).substring(0, 10);
}

function isAdminMedItemBuyOutside(item) {
    if (!item) return false;
    const zeroPrice = item.don_gia_luc_ke !== undefined && item.don_gia_luc_ke !== null && Number(item.don_gia_luc_ke) <= 0;
    const hasTag = String(item.lieu_dung_huong_dan || "").toLowerCase().includes("mua ngoài");
    return zeroPrice || hasTag;
}

function formatAdminPaymentMethod(code) {
    const map = {
        ChuyenKhoan_VietQR: "Chuyển khoản VietQR",
        TienMat: "Tiền mặt (Quầy P104)",
        ViDienTu_VNeID: "Ví điện tử VNeID",
        Khac: "Phương thức khác"
    };
    return map[code] || code || "Chuyển khoản VietQR";
}

function readVietnameseMoneyWords(amount) {
    const n = Math.round(Math.abs(Number(amount || 0)));
    if (n === 0) return "Không đồng";

    const digits = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
    const units = ["", "nghìn", "triệu", "tỷ", "nghìn tỷ", "triệu tỷ"];

    const readTriple = (num, showZeroHundred) => {
        const hundred = Math.floor(num / 100);
        const ten = Math.floor((num % 100) / 10);
        const one = num % 10;
        let out = "";

        if (hundred > 0 || showZeroHundred) {
            out += digits[hundred] + " trăm";
            if (ten === 0 && one > 0) out += " linh";
        }
        if (ten > 1) {
            out += (out ? " " : "") + digits[ten] + " mươi";
            if (one === 1) out += " mốt";
            else if (one === 5) out += " lăm";
            else if (one > 0) out += " " + digits[one];
        } else if (ten === 1) {
            out += (out ? " " : "") + "mười";
            if (one === 5) out += " lăm";
            else if (one > 0) out += " " + digits[one];
        } else if (one > 0) {
            out += (out ? " " : "") + digits[one];
        }
        return out.trim();
    };

    const groups = [];
    let temp = n;
    while (temp > 0) {
        groups.push(temp % 1000);
        temp = Math.floor(temp / 1000);
    }

    const parts = [];
    for (let i = groups.length - 1; i >= 0; i--) {
        if (groups[i] === 0) continue;
        const showZeroHundred = i < groups.length - 1;
        const text = readTriple(groups[i], showZeroHundred);
        if (text) {
            parts.push(text + (units[i] ? " " + units[i] : ""));
        }
    }

    const sentence = parts.join(" ").replace(/\s+/g, " ").trim();
    if (!sentence) return "Không đồng";
    return sentence.charAt(0).toUpperCase() + sentence.slice(1) + " đồng";
}

function calcPctLabel(part, total) {
    const t = Number(total || 0);
    if (t <= 0) return "0%";
    return ((Number(part || 0) / t) * 100).toFixed(1) + "%";
}

document.addEventListener("DOMContentLoaded", () => {
    const user = getCurrentUser();

    if (!user || user.vai_tro !== "QuanTri") {
        window.location.replace("login.html");
        return;
    }

    document.getElementById("admin-sidebar-name").textContent = user.ho_ten || "Quản trị viên Hệ thống";
    document.getElementById("admin-sidebar-email").textContent = user.email || "admin@ttythaichau.vn";

    const todayYmd = formatYmdDate(new Date());
    adminStatsRefDate = todayYmd;

    const recDayEl = document.getElementById("admin-rec-day-val");
    const recWeekEl = document.getElementById("admin-rec-week-date");
    const recMonthEl = document.getElementById("admin-rec-month-val");
    if (recDayEl && !recDayEl.value) recDayEl.value = todayYmd;
    if (recWeekEl && !recWeekEl.value) recWeekEl.value = todayYmd;
    if (recMonthEl && !recMonthEl.value) recMonthEl.value = todayYmd.substring(0, 7);

    initSmartScheduleMatrixUI();
    loadAdminOverviewData();
});

function logoutAdmin() {
    localStorage.removeItem("current_user");
    localStorage.removeItem("demo_role");
    window.location.href = "login.html";
}

function switchAdminSection(sectionName) {
    const sections = ["overview", "users", "departments", "schedules", "catalogs", "dept-mapping", "records"];
    sections.forEach(sec => {
        const panel = document.getElementById(`admin-sec-${sec}`);
        const btn = document.getElementById(`side-btn-${sec}`);
        if (!panel || !btn) return;
        if (sec === sectionName) {
            panel.classList.remove("hidden");
            btn.className = "w-full px-3.5 py-3 rounded-xl bg-primary text-white flex items-center justify-between transition shadow-sm";
        } else {
            panel.classList.add("hidden");
            btn.className = "w-full px-3.5 py-3 rounded-xl text-slate-300 hover:bg-slate-800 hover:text-white flex items-center justify-between transition";
        }
    });

    if (sectionName === "dept-mapping") {
        renderDeptMappingSection();
    } else if (sectionName === "records" && cachedAdminData) {
        renderAllRecordsTable(false);
    } else if (sectionName === "overview" && cachedAdminStats) {
        renderAdminStatisticsDashboard(cachedAdminStats);
    }
}

// =========================================================================
// 1. TẢI DỮ LIỆU TỔNG HỢP TỪ MYSQL
// =========================================================================
async function loadAdminOverviewData() {
    try {
        const res = await fetch(`${ADMIN_API_BASE}/overview-data`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success") return;

        cachedAdminData = data;

        const totalPatientsEl = document.getElementById("stat-total-patients");
        if (totalPatientsEl) totalPatientsEl.textContent = data.stats.tong_benh_nhan;

        const totalStaffEl = document.getElementById("stat-total-staff");
        if (totalStaffEl) totalStaffEl.textContent = data.stats.tong_nhan_su;

        const usersBadge = document.getElementById("side-badge-users");
        if (usersBadge) usersBadge.textContent = (data.users || []).length;

        const roomsBadge = document.getElementById("side-badge-rooms");
        if (roomsBadge) roomsBadge.textContent = (data.rooms || []).length;

        const schedulesBadge = document.getElementById("side-badge-schedules");
        if (schedulesBadge) schedulesBadge.textContent = (data.schedules || []).length;

        const medsBadge = document.getElementById("side-badge-meds");
        if (medsBadge) medsBadge.textContent = (data.medicines || []).length;

        const deptMappingBadge = document.getElementById("side-badge-dept-mapping");
        if (deptMappingBadge) {
            deptMappingBadge.textContent = (data.khoa_cls_mappings || []).length + (data.khoa_thuoc_mappings || []).length;
        }

        const recordsBadge = document.getElementById("side-badge-records");
        if (recordsBadge) recordsBadge.textContent = (data.records || []).length;

        const depts = data.departments || [];
        if ((!activeMappingMaKhoa || !depts.some(d => String(d.ma_khoa) === String(activeMappingMaKhoa))) && depts.length > 0) {
            activeMappingMaKhoa = depts[0].ma_khoa;
        }
        syncDeptMappingSelectionFromCache();

        populateAdminRecordsFilterOptions();
        renderOverviewRecentRecords((data.records || []).slice(0, 8));
        renderUsersTable();
        renderDepartmentsAndRooms();
        renderAdminScheduleMatrix();
        renderCatalogsSection();
        renderDeptMappingSection();
        renderAllRecordsTable(false);

        await loadAdminStatistics();
    } catch (error) {
        console.error("Lỗi kết nối Admin API:", error);
    }
}

function renderOverviewRecentRecords(records) {
    const tbody = document.getElementById("overview-recent-records-tbody");
    if (!tbody) return;
    if (!records || records.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-5 text-center text-slate-400">Chưa có hồ sơ khám bệnh nào trong MySQL.</td></tr>`;
        return;
    }

    tbody.innerHTML = records.map(r => `
        <tr onclick="openAdminRecordDetailModal('${escapeAdminHtml(r.ma_ho_so_kham)}')"
            class="hover:bg-teal-50/50 cursor-pointer transition" title="Bấm để xem chi tiết hồ sơ #${escapeAdminHtml(r.ma_ho_so_kham)}">
            <td class="p-3 font-bold text-primary">Hồ sơ #${escapeAdminHtml(r.ma_ho_so_kham)} (STT #${r.so_thu_tu_kham})</td>
            <td class="p-3 font-bold text-slate-900">
                ${escapeAdminHtml(r.ten_benh_nhan || "-")}
                <span class="text-slate-400 font-normal">(Mã BN: #${escapeAdminHtml(r.ma_benh_nhan)}${r.vneid ? " • VNeID: " + escapeAdminHtml(r.vneid) : ""})</span>
            </td>
            <td class="p-3">Phòng ${escapeAdminHtml(r.so_phong || "-")} • ${escapeAdminHtml(r.ten_khoa || "-")}</td>
            <td class="p-3 max-w-xs truncate">${escapeAdminHtml(r.ket_luan_chan_doan || r.trieu_chung_lam_sang || "-")}</td>
            <td class="p-3"><span class="px-2.5 py-0.5 rounded-full bg-teal-50 text-teal-800 font-bold text-[11px]">${escapeAdminHtml(r.trang_thai_hang_doi)}</span></td>
            <td class="p-3 text-slate-500">${escapeAdminHtml(r.thoi_gian_tiep_nhan || "-")}</td>
        </tr>
    `).join("");
}

// =========================================================================
// 2. QUẢN LÝ NHÂN SỰ & TÀI KHOẢN (NGUOI_DUNG, NHAN_VIEN, BENH_NHAN)
// =========================================================================
function renderUsersTable() {
    if (!cachedAdminData) return;
    const tbody = document.getElementById("admin-users-tbody");
    const keyword = (document.getElementById("admin-user-search")?.value || "").toLowerCase().trim();
    const roleFilter = document.getElementById("admin-user-role-filter")?.value || "ALL";

    const roleBadges = {
        QuanTri: { text: "Quản trị viên", cls: "bg-purple-100 text-purple-800" },
        BacSi: { text: "Bác sĩ", cls: "bg-emerald-100 text-emerald-800" },
        NVYT: { text: "Nhân viên y tế", cls: "bg-sky-100 text-sky-800" },
        KeToan: { text: "Kế toán", cls: "bg-amber-100 text-amber-800" },
        DuocSi: { text: "Dược sĩ", cls: "bg-indigo-100 text-indigo-800" },
        BenhNhan: { text: "Bệnh nhân", cls: "bg-slate-100 text-slate-700" }
    };

    const filtered = (cachedAdminData.users || []).filter(u => {
        const matchRole = roleFilter === "ALL" || u.vai_tro === roleFilter;
        const matchKw = !keyword ||
            (u.ma_nguoi_dung && String(u.ma_nguoi_dung).toLowerCase().includes(keyword)) ||
            (u.ma_nhan_vien && String(u.ma_nhan_vien).toLowerCase().includes(keyword)) ||
            (u.ma_benh_nhan && String(u.ma_benh_nhan).toLowerCase().includes(keyword)) ||
            (u.ho_ten && u.ho_ten.toLowerCase().includes(keyword)) ||
            (u.email && u.email.toLowerCase().includes(keyword)) ||
            (u.so_dien_thoai && u.so_dien_thoai.toLowerCase().includes(keyword)) ||
            (u.vneid && u.vneid.toLowerCase().includes(keyword));
        return matchRole && matchKw;
    });

    tbody.innerHTML = filtered.map(u => {
        const rb = roleBadges[u.vai_tro] || { text: u.vai_tro, cls: "bg-slate-100 text-slate-700" };
        const isActive = (u.trang_thai === "HoatDong" || Number(u.trang_thai) === 1);
        return `
            <tr class="hover:bg-slate-50">
                <td class="p-3.5 font-bold text-slate-500">
                    #${u.ma_nguoi_dung}
                    ${u.ma_nhan_vien ? `<br/><span class="text-[10px] text-primary">Mã NV: #${u.ma_nhan_vien}</span>` : ""}
                    ${u.ma_benh_nhan ? `<br/><span class="text-[10px] text-emerald-700">Mã BN: #${u.ma_benh_nhan}</span>` : ""}
                </td>
                <td class="p-3.5 font-bold text-slate-900">
                    ${u.ho_ten}
                    ${u.vneid ? `<br/><span class="text-[10px] font-mono text-indigo-700">VNeID: ${u.vneid}</span>` : ""}
                </td>
                <td class="p-3.5 text-slate-600">${u.email}</td>
                <td class="p-3.5 font-semibold">${u.so_dien_thoai || "-"}</td>
                <td class="p-3.5"><span class="px-2.5 py-1 rounded-full text-[11px] font-bold ${rb.cls}">${rb.text}</span></td>
                <td class="p-3.5 text-slate-600">${u.ten_khoa || (u.stk_ngan_hang ? `STK: ${u.stk_ngan_hang}` : "-")}</td>
                <td class="p-3.5">
                    <span class="px-2 py-0.5 rounded text-[11px] font-bold ${isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-red-100 text-red-700'}">
                        ${isActive ? 'HoatDong' : 'DaKhoa'}
                    </span>
                </td>
                <td class="p-3.5 text-right whitespace-nowrap space-x-1">
                    <button type="button" onclick="editUser('${u.ma_nguoi_dung}')" class="px-2.5 py-1 rounded bg-sky-50 hover:bg-sky-600 text-sky-700 hover:text-white font-bold transition">Sửa</button>
                    <button type="button" onclick="toggleUserActive('${u.ma_nguoi_dung}')" class="px-2.5 py-1 rounded ${isActive ? 'bg-amber-50 text-amber-700 hover:bg-amber-600' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-600'} hover:text-white font-bold transition">
                        ${isActive ? 'Khóa' : 'Mở'}
                    </button>
                    <button type="button" onclick="deleteUser('${u.ma_nguoi_dung}')" class="px-2.5 py-1 rounded bg-red-50 hover:bg-red-600 text-red-600 hover:text-white font-bold transition">Xóa</button>
                </td>
            </tr>
        `;
    }).join("");
}

function openUserModal(userObj = null) {
    if (!cachedAdminData) return;
    const deptSelect = document.getElementById("usr-dept");
    deptSelect.innerHTML = `<option value="">-- Không thuộc khoa cố định --</option>` +
        cachedAdminData.departments.map(d => `<option value="${d.ma_khoa}">${d.ten_khoa}</option>`).join("");

    document.getElementById("admin-user-form").reset();
    const vneidInput = document.getElementById("usr-vneid");
    const staffIdInput = document.getElementById("usr-staff-id");

    if (userObj) {
        document.getElementById("user-modal-title").textContent = `Cập Nhật Tài Khoản #${userObj.ma_nguoi_dung}`;
        document.getElementById("usr-id").value = userObj.ma_nguoi_dung || "";
        if (staffIdInput) staffIdInput.value = userObj.ma_nhan_vien || userObj.ma_benh_nhan || "";
        if (vneidInput) vneidInput.value = userObj.vneid || "";
        document.getElementById("usr-name").value = userObj.ho_ten || "";
        document.getElementById("usr-email").value = userObj.email || "";
        document.getElementById("usr-phone").value = userObj.so_dien_thoai || "";
        document.getElementById("usr-role").value = userObj.vai_tro || "NVYT";
        document.getElementById("usr-dept").value = userObj.ma_khoa || "";
    } else {
        document.getElementById("user-modal-title").textContent = "Thêm Nhân Sự / Tài Khoản Mới";
        document.getElementById("usr-id").value = "";
        if (staffIdInput) staffIdInput.value = "";
        if (vneidInput) vneidInput.value = "";
    }

    document.getElementById("admin-user-modal").classList.remove("hidden");
}

function closeUserModal() {
    document.getElementById("admin-user-modal").classList.add("hidden");
}

function editUser(id) {
    const u = cachedAdminData.users.find(item => String(item.ma_nguoi_dung) === String(id));
    if (u) openUserModal(u);
}

async function submitSaveUser(event) {
    event.preventDefault();
    const vneidEl = document.getElementById("usr-vneid");
    const staffIdEl = document.getElementById("usr-staff-id");
    const customSubId = staffIdEl ? staffIdEl.value.trim() : "";

    const payload = {
        ma_nguoi_dung: document.getElementById("usr-id").value.trim() || null,
        ma_nhan_vien: customSubId || null,
        ma_benh_nhan: customSubId || null,
        vneid: vneidEl ? vneidEl.value.trim() : null,
        ho_ten: document.getElementById("usr-name").value.trim(),
        email: document.getElementById("usr-email").value.trim(),
        so_dien_thoai: document.getElementById("usr-phone").value.trim(),
        vai_tro: document.getElementById("usr-role").value,
        ma_khoa: document.getElementById("usr-dept").value || null,
        mat_khau: document.getElementById("usr-password").value.trim()
    };

    try {
        const res = await fetch(`${ADMIN_API_BASE}/save-user`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) {
            alert("⚠️ " + (data.message || "Lỗi lưu tài khoản!"));
            return;
        }
        alert("✅ " + data.message);
        closeUserModal();
        await loadAdminOverviewData();
    } catch (e) {
        alert("⚠️ Lỗi kết nối Server Laravel!");
    }
}

async function toggleUserActive(id) {
    try {
        const res = await fetch(`${ADMIN_API_BASE}/toggle-user-status`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ ma_nguoi_dung: id })
        });
        const data = await res.json();
        alert("✅ " + data.message);
        await loadAdminOverviewData();
    } catch (e) {}
}

async function deleteUser(id) {
    if (!confirm(`Bạn có chắc chắn muốn xóa tài khoản #${id} khỏi cơ sở dữ liệu MySQL?`)) return;
    try {
        const res = await fetch(`${ADMIN_API_BASE}/delete-user/${id}`, {
            method: "DELETE",
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        alert(data.message || "Đã xóa tài khoản!");
        await loadAdminOverviewData();
    } catch (e) {
        alert("⚠️ Lỗi kết nối khi xóa tài khoản!");
    }
}

// =========================================================================
// 3. QUẢN LÝ CHUYÊN KHOA & PHÒNG CHỨC NĂNG (CÓ TÌM KIẾM & LỌC NHANH)
// =========================================================================
function renderDepartmentsAndRooms() {
    if (!cachedAdminData) return;

    const roomDeptSelect = document.getElementById("room-dept-id");
    if (roomDeptSelect) {
        const prevDept = roomDeptSelect.value;
        roomDeptSelect.innerHTML = (cachedAdminData.departments || [])
            .map(d => `<option value="${escapeAdminHtml(d.ma_khoa)}">${escapeAdminHtml(d.ten_khoa)}</option>`)
            .join("");
        if (prevDept && (cachedAdminData.departments || []).some(d => String(d.ma_khoa) === String(prevDept))) {
            roomDeptSelect.value = prevDept;
        }
    }

    renderDepartmentsList();
    renderRoomsTable();
}

function renderDepartmentsList() {
    if (!cachedAdminData) return;
    const deptList = document.getElementById("admin-departments-list");
    if (!deptList) return;

    const allDepts = cachedAdminData.departments || [];
    const q = normalizeAdminSearchText(document.getElementById("admin-dept-search")?.value || "");

    const filtered = allDepts.filter(d => {
        if (!q) return true;
        const hay = normalizeAdminSearchText(`${d.ma_khoa || ""} ${d.ten_khoa || ""} ${d.mo_ta_chuyen_mon || ""} ${d.gia_kham || ""}`);
        return hay.includes(q);
    });

    const countEl = document.getElementById("admin-dept-search-count");
    if (countEl) {
        countEl.textContent = q ? `${filtered.length}/${allDepts.length}` : `${allDepts.length}`;
    }

    if (filtered.length === 0) {
        deptList.innerHTML = `
            <div class="p-6 text-center rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-400">
                Không tìm thấy chuyên khoa nào khớp với từ khóa tìm kiếm.
            </div>
        `;
        return;
    }

    deptList.innerHTML = filtered.map(d => {
        const clsCnt = (cachedAdminData.khoa_cls_mappings || []).filter(m => String(m.ma_khoa) === String(d.ma_khoa)).length;
        const medCnt = (cachedAdminData.khoa_thuoc_mappings || []).filter(m => String(m.ma_khoa) === String(d.ma_khoa)).length;
        return `
            <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs">
                <div class="min-w-0">
                    <span class="px-2 py-0.5 rounded bg-primary/10 text-primary font-bold text-[10px]">Mã Khoa: #${escapeAdminHtml(d.ma_khoa)}</span>
                    <h4 class="font-bold text-sm text-slate-900 mt-1">${escapeAdminHtml(d.ten_khoa)}</h4>
                    ${d.mo_ta_chuyen_mon ? `<p class="text-[11px] text-slate-500 mt-0.5 line-clamp-1" title="${escapeAdminHtml(d.mo_ta_chuyen_mon)}">${escapeAdminHtml(d.mo_ta_chuyen_mon)}</p>` : ""}
                    <p class="text-emerald-700 font-bold mt-0.5">
                        Giá khám: ${Number(d.gia_kham || 0).toLocaleString("vi-VN")}đ
                        <span class="text-slate-500 font-semibold ml-1">• ${clsCnt} CLS • ${medCnt} Thuốc</span>
                    </p>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                    <button type="button" onclick="openDeptMappingFor('${escapeAdminHtml(d.ma_khoa)}')"
                            class="px-2.5 py-1.5 rounded-lg bg-teal-50 hover:bg-teal-600 text-teal-800 hover:text-white border border-teal-200 font-bold text-xs transition"
                            title="Phân quyền dịch vụ CLS & Thuốc cho khoa này">
                        CLS / Thuốc
                    </button>
                    <button type="button" onclick="editDepartmentById('${escapeAdminHtml(d.ma_khoa)}')" class="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:border-primary font-bold text-xs">
                        Sửa
                    </button>
                    <button type="button" onclick="deleteDepartment('${escapeAdminHtml(d.ma_khoa)}')" class="px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-600 text-red-600 hover:text-white border border-red-200 font-bold text-xs transition">
                        Xóa
                    </button>
                </div>
            </div>
        `;
    }).join("");
}

function clearAdminDeptSearch() {
    const input = document.getElementById("admin-dept-search");
    if (input) input.value = "";
    renderDepartmentsList();
}

function renderRoomsTable() {
    if (!cachedAdminData) return;
    const roomsTbody = document.getElementById("admin-rooms-tbody");
    if (!roomsTbody) return;

    const allRooms = cachedAdminData.rooms || [];
    const q = normalizeAdminSearchText(document.getElementById("admin-room-search")?.value || "");
    const typeFilter = document.getElementById("admin-room-type-filter")?.value || "ALL";

    const filtered = allRooms.filter(r => {
        if (typeFilter !== "ALL" && String(r.loai_phong || "") !== typeFilter) return false;
        if (!q) return true;
        const hay = normalizeAdminSearchText(`${r.ma_phong || ""} ${r.so_phong || ""} ${r.ten_phong || ""} ${r.ten_khoa || ""} ${r.loai_phong || ""}`);
        return hay.includes(q);
    });

    const countEl = document.getElementById("admin-room-search-count");
    if (countEl) {
        countEl.textContent = (q || typeFilter !== "ALL") ? `${filtered.length}/${allRooms.length}` : `${allRooms.length}`;
    }

    if (filtered.length === 0) {
        roomsTbody.innerHTML = `
            <tr>
                <td colspan="5" class="p-6 text-center text-slate-400">
                    Không tìm thấy phòng chức năng nào khớp với điều kiện tìm kiếm.
                </td>
            </tr>
        `;
        return;
    }

    roomsTbody.innerHTML = filtered.map(r => `
        <tr class="hover:bg-slate-50">
            <td class="p-3 font-bold text-indigo-700">${escapeAdminHtml(r.so_phong)} <span class="text-[10px] text-slate-400">(#${escapeAdminHtml(r.ma_phong)})</span></td>
            <td class="p-3 font-bold text-slate-900">${escapeAdminHtml(r.ten_phong)}</td>
            <td class="p-3">${escapeAdminHtml(r.ten_khoa || "-")}</td>
            <td class="p-3"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold text-[11px]">${escapeAdminHtml(r.loai_phong)}</span></td>
            <td class="p-3 text-right whitespace-nowrap space-x-1">
                <button type="button" onclick="editRoomById('${escapeAdminHtml(r.ma_phong)}')" class="px-2.5 py-1 rounded bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white font-bold transition">Sửa</button>
                <button type="button" onclick="deleteRoom('${escapeAdminHtml(r.ma_phong)}')" class="px-2.5 py-1 rounded bg-red-50 hover:bg-red-600 text-red-600 hover:text-white font-bold transition">Xóa</button>
            </td>
        </tr>
    `).join("");
}

function clearAdminRoomSearch() {
    const input = document.getElementById("admin-room-search");
    const typeSel = document.getElementById("admin-room-type-filter");
    if (input) input.value = "";
    if (typeSel) typeSel.value = "ALL";
    renderRoomsTable();
}

function editDepartmentById(maKhoa) {
    const d = (cachedAdminData?.departments || []).find(item => String(item.ma_khoa) === String(maKhoa));
    if (d) fillDeptForm(d);
}

function fillDeptForm(d) {
    document.getElementById("dept-id").value = d.ma_khoa;
    document.getElementById("dept-name").value = d.ten_khoa || "";
    document.getElementById("dept-price").value = d.gia_kham || 0;
    document.getElementById("dept-desc").value = d.mo_ta_chuyen_mon || "";
}

function resetDeptForm() {
    document.getElementById("admin-dept-form").reset();
    document.getElementById("dept-id").value = "";
}

async function submitSaveDepartment(event) {
    event.preventDefault();
    const payload = {
        ma_khoa: document.getElementById("dept-id").value.trim() || null,
        ten_khoa: document.getElementById("dept-name").value.trim(),
        gia_kham: document.getElementById("dept-price").value,
        mo_ta_chuyen_mon: document.getElementById("dept-desc").value.trim()
    };
    const res = await fetch(`${ADMIN_API_BASE}/save-department`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    alert(data.message);
    resetDeptForm();
    await loadAdminOverviewData();
}

async function deleteDepartment(id) {
    if (!confirm(`Bạn có chắc chắn muốn xóa Chuyên khoa #${id} khỏi MySQL?`)) return;
    const res = await fetch(`${ADMIN_API_BASE}/delete-department/${id}`, {
        method: "DELETE",
        headers: { "Accept": "application/json" }
    });
    const data = await res.json();
    alert(data.message || "Đã xóa Chuyên khoa!");
    await loadAdminOverviewData();
}

function editRoomById(maPhong) {
    const r = (cachedAdminData?.rooms || []).find(item => String(item.ma_phong) === String(maPhong));
    if (r) fillRoomForm(r);
}

function fillRoomForm(r) {
    document.getElementById("room-id").value = r.ma_phong;
    document.getElementById("room-number").value = r.so_phong;
    document.getElementById("room-dept-id").value = r.ma_khoa;
    document.getElementById("room-type").value = r.loai_phong;
    document.getElementById("room-name").value = r.ten_phong;
}

function resetRoomForm() {
    document.getElementById("admin-room-form").reset();
    document.getElementById("room-id").value = "";
}

async function submitSaveRoom(event) {
    event.preventDefault();
    const payload = {
        ma_phong: document.getElementById("room-id").value.trim() || null,
        so_phong: document.getElementById("room-number").value,
        ma_khoa: document.getElementById("room-dept-id").value,
        loai_phong: document.getElementById("room-type").value,
        ten_phong: document.getElementById("room-name").value
    };
    const res = await fetch(`${ADMIN_API_BASE}/save-room`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    alert(data.message);
    resetRoomForm();
    await loadAdminOverviewData();
}

async function deleteRoom(id) {
    if (!confirm(`Bạn có chắc chắn muốn xóa Phòng #${id} khỏi MySQL?`)) return;
    const res = await fetch(`${ADMIN_API_BASE}/delete-room/${id}`, {
        method: "DELETE",
        headers: { "Accept": "application/json" }
    });
    const data = await res.json();
    alert(data.message || "Đã xóa Phòng chức năng!");
    await loadAdminOverviewData();
}

// =========================================================================
// 4. BẢNG MA TRẬN PHÂN CÔNG LỊCH TRỰC 1 TUẦN (CHUẨN NGHỈ BÙ • 3 CA SÁNG/CHIỀU/ĐÊM)
// =========================================================================
function initSmartScheduleMatrixUI() {
    const sec = document.getElementById("admin-sec-schedules");
    if (!sec) return;

    sec.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
                <div class="flex items-center gap-2">
                    <h2 class="font-heading text-2xl font-extrabold text-slate-900">📅 Bảng Ma Trận Phân Ca Nhanh (Toàn Trung Tâm / Tuần)</h2>
                    <span id="matrix-staff-total-badge" class="px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">0 Nhân sự</span>
                </div>
                <p class="text-xs text-slate-500 mt-0.5">
                    Nhấn trực tiếp vào các nút <b class="text-teal-700">S (Sáng)</b> • <b class="text-amber-600">C (Chiều)</b> • <b class="text-rose-600">Đ (Đêm)</b> trên từng ô ngày để bật/tắt ca trực (Tự động kiểm tra quy định nghỉ bù ra trực sau ca Đêm).
                </p>
            </div>

            <div class="flex flex-wrap items-center gap-2">
                <button type="button" onclick="autoGenerateFullWeekFor50Staff()"
                        class="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs flex items-center gap-1.5 shadow transition">
                    <span class="material-symbols-outlined text-base">bolt</span>
                    <span>⚡ Tự Động Xếp Lịch Cả Tuần (Chuẩn Nghỉ Bù)</span>
                </button>
                <button type="button" onclick="copyPreviousWeekSchedule()"
                        class="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1.5 shadow transition">
                    <span class="material-symbols-outlined text-base">content_copy</span>
                    <span>Sao Chép Tuần Trước</span>
                </button>
            </div>
        </div>

        <div class="bg-white p-4 rounded-2xl border border-slate-200 card-shadow space-y-3.5 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200">
                    <button type="button" onclick="changeAdminScheduleWeek(-1)" class="px-2.5 py-1.5 rounded-lg hover:bg-white font-bold text-slate-700 flex items-center gap-1 transition">
                        <span class="material-symbols-outlined text-base">chevron_left</span> Tuần trước
                    </button>
                    <div class="px-3 py-1 bg-white rounded-lg shadow-sm font-heading font-bold text-slate-900 flex items-center gap-1.5">
                        <span class="material-symbols-outlined text-teal-600 text-base">date_range</span>
                        <span id="admin-matrix-week-label">Tuần hiện tại</span>
                    </div>
                    <button type="button" onclick="changeAdminScheduleWeek(1)" class="px-2.5 py-1.5 rounded-lg hover:bg-white font-bold text-slate-700 flex items-center gap-1 transition">
                        Tuần sau <span class="material-symbols-outlined text-base">chevron_right</span>
                    </button>
                    <button type="button" onclick="changeAdminScheduleWeek(0)" class="px-2.5 py-1.5 rounded-lg bg-teal-50 text-teal-700 hover:bg-teal-600 hover:text-white font-bold transition">
                        Tuần hiện tại
                    </button>
                </div>

                <div class="relative w-full sm:w-72">
                    <span class="material-symbols-outlined absolute left-3 top-2 text-slate-400 text-base">search</span>
                    <input id="matrix-search-input" type="text" oninput="renderAdminScheduleMatrix()"
                           placeholder="Tìm nhanh tên nhân viên, mã NV, khoa..."
                           class="w-full h-9 pl-9 pr-3 rounded-xl border-slate-300 text-xs focus:border-teal-600"/>
                </div>
            </div>

            <div class="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-slate-100">
                <div id="matrix-role-filter-pills" class="flex flex-wrap items-center gap-1.5"></div>

                <div class="flex items-center gap-3 text-[11px] font-semibold text-slate-600">
                    <span class="inline-flex items-center gap-1"><span class="w-4 h-4 rounded bg-teal-600 text-white font-bold inline-flex items-center justify-center text-[10px]">S</span> Ca Sáng (07:00-11:30)</span>
                    <span class="inline-flex items-center gap-1"><span class="w-4 h-4 rounded bg-amber-500 text-white font-bold inline-flex items-center justify-center text-[10px]">C</span> Ca Chiều (13:00-16:30)</span>
                    <span class="inline-flex items-center gap-1"><span class="w-4 h-4 rounded bg-rose-600 text-white font-bold inline-flex items-center justify-center text-[10px]">Đ</span> Ca Đêm (16:30-07:00)</span>
                </div>
            </div>

            <div class="p-3 rounded-xl bg-sky-50/90 border border-sky-200 flex flex-wrap items-center justify-between gap-3">
                <div class="flex items-center gap-2">
                    <span class="material-symbols-outlined text-teal-600 text-lg">checklist</span>
                    <span class="font-bold text-slate-800">Phân ca hàng loạt (<span id="selected-staff-count" class="text-teal-700">0</span> nhân sự đang chọn):</span>
                    <button type="button" onclick="selectAllVisibleStaff(true)" class="px-2 py-1 rounded bg-white border border-slate-300 hover:border-teal-600 text-[11px] font-bold text-slate-700">
                        Chọn tất cả danh sách đang lọc
                    </button>
                    <button type="button" onclick="selectAllVisibleStaff(false)" class="px-2 py-1 rounded bg-white border border-slate-300 hover:border-red-400 text-[11px] font-bold text-slate-600">
                        Bỏ chọn
                    </button>
                </div>

                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-[11px] font-semibold text-slate-600 mr-1">Gán mẫu nhanh:</span>
                    <button type="button" onclick="applyBulkPatternToSelected('OFFICE_T2_T6')" class="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-bold text-[11px] shadow-sm transition">
                        Hành chính (S+C T2–T6)
                    </button>
                    <button type="button" onclick="applyBulkPatternToSelected('MORNING_T2_T7')" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] shadow-sm transition">
                        Chuyên Sáng (T2–T7)
                    </button>
                    <button type="button" onclick="applyBulkPatternToSelected('AFTERNOON_T2_T7')" class="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-[11px] shadow-sm transition">
                        Chuyên Chiều (T2–T7)
                    </button>
                    <button type="button" onclick="applyBulkPatternToSelected('NIGHT_246')" class="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] shadow-sm transition">
                        Đêm 2-4-6
                    </button>
                    <button type="button" onclick="applyBulkPatternToSelected('NIGHT_357')" class="px-2.5 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white font-bold text-[11px] shadow-sm transition">
                        Đêm 3-5-7
                    </button>
                    <button type="button" onclick="applyBulkPatternToSelected('FULL_ROTATION')" class="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] shadow-sm transition">
                        Xoay ca tự động
                    </button>
                    <button type="button" onclick="applyBulkPatternToSelected('CLEAR')" class="px-2.5 py-1.5 rounded-lg bg-red-100 hover:bg-red-600 text-red-700 hover:text-white font-bold text-[11px] transition">
                        Xóa ca tuần
                    </button>
                </div>
            </div>
        </div>

        <div class="bg-white rounded-2xl border border-slate-200 card-shadow overflow-hidden">
            <div class="overflow-auto max-h-[600px]">
                <table class="w-full text-left border-collapse min-w-[1280px] text-xs">
                    <thead id="admin-matrix-thead" class="sticky top-0 z-20 bg-slate-900 text-white shadow-sm"></thead>
                    <tbody id="admin-matrix-tbody" class="divide-y divide-slate-200"></tbody>
                </table>
            </div>
        </div>
    `;
}

function getAdminWeekDays() {
    const today = new Date();
    const dayOfWeek = today.getDay();
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(today);
    monday.setDate(today.getDate() + diffToMonday + (adminWeekOffset * 7));
    monday.setHours(0, 0, 0, 0);

    const dayNames = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ Nhật"];
    const todayYmd = formatYmdDate(new Date());
    const days = [];

    for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        const ymd = formatYmdDate(d);
        const dd = String(d.getDate()).padStart(2, "0");
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        days.push({
            index: i,
            label: dayNames[i],
            ymd: ymd,
            dm: `${dd}/${mm}`,
            full: `${dd}/${mm}/${d.getFullYear()}`,
            isToday: ymd === todayYmd
        });
    }
    return days;
}

function formatYmdDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
}

function changeAdminScheduleWeek(step) {
    if (step === 0) adminWeekOffset = 0;
    else adminWeekOffset += step;
    renderAdminScheduleMatrix();
}

function getStaffPositionCategory(userObj) {
    const role = userObj.vai_tro || "";
    const chucVu = userObj.chuc_vu || "";
    const name = (userObj.ho_ten || "").toUpperCase();
    if (role === "BacSi" || chucVu === "BacSi" || name.startsWith("BS.") || name.startsWith("THS.BS")) return "BacSi";
    if (role === "DuocSi" || chucVu === "DuocSi" || name.startsWith("DS.")) return "DuocSi";
    if (role === "KeToan" || chucVu === "KeToan" || name.startsWith("KT.") || name.includes("KẾ TOÁN")) return "KeToan";
    if (chucVu === "KTV_CLS" || name.startsWith("KTV.") || name.includes("CLS") || userObj.ma_khoa === "KH003") return "KTV";
    return "DieuDuong";
}

function getPositionBadgeInfo(cat) {
    const map = {
        BacSi: { label: "🩺 Bác sĩ", cls: "bg-teal-100 text-teal-800 border-teal-200" },
        DieuDuong: { label: "💉 Điều dưỡng", cls: "bg-amber-100 text-amber-800 border-amber-200" },
        KTV: { label: "🔬 KTV CLS", cls: "bg-indigo-100 text-indigo-800 border-indigo-200" },
        DuocSi: { label: "💊 Dược sĩ", cls: "bg-purple-100 text-purple-800 border-purple-200" },
        KeToan: { label: "💳 Kế toán", cls: "bg-rose-100 text-rose-800 border-rose-200" }
    };
    return map[cat] || { label: "Nhân sự", cls: "bg-slate-100 text-slate-700" };
}

function getDefaultRoomForStaff(userObj, rooms) {
    const userKey = String(userObj.ma_nguoi_dung);
    if (staffDefaultRoomMap[userKey]) {
        return staffDefaultRoomMap[userKey];
    }

    const cat = getStaffPositionCategory(userObj);
    const listRooms = rooms || [];
    let matchedRoom = null;

    if (cat === "BacSi") {
        matchedRoom = listRooms.find(r => String(r.ma_khoa) === String(userObj.ma_khoa) && r.loai_phong === "PhongKhamBS")
            || listRooms.find(r => r.so_phong === "P102");
    } else if (cat === "KTV") {
        const cm = (userObj.chuyen_mon || userObj.ho_ten || "").toLowerCase();
        if (cm.includes("mri")) matchedRoom = listRooms.find(r => r.so_phong === "P205");
        else if (cm.includes("ct")) matchedRoom = listRooms.find(r => r.so_phong === "P204");
        else if (cm.includes("x-quang")) matchedRoom = listRooms.find(r => r.so_phong === "P202");
        else if (cm.includes("siêu âm")) matchedRoom = listRooms.find(r => r.so_phong === "P203");
        else if (cm.includes("nội soi") || cm.includes("ecg")) matchedRoom = listRooms.find(r => r.so_phong === "P206");
        if (!matchedRoom) matchedRoom = listRooms.find(r => r.so_phong === "P201");
    } else if (cat === "KeToan") {
        matchedRoom = listRooms.find(r => r.so_phong === "P104");
    } else if (cat === "DuocSi") {
        matchedRoom = listRooms.find(r => r.so_phong === "P105");
    } else {
        matchedRoom = listRooms.find(r => r.so_phong === "P101");
    }

    const roomId = matchedRoom ? String(matchedRoom.ma_phong) : (listRooms[0] ? String(listRooms[0].ma_phong) : "PH001");
    staffDefaultRoomMap[userKey] = roomId;
    return roomId;
}

function setAdminRoleFilter(roleCat) {
    adminRoleFilter = roleCat;
    renderAdminScheduleMatrix();
}

function renderAdminScheduleMatrix() {
    if (!cachedAdminData) return;
    if (!document.getElementById("admin-matrix-thead")) {
        initSmartScheduleMatrixUI();
    }

    const weekDays = getAdminWeekDays();
    const weekDates = weekDays.map(d => d.ymd);

    const weekLabelEl = document.getElementById("admin-matrix-week-label");
    if (weekLabelEl) {
        weekLabelEl.textContent = `Tuần: ${weekDays[0].full} — ${weekDays[6].full}`;
    }

    const allStaff = (cachedAdminData.users || []).filter(
        u => ["BacSi", "NVYT", "KeToan", "DuocSi"].includes(u.vai_tro) && u.trang_thai !== "DaKhoa"
    );

    const badgeTotal = document.getElementById("matrix-staff-total-badge");
    if (badgeTotal) badgeTotal.textContent = `${allStaff.length} Nhân sự chuyên môn`;

    const counts = { ALL: allStaff.length, BacSi: 0, DieuDuong: 0, KTV: 0, DuocSi: 0, KeToan: 0 };
    allStaff.forEach(u => {
        const cat = getStaffPositionCategory(u);
        if (counts[cat] !== undefined) counts[cat]++;
    });

    const pillsContainer = document.getElementById("matrix-role-filter-pills");
    if (pillsContainer) {
        const filterButtons = [
            { code: "ALL", label: `Tất cả (${counts.ALL})` },
            { code: "BacSi", label: `🩺 Bác sĩ (${counts.BacSi})` },
            { code: "DieuDuong", label: `💉 Điều dưỡng (${counts.DieuDuong})` },
            { code: "KTV", label: `🔬 KTV CLS (${counts.KTV})` },
            { code: "DuocSi", label: `💊 Dược sĩ (${counts.DuocSi})` },
            { code: "KeToan", label: `💳 Kế toán (${counts.KeToan})` }
        ];
        pillsContainer.innerHTML = filterButtons.map(b => `
            <button type="button" onclick="setAdminRoleFilter('${b.code}')"
                    class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                        adminRoleFilter === b.code
                            ? 'bg-teal-600 text-white shadow-sm'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }">
                ${b.label}
            </button>
        `).join("");
    }

    const shiftMap = {};
    const dayShiftCounters = {};
    weekDates.forEach(ymd => {
        dayShiftCounters[ymd] = { Sang: 0, Chieu: 0, Dem: 0 };
    });

    (cachedAdminData.schedules || []).forEach(s => {
        const ymd = String(s.ngay_lam_viec || "").substring(0, 10);
        const staffUserKey = String(s.ma_nguoi_dung || s.ma_nhan_vien);
        const ca = s.ca_truc === "Toi" ? "Chieu" : s.ca_truc;

        if (weekDates.includes(ymd)) {
            shiftMap[`${staffUserKey}_${ymd}_${ca}`] = s;
            if (s.ma_phong) {
                staffDefaultRoomMap[staffUserKey] = String(s.ma_phong);
            }
            if (dayShiftCounters[ymd] && dayShiftCounters[ymd][ca] !== undefined) {
                dayShiftCounters[ymd][ca]++;
            }
        }
    });

    const thead = document.getElementById("admin-matrix-thead");
    thead.innerHTML = `
        <tr>
            <th class="p-3 w-10 text-center border-r border-slate-700 sticky left-0 bg-slate-900 z-30">
                <input type="checkbox" onchange="selectAllVisibleStaff(this.checked)" class="rounded border-slate-500 text-teal-600 focus:ring-0"/>
            </th>
            <th class="p-3 min-w-[240px] border-r border-slate-700 sticky left-10 bg-slate-900 z-30">
                Nhân Sự & Chức Vụ
            </th>
            <th class="p-3 w-44 border-r border-slate-700 text-center">
                Phòng Trực Mặc Định
            </th>
            <th class="p-2.5 w-20 border-r border-slate-700 text-center">
                Tổng Ca
            </th>
            ${weekDays.map(d => {
                const cnt = dayShiftCounters[d.ymd] || { Sang: 0, Chieu: 0, Dem: 0 };
                return `
                    <th class="p-2.5 text-center border-r border-slate-700 min-w-[118px] ${d.isToday ? 'bg-teal-900/90' : ''}">
                        <div class="font-bold text-xs ${d.isToday ? 'text-emerald-300' : 'text-white'}">${d.label} (${d.dm})</div>
                        <div class="flex items-center justify-center gap-1 mt-1 text-[10px] font-bold">
                            <span class="px-1.5 py-0.5 rounded bg-teal-600/90 text-white">S:${cnt.Sang}</span>
                            <span class="px-1.5 py-0.5 rounded bg-amber-500/90 text-white">C:${cnt.Chieu}</span>
                            <span class="px-1.5 py-0.5 rounded bg-rose-600/90 text-white">Đ:${cnt.Dem}</span>
                        </div>
                    </th>
                `;
            }).join("")}
            <th class="p-2.5 w-40 text-center">
                Gán Nhanh 1 Dòng
            </th>
        </tr>
    `;

    const keyword = (document.getElementById("matrix-search-input")?.value || "").toLowerCase().trim();
    const rooms = cachedAdminData.rooms || [];

    const visibleStaff = allStaff.filter(u => {
        const cat = getStaffPositionCategory(u);
        if (adminRoleFilter !== "ALL" && cat !== adminRoleFilter) return false;
        if (keyword) {
            const haystack = `${u.ho_ten || ""} ${u.ma_nhan_vien || ""} ${u.so_dien_thoai || ""} ${u.ten_khoa || ""}`.toLowerCase();
            if (!haystack.includes(keyword)) return false;
        }
        return true;
    });

    updateSelectedCountLabel();

    const tbody = document.getElementById("admin-matrix-tbody");
    if (visibleStaff.length === 0) {
        tbody.innerHTML = `<tr><td colspan="12" class="p-8 text-center text-slate-400">Không tìm thấy nhân sự phù hợp với bộ lọc hiện tại.</td></tr>`;
        return;
    }

    tbody.innerHTML = visibleStaff.map((u, idx) => {
        const userKey = String(u.ma_nguoi_dung);
        const cat = getStaffPositionCategory(u);
        const badge = getPositionBadgeInfo(cat);
        const currentRoomId = getDefaultRoomForStaff(u, rooms);
        const isChecked = selectedStaffSet.has(userKey);

        let totalShiftsForUser = 0;
        weekDays.forEach(d => {
            ["Sang", "Chieu", "Dem"].forEach(sh => {
                if (shiftMap[`${userKey}_${d.ymd}_${sh}`]) totalShiftsForUser++;
            });
        });

        const roomOptionsHtml = rooms.map(r => `
            <option value="${r.ma_phong}" ${String(r.ma_phong) === String(currentRoomId) ? 'selected' : ''}>
                ${r.so_phong} - ${r.ten_phong}
            </option>
        `).join("");

        const dayCellsHtml = weekDays.map(d => {
            const hasSang  = Boolean(shiftMap[`${userKey}_${d.ymd}_Sang`]);
            const hasChieu = Boolean(shiftMap[`${userKey}_${d.ymd}_Chieu`]);
            const hasDem   = Boolean(shiftMap[`${userKey}_${d.ymd}_Dem`]);

            const btnSangCls = hasSang
                ? "bg-teal-600 text-white border-teal-700 shadow-sm"
                : "bg-slate-100 text-slate-400 border-slate-200 hover:bg-teal-50 hover:text-teal-700";
            const btnChieuCls = hasChieu
                ? "bg-amber-500 text-white border-amber-600 shadow-sm"
                : "bg-slate-100 text-slate-400 border-slate-200 hover:bg-amber-50 hover:text-amber-700";
            const btnDemCls = hasDem
                ? "bg-rose-600 text-white border-rose-700 shadow-sm"
                : "bg-slate-100 text-slate-400 border-slate-200 hover:bg-rose-50 hover:text-rose-700";

            return `
                <td class="p-2 border-r border-slate-200 text-center ${d.isToday ? 'bg-teal-50/40' : ''}">
                    <div class="inline-flex items-center gap-1">
                        <button type="button"
                                onclick="toggleMatrixCellShift('${userKey}', '${d.ymd}', 'Sang')"
                                class="w-7 h-7 rounded-lg border font-extrabold text-[11px] transition ${btnSangCls}">
                            S
                        </button>
                        <button type="button"
                                onclick="toggleMatrixCellShift('${userKey}', '${d.ymd}', 'Chieu')"
                                class="w-7 h-7 rounded-lg border font-extrabold text-[11px] transition ${btnChieuCls}">
                            C
                        </button>
                        <button type="button"
                                onclick="toggleMatrixCellShift('${userKey}', '${d.ymd}', 'Dem')"
                                class="w-7 h-7 rounded-lg border font-extrabold text-[11px] transition ${btnDemCls}">
                            Đ
                        </button>
                    </div>
                </td>
            `;
        }).join("");

        return `
            <tr class="hover:bg-slate-50/90 transition ${isChecked ? 'bg-sky-50/60' : ''}">
                <td class="p-2.5 text-center border-r border-slate-200 sticky left-0 bg-white z-10">
                    <input type="checkbox" ${isChecked ? 'checked' : ''}
                           onchange="toggleSelectStaffRow('${userKey}', this.checked)"
                           class="rounded border-slate-300 text-teal-600 focus:ring-0"/>
                </td>
                <td class="p-2.5 border-r border-slate-200 sticky left-10 bg-white z-10">
                    <div class="flex items-center justify-between gap-1.5">
                        <span class="font-bold text-slate-900 truncate">${idx + 1}. ${u.ho_ten}</span>
                    </div>
                    <div class="flex items-center gap-1.5 mt-1">
                        <span class="px-2 py-0.2 rounded border text-[10px] font-bold ${badge.cls}">${badge.label}</span>
                        <span class="text-[10px] font-mono text-slate-400 truncate">#${u.ma_nhan_vien || userKey}</span>
                    </div>
                </td>
                <td class="p-2 border-r border-slate-200">
                    <select onchange="onChangeStaffDefaultRoom('${userKey}', this.value)"
                            class="w-full h-8 px-2 rounded-lg border-slate-200 bg-slate-50 text-[11px] font-bold text-indigo-800 focus:border-teal-600">
                        ${roomOptionsHtml}
                    </select>
                </td>
                <td class="p-2 border-r border-slate-200 text-center">
                    <span class="px-2 py-1 rounded-full text-[11px] font-extrabold ${
                        totalShiftsForUser >= 5
                            ? 'bg-emerald-100 text-emerald-800'
                            : (totalShiftsForUser > 0 ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-400')
                    }">
                        ${totalShiftsForUser} ca
                    </span>
                </td>
                ${dayCellsHtml}
                <td class="p-2 text-center">
                    <div class="inline-flex items-center gap-1">
                        <button type="button" onclick="applyPatternForSingleStaff('${userKey}', 'OFFICE_T2_T6')"
                                class="px-2 py-1 rounded bg-teal-50 hover:bg-teal-600 text-teal-800 hover:text-white font-bold text-[10px] border border-teal-200 transition">
                            HC
                        </button>
                        <button type="button" onclick="applyPatternForSingleStaff('${userKey}', 'MORNING_T2_T7')"
                                class="px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-600 text-emerald-800 hover:text-white font-bold text-[10px] border border-emerald-200 transition">
                            Sáng
                        </button>
                        <button type="button" onclick="applyPatternForSingleStaff('${userKey}', 'NIGHT_246')"
                                class="px-2 py-1 rounded bg-rose-50 hover:bg-rose-600 text-rose-800 hover:text-white font-bold text-[10px] border border-rose-200 transition">
                            Đêm
                        </button>
                        <button type="button" onclick="applyPatternForSingleStaff('${userKey}', 'CLEAR')"
                                class="px-1.5 py-1 rounded bg-slate-100 hover:bg-red-600 text-slate-500 hover:text-white font-bold text-[10px] transition">
                            ×
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join("");
}

async function toggleMatrixCellShift(maNguoiDung, dateYmd, shiftCode) {
    if (!cachedAdminData) return;
    const userKey = String(maNguoiDung);
    const roomId = staffDefaultRoomMap[userKey] || "PH001";
    const staffObj = (cachedAdminData.users || []).find(u => String(u.ma_nguoi_dung) === userKey);
    const maNhanVien = staffObj?.ma_nhan_vien || userKey;

    try {
        const res = await fetch(`${ADMIN_API_BASE}/toggle-single-shift`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                ma_nhan_vien: maNhanVien,
                ngay_lam_viec: dateYmd,
                ca_truc: shiftCode,
                ma_phong: roomId
            })
        });
        const data = await res.json();
        if (!res.ok || data.status === "error") {
            alert("⚠️ " + (data.message || "Không thể thay đổi ca trực do vi phạm quy định nghỉ bù!"));
            return;
        }

        if (!Array.isArray(cachedAdminData.schedules)) cachedAdminData.schedules = [];
        const schedules = cachedAdminData.schedules;
        const existingIdx = schedules.findIndex(
            s => (String(s.ma_nguoi_dung) === userKey || String(s.ma_nhan_vien) === String(maNhanVien)) &&
                 String(s.ngay_lam_viec || "").substring(0, 10) === dateYmd &&
                 (s.ca_truc === shiftCode || (shiftCode === "Chieu" && s.ca_truc === "Toi"))
        );

        if (data.action === "removed") {
            if (existingIdx >= 0) schedules.splice(existingIdx, 1);
        } else if (data.action === "added") {
            const roomObj = (cachedAdminData.rooms || []).find(r => String(r.ma_phong) === String(roomId));
            schedules.push({
                ma_lich_lam: data.ma_lich_lam || ("LLV_TMP_" + Date.now()),
                ma_nhan_vien: maNhanVien,
                ma_nguoi_dung: userKey,
                ma_phong: roomId,
                ngay_lam_viec: dateYmd,
                ca_truc: shiftCode,
                so_luong_bn_toi_da: shiftCode === "Sang" ? 35 : (shiftCode === "Chieu" ? 30 : 25),
                ten_nhan_su: staffObj ? staffObj.ho_ten : "",
                vai_tro: staffObj ? staffObj.vai_tro : "",
                so_phong: roomObj ? roomObj.so_phong : "P101",
                ten_phong: roomObj ? roomObj.ten_phong : ""
            });
        }

        const badge = document.getElementById("side-badge-schedules");
        if (badge) badge.textContent = schedules.length;
        renderAdminScheduleMatrix();
    } catch (e) {
        alert("⚠️ Lỗi kết nối tới Server Laravel khi cập nhật ca trực!");
    }
}

async function onChangeStaffDefaultRoom(maNguoiDung, newRoomId) {
    const userKey = String(maNguoiDung);
    staffDefaultRoomMap[userKey] = String(newRoomId);
    const weekDates = getAdminWeekDays().map(d => d.ymd);

    try {
        await fetch(`${ADMIN_API_BASE}/bulk-assign-week`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                staff_ids: [userKey],
                week_dates: weekDates,
                pattern: "UPDATE_ROOM_ONLY",
                staff_rooms: staffDefaultRoomMap
            })
        });
    } catch (e) {
        console.error("Lỗi cập nhật phòng trực:", e);
    }
}

function toggleSelectStaffRow(maNguoiDung, isChecked) {
    const userKey = String(maNguoiDung);
    if (isChecked) selectedStaffSet.add(userKey);
    else selectedStaffSet.delete(userKey);
    updateSelectedCountLabel();
}

function selectAllVisibleStaff(isChecked) {
    if (!cachedAdminData) return;
    const keyword = (document.getElementById("matrix-search-input")?.value || "").toLowerCase().trim();
    const allStaff = (cachedAdminData.users || []).filter(
        u => ["BacSi", "NVYT", "KeToan", "DuocSi"].includes(u.vai_tro) && u.trang_thai !== "DaKhoa"
    );

    allStaff.forEach(u => {
        const cat = getStaffPositionCategory(u);
        if (adminRoleFilter !== "ALL" && cat !== adminRoleFilter) return;
        const haystack = `${u.ho_ten || ""} ${u.ma_nhan_vien || ""} ${u.so_dien_thoai || ""} ${u.ten_khoa || ""}`.toLowerCase();
        if (keyword && !haystack.includes(keyword)) return;

        const userKey = String(u.ma_nguoi_dung);
        if (isChecked) selectedStaffSet.add(userKey);
        else selectedStaffSet.delete(userKey);
    });

    renderAdminScheduleMatrix();
}

function updateSelectedCountLabel() {
    const el = document.getElementById("selected-staff-count");
    if (el) el.textContent = selectedStaffSet.size;
}

async function applyPatternForSingleStaff(maNguoiDung, patternCode) {
    const userKey = String(maNguoiDung);
    const weekDates = getAdminWeekDays().map(d => d.ymd);

    try {
        const res = await fetch(`${ADMIN_API_BASE}/bulk-assign-week`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                staff_ids: [userKey],
                week_dates: weekDates,
                pattern: patternCode,
                staff_rooms: staffDefaultRoomMap
            })
        });
        if (res.ok) {
            await loadAdminOverviewData();
        }
    } catch (e) {}
}

async function applyBulkPatternToSelected(patternCode) {
    if (selectedStaffSet.size === 0) {
        alert("⚠️ Vui lòng tích chọn ít nhất 1 nhân sự ở cột ngoài cùng bên trái trước khi gán mẫu hàng loạt!");
        return;
    }

    const weekDates = getAdminWeekDays().map(d => d.ymd);

    try {
        const res = await fetch(`${ADMIN_API_BASE}/bulk-assign-week`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                staff_ids: Array.from(selectedStaffSet),
                week_dates: weekDates,
                pattern: patternCode,
                staff_rooms: staffDefaultRoomMap
            })
        });
        const data = await res.json();
        if (!res.ok) {
            alert("⚠️ " + (data.message || "Lỗi phân ca hàng loạt!"));
            return;
        }
        await loadAdminOverviewData();
    } catch (e) {
        alert("⚠️ Lỗi kết nối tới Server Laravel!");
    }
}

async function autoGenerateFullWeekFor50Staff() {
    const weekDays = getAdminWeekDays();
    const weekDates = weekDays.map(d => d.ymd);

    if (!confirm(`Bạn muốn hệ thống tự động phân bổ lịch trực 3 ca chuẩn (đảm bảo nghỉ bù ra trực sau ca Đêm) cho cả tuần (${weekDays[0].dm} — ${weekDays[6].dm})?`)) {
        return;
    }

    try {
        const res = await fetch(`${ADMIN_API_BASE}/auto-generate-week`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ week_dates: weekDates })
        });
        const data = await res.json();
        if (!res.ok) {
            alert("⚠️ " + (data.message || "Không thể xếp lịch tự động!"));
            return;
        }
        alert("🎉 " + data.message);
        await loadAdminOverviewData();
    } catch (e) {
        alert("⚠️ Lỗi kết nối tới Server Laravel!");
    }
}

async function copyPreviousWeekSchedule() {
    const weekDays = getAdminWeekDays();
    const weekDates = weekDays.map(d => d.ymd);

    try {
        const res = await fetch(`${ADMIN_API_BASE}/copy-previous-week`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({ week_dates: weekDates })
        });
        const data = await res.json();
        if (!res.ok) {
            alert("⚠️ " + (data.message || "Không thể sao chép lịch tuần trước!"));
            return;
        }
        alert("✅ " + data.message);
        await loadAdminOverviewData();
    } catch (e) {
        alert("⚠️ Lỗi kết nối tới Server Laravel!");
    }
}

// =========================================================================
// 5. QUẢN LÝ KHO THUỐC & DỊCH VỤ CẬN LÂM SÀNG (CÓ TÌM KIẾM & LỌC NHANH)
// =========================================================================
function renderCatalogsSection() {
    if (!cachedAdminData) return;
    renderMedicinesTable();
    renderClsServicesList();
}

function renderMedicinesTable() {
    if (!cachedAdminData) return;
    const medsTbody = document.getElementById("admin-meds-tbody");
    if (!medsTbody) return;

    const allMeds = cachedAdminData.medicines || [];
    const q = normalizeAdminSearchText(document.getElementById("admin-med-search")?.value || "");
    const stockFilter = document.getElementById("admin-med-stock-filter")?.value || "ALL";

    const filtered = allMeds.filter(m => {
        const stock = Number(m.so_luong_ton_kho || 0);
        if (stockFilter === "OUT" && stock > 0) return false;
        if (stockFilter === "LOW" && stock >= 50) return false;
        if (stockFilter === "IN" && stock <= 0) return false;
        if (!q) return true;
        const hay = normalizeAdminSearchText(`${m.ma_thuoc || ""} ${m.ten_thuoc || ""} ${m.hoat_chat || ""} ${m.don_vi_tinh || ""}`);
        return hay.includes(q);
    });

    const countEl = document.getElementById("admin-med-search-count");
    if (countEl) {
        countEl.textContent = (q || stockFilter !== "ALL") ? `${filtered.length}/${allMeds.length}` : `${allMeds.length}`;
    }

    if (filtered.length === 0) {
        medsTbody.innerHTML = `
            <tr>
                <td colspan="6" class="p-6 text-center text-slate-400">
                    Không tìm thấy thuốc nào khớp với điều kiện tìm kiếm.
                </td>
            </tr>
        `;
        return;
    }

    medsTbody.innerHTML = filtered.map(m => {
        const stock = Number(m.so_luong_ton_kho || 0);
        const stockCls = stock <= 0
            ? "px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-extrabold text-[11px]"
            : (stock < 50
                ? "px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[11px]"
                : "font-bold text-slate-800");

        return `
            <tr class="hover:bg-slate-50">
                <td class="p-2.5 font-bold text-primary">#${escapeAdminHtml(m.ma_thuoc)}</td>
                <td class="p-2.5 font-bold text-slate-900">
                    ${escapeAdminHtml(m.ten_thuoc)}<br/>
                    <span class="text-[10px] text-slate-500 font-normal">${escapeAdminHtml(m.hoat_chat || "")}</span>
                </td>
                <td class="p-2.5">${escapeAdminHtml(m.don_vi_tinh)}</td>
                <td class="p-2.5 font-bold text-emerald-700">${Number(m.don_gia_thuoc || 0).toLocaleString("vi-VN")}đ</td>
                <td class="p-2.5"><span class="${stockCls}">${stock <= 0 ? "0 (Hết kho)" : stock}</span></td>
                <td class="p-2.5 text-right whitespace-nowrap space-x-1">
                    <button type="button" onclick="editMedById('${escapeAdminHtml(m.ma_thuoc)}')" class="px-2.5 py-1 rounded bg-sky-50 hover:bg-teal-600 text-primary hover:text-white font-bold transition">Sửa</button>
                    <button type="button" onclick="deleteMedicine('${escapeAdminHtml(m.ma_thuoc)}')" class="px-2.5 py-1 rounded bg-red-50 hover:bg-red-600 text-red-600 hover:text-white font-bold transition">Xóa</button>
                </td>
            </tr>
        `;
    }).join("");
}

function clearAdminMedSearch() {
    const input = document.getElementById("admin-med-search");
    const stockSel = document.getElementById("admin-med-stock-filter");
    if (input) input.value = "";
    if (stockSel) stockSel.value = "ALL";
    renderMedicinesTable();
}

function renderClsServicesList() {
    if (!cachedAdminData) return;
    const clsList = document.getElementById("admin-cls-services-list");
    if (!clsList) return;

    const allCls = cachedAdminData.cls_services || [];
    const q = normalizeAdminSearchText(document.getElementById("admin-cls-search")?.value || "");

    const filtered = allCls.filter(c => {
        if (!q) return true;
        const hay = normalizeAdminSearchText(`${c.ma_dich_vu_cls || ""} ${c.ten_dich_vu_cls || ""} ${c.so_phong || ""} ${c.ten_phong || ""}`);
        return hay.includes(q);
    });

    const countEl = document.getElementById("admin-cls-search-count");
    if (countEl) {
        countEl.textContent = q ? `${filtered.length}/${allCls.length}` : `${allCls.length}`;
    }

    if (filtered.length === 0) {
        clsList.innerHTML = `
            <div class="p-6 text-center rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-400">
                Không tìm thấy dịch vụ Cận lâm sàng nào khớp với từ khóa tìm kiếm.
            </div>
        `;
        return;
    }

    clsList.innerHTML = filtered.map(c => `
        <div class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs">
            <div>
                <span class="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold text-[10px]">Mã DV CLS: #${escapeAdminHtml(c.ma_dich_vu_cls)}</span>
                <h4 class="font-bold text-slate-900 mt-1">${escapeAdminHtml(c.ten_dich_vu_cls)}</h4>
                <p class="text-indigo-700 font-bold mt-0.5">Đơn giá: ${Number(c.don_gia_cls || 0).toLocaleString("vi-VN")}đ • Phòng ${escapeAdminHtml(c.so_phong || "P201")}</p>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="editClsServiceById('${escapeAdminHtml(c.ma_dich_vu_cls)}')" class="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:border-sky-600 font-bold text-xs">
                    Sửa
                </button>
                <button type="button" onclick="deleteClsService('${escapeAdminHtml(c.ma_dich_vu_cls)}')" class="px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-600 text-red-600 hover:text-white border border-red-200 font-bold text-xs transition">
                    Xóa
                </button>
            </div>
        </div>
    `).join("");
}

function clearAdminClsSearch() {
    const input = document.getElementById("admin-cls-search");
    if (input) input.value = "";
    renderClsServicesList();
}

function editMedById(maThuoc) {
    const m = (cachedAdminData?.medicines || []).find(item => String(item.ma_thuoc) === String(maThuoc));
    if (m) fillMedForm(m);
}

function fillMedForm(m) {
    document.getElementById("med-id").value = m.ma_thuoc;
    document.getElementById("med-name").value = m.ten_thuoc || "";
    document.getElementById("med-active").value = m.hoat_chat || "";
    document.getElementById("med-unit").value = m.don_vi_tinh || "";
    document.getElementById("med-price").value = m.don_gia_thuoc || 0;
    document.getElementById("med-stock").value = m.so_luong_ton_kho || 0;
}

function resetMedForm() {
    document.getElementById("admin-med-form").reset();
    document.getElementById("med-id").value = "";
}

async function submitSaveMedicine(event) {
    event.preventDefault();
    const payload = {
        ma_thuoc: document.getElementById("med-id").value.trim() || null,
        ten_thuoc: document.getElementById("med-name").value.trim(),
        hoat_chat: document.getElementById("med-active").value.trim(),
        don_vi_tinh: document.getElementById("med-unit").value.trim(),
        don_gia_thuoc: document.getElementById("med-price").value,
        so_luong_ton_kho: document.getElementById("med-stock").value
    };
    const res = await fetch(`${ADMIN_API_BASE}/save-medicine`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    alert(data.message);
    resetMedForm();
    await loadAdminOverviewData();
}

async function deleteMedicine(id) {
    if (!confirm(`Bạn có chắc chắn muốn xóa thuốc #${id} khỏi kho MySQL?`)) return;
    const res = await fetch(`${ADMIN_API_BASE}/delete-medicine/${id}`, {
        method: "DELETE",
        headers: { "Accept": "application/json" }
    });
    const data = await res.json();
    alert(data.message || "Đã xóa thuốc!");
    await loadAdminOverviewData();
}

function editClsServiceById(maDv) {
    const c = (cachedAdminData?.cls_services || []).find(item => String(item.ma_dich_vu_cls) === String(maDv));
    if (c) fillClsServiceForm(c);
}

function fillClsServiceForm(c) {
    document.getElementById("cls-srv-id").value = c.ma_dich_vu_cls;
    document.getElementById("cls-srv-name").value = c.ten_dich_vu_cls || "";
    document.getElementById("cls-srv-price").value = c.don_gia_cls || 0;
}

function resetClsServiceForm() {
    document.getElementById("admin-cls-form").reset();
    document.getElementById("cls-srv-id").value = "";
}

async function submitSaveClsService(event) {
    event.preventDefault();
    const payload = {
        ma_dich_vu_cls: document.getElementById("cls-srv-id").value.trim() || null,
        ten_dich_vu_cls: document.getElementById("cls-srv-name").value.trim(),
        don_gia_cls: document.getElementById("cls-srv-price").value
    };
    const res = await fetch(`${ADMIN_API_BASE}/save-cls-service`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload)
    });
    const data = await res.json();
    alert(data.message);
    resetClsServiceForm();
    await loadAdminOverviewData();
}

async function deleteClsService(id) {
    if (!confirm(`Bạn có chắc chắn muốn xóa dịch vụ Cận lâm sàng #${id} khỏi MySQL?`)) return;
    const res = await fetch(`${ADMIN_API_BASE}/delete-cls-service/${id}`, {
        method: "DELETE",
        headers: { "Accept": "application/json" }
    });
    const data = await res.json();
    alert(data.message || "Đã xóa dịch vụ CLS!");
    await loadAdminOverviewData();
}

// =========================================================================
// 6. PHÂN QUYỀN DỊCH VỤ CLS & THUỐC THEO CHUYÊN KHOA (KHOA_DICH_VU_CLS, KHOA_THUOC)
// =========================================================================
function syncDeptMappingSelectionFromCache() {
    if (!cachedAdminData || !activeMappingMaKhoa) return;
    mappingSelectedClsSet = new Set(
        (cachedAdminData.khoa_cls_mappings || [])
            .filter(m => String(m.ma_khoa) === String(activeMappingMaKhoa))
            .map(m => String(m.ma_dich_vu_cls))
    );
    mappingSelectedMedSet = new Set(
        (cachedAdminData.khoa_thuoc_mappings || [])
            .filter(m => String(m.ma_khoa) === String(activeMappingMaKhoa))
            .map(m => String(m.ma_thuoc))
    );
    mappingDirtyCls = false;
    mappingDirtyMed = false;
}

function openDeptMappingFor(maKhoa) {
    activeMappingMaKhoa = maKhoa;
    syncDeptMappingSelectionFromCache();
    switchAdminSection("dept-mapping");
}

function renderDeptMappingSection() {
    if (!cachedAdminData) return;
    renderDeptMappingSidebar();
    updateDeptMappingHeader();
    renderDeptMappingItemsGrid();
}

function renderDeptMappingSidebar() {
    if (!cachedAdminData) return;
    const container = document.getElementById("dm-dept-list");
    if (!container) return;

    const q = normalizeAdminSearchText(document.getElementById("dm-dept-search")?.value || "");
    const depts = (cachedAdminData.departments || []).filter(d => {
        if (!q) return true;
        return normalizeAdminSearchText(`${d.ma_khoa} ${d.ten_khoa}`).includes(q);
    });

    if (depts.length === 0) {
        container.innerHTML = `<div class="p-4 text-center text-xs text-slate-400">Không tìm thấy chuyên khoa phù hợp.</div>`;
        return;
    }

    container.innerHTML = depts.map(d => {
        const isActive = String(d.ma_khoa) === String(activeMappingMaKhoa);
        const clsCount = isActive
            ? mappingSelectedClsSet.size
            : (cachedAdminData.khoa_cls_mappings || []).filter(m => String(m.ma_khoa) === String(d.ma_khoa)).length;
        const medCount = isActive
            ? mappingSelectedMedSet.size
            : (cachedAdminData.khoa_thuoc_mappings || []).filter(m => String(m.ma_khoa) === String(d.ma_khoa)).length;

        return `
            <button type="button" onclick="selectMappingDepartment('${escapeAdminHtml(d.ma_khoa)}')"
                    class="w-full p-3 rounded-xl border text-left transition flex flex-col gap-1.5 ${
                        isActive
                            ? "bg-teal-600 text-white border-teal-700 shadow-xs"
                            : "bg-slate-50/70 hover:bg-teal-50 text-slate-800 border-slate-200"
                    }">
                <div class="flex items-center justify-between gap-2">
                    <span class="font-bold text-xs truncate">${escapeAdminHtml(d.ten_khoa)}</span>
                    <span class="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                        isActive ? "bg-white/20 text-white" : "bg-white text-slate-600 border border-slate-200"
                    }">${escapeAdminHtml(d.ma_khoa)}</span>
                </div>
                <div class="flex items-center gap-2 text-[10.5px] font-semibold">
                    <span class="px-2 py-0.5 rounded-full ${isActive ? "bg-white/20 text-white" : "bg-indigo-50 text-indigo-700"}">
                        🔬 ${clsCount} CLS
                    </span>
                    <span class="px-2 py-0.5 rounded-full ${isActive ? "bg-white/20 text-white" : "bg-emerald-50 text-emerald-700"}">
                        💊 ${medCount} Thuốc
                    </span>
                </div>
            </button>
        `;
    }).join("");
}

function selectMappingDepartment(maKhoa) {
    activeMappingMaKhoa = maKhoa;
    const itemSearch = document.getElementById("dm-item-search");
    if (itemSearch) itemSearch.value = "";
    syncDeptMappingSelectionFromCache();
    renderDeptMappingSection();
}

function switchMappingSubTab(tabName) {
    activeMappingSubTab = tabName;
    const itemSearch = document.getElementById("dm-item-search");
    if (itemSearch) itemSearch.value = "";
    updateDeptMappingHeader();
    renderDeptMappingItemsGrid();
}

function updateDeptMappingHeader() {
    if (!cachedAdminData) return;
    const dept = (cachedAdminData.departments || []).find(d => String(d.ma_khoa) === String(activeMappingMaKhoa));

    const codeEl = document.getElementById("dm-selected-dept-code");
    const nameEl = document.getElementById("dm-selected-dept-name");
    const tabClsBtn = document.getElementById("dm-tab-cls");
    const tabMedBtn = document.getElementById("dm-tab-med");
    const clsCountEl = document.getElementById("dm-count-cls-tab");
    const medCountEl = document.getElementById("dm-count-med-tab");
    const saveLabelEl = document.getElementById("dm-btn-save-label");
    const hintEl = document.getElementById("dm-dirty-hint");

    if (codeEl && dept) codeEl.textContent = `MÃ KHOA: #${dept.ma_khoa}`;
    if (nameEl && dept) nameEl.textContent = dept.ten_khoa;
    if (clsCountEl) clsCountEl.textContent = mappingSelectedClsSet.size;
    if (medCountEl) medCountEl.textContent = mappingSelectedMedSet.size;

    if (activeMappingSubTab === "CLS") {
        if (tabClsBtn) tabClsBtn.className = "px-3.5 py-1.5 rounded-lg font-bold bg-teal-600 text-white flex items-center gap-1.5 transition";
        if (clsCountEl) clsCountEl.className = "px-1.5 py-0.2 rounded-full bg-white/25 text-white text-[10px]";
        if (tabMedBtn) tabMedBtn.className = "px-3.5 py-1.5 rounded-lg font-bold text-slate-600 hover:text-teal-700 flex items-center gap-1.5 transition";
        if (medCountEl) medCountEl.className = "px-1.5 py-0.2 rounded-full bg-slate-200 text-slate-700 text-[10px]";
        if (saveLabelEl) saveLabelEl.textContent = `Lưu phân quyền Cận lâm sàng (${mappingSelectedClsSet.size})`;
    } else {
        if (tabMedBtn) tabMedBtn.className = "px-3.5 py-1.5 rounded-lg font-bold bg-teal-600 text-white flex items-center gap-1.5 transition";
        if (medCountEl) medCountEl.className = "px-1.5 py-0.2 rounded-full bg-white/25 text-white text-[10px]";
        if (tabClsBtn) tabClsBtn.className = "px-3.5 py-1.5 rounded-lg font-bold text-slate-600 hover:text-teal-700 flex items-center gap-1.5 transition";
        if (clsCountEl) clsCountEl.className = "px-1.5 py-0.2 rounded-full bg-slate-200 text-slate-700 text-[10px]";
        if (saveLabelEl) saveLabelEl.textContent = `Lưu phân quyền Thuốc (${mappingSelectedMedSet.size})`;
    }

    const dirty = activeMappingSubTab === "CLS" ? mappingDirtyCls : mappingDirtyMed;
    if (hintEl) {
        hintEl.className = dirty ? "text-xs font-bold text-amber-700" : "text-xs font-semibold text-slate-500";
        hintEl.textContent = dirty
            ? "● Bạn có thay đổi chưa lưu. Nhấn nút Lưu để cập nhật vào MySQL!"
            : "Thay đổi sẽ áp dụng ngay trên trang Bác sĩ sau khi bấm Lưu.";
    }
}

function getFilteredMappingItems() {
    if (!cachedAdminData) return [];
    const q = normalizeAdminSearchText(document.getElementById("dm-item-search")?.value || "");

    if (activeMappingSubTab === "CLS") {
        return (cachedAdminData.cls_services || []).filter(c => {
            if (!q) return true;
            return normalizeAdminSearchText(`${c.ma_dich_vu_cls} ${c.ten_dich_vu_cls} ${c.so_phong || ""}`).includes(q);
        });
    }
    return (cachedAdminData.medicines || []).filter(m => {
        if (!q) return true;
        return normalizeAdminSearchText(`${m.ma_thuoc} ${m.ten_thuoc} ${m.hoat_chat || ""}`).includes(q);
    });
}

function renderDeptMappingItemsGrid() {
    const grid = document.getElementById("dm-items-grid");
    if (!grid || !cachedAdminData) return;

    const items = getFilteredMappingItems();
    if (items.length === 0) {
        grid.innerHTML = `<div class="sm:col-span-2 p-8 text-center text-xs text-slate-400 bg-slate-50 rounded-xl border border-slate-200">Không tìm thấy mục nào phù hợp.</div>`;
        return;
    }

    if (activeMappingSubTab === "CLS") {
        grid.innerHTML = items.map(c => {
            const checked = mappingSelectedClsSet.has(String(c.ma_dich_vu_cls));
            return `
                <label class="p-3 rounded-xl border cursor-pointer transition flex items-start gap-2.5 ${
                    checked
                        ? "bg-indigo-50/70 border-indigo-400 ring-1 ring-indigo-300"
                        : "bg-slate-50/50 border-slate-200 hover:border-teal-400"
                }">
                    <input type="checkbox" ${checked ? "checked" : ""}
                           onchange="toggleMappingItem('${escapeAdminHtml(c.ma_dich_vu_cls)}', this.checked)"
                           class="mt-0.5 rounded text-teal-600 focus:ring-0"/>
                    <div class="min-w-0 flex-1 text-xs">
                        <div class="font-bold text-slate-900 leading-snug">${escapeAdminHtml(c.ten_dich_vu_cls)}</div>
                        <div class="text-[11px] text-slate-500 mt-1 flex flex-wrap items-center gap-x-2">
                            <span class="font-mono font-bold text-indigo-700">#${escapeAdminHtml(c.ma_dich_vu_cls)}</span>
                            <span>• Phòng ${escapeAdminHtml(c.so_phong || "P201")}</span>
                            <span>• <b class="text-teal-700">${Number(c.don_gia_cls || 0).toLocaleString("vi-VN")}đ</b></span>
                        </div>
                    </div>
                </label>
            `;
        }).join("");
    } else {
        grid.innerHTML = items.map(m => {
            const checked = mappingSelectedMedSet.has(String(m.ma_thuoc));
            return `
                <label class="p-3 rounded-xl border cursor-pointer transition flex items-start gap-2.5 ${
                    checked
                        ? "bg-emerald-50/70 border-emerald-400 ring-1 ring-emerald-300"
                        : "bg-slate-50/50 border-slate-200 hover:border-teal-400"
                }">
                    <input type="checkbox" ${checked ? "checked" : ""}
                           onchange="toggleMappingItem('${escapeAdminHtml(m.ma_thuoc)}', this.checked)"
                           class="mt-0.5 rounded text-teal-600 focus:ring-0"/>
                    <div class="min-w-0 flex-1 text-xs">
                        <div class="font-bold text-slate-900 leading-snug">${escapeAdminHtml(m.ten_thuoc)}</div>
                        <div class="text-[10.5px] text-slate-500 truncate">${escapeAdminHtml(m.hoat_chat || "")}</div>
                        <div class="text-[11px] text-slate-600 mt-1 flex flex-wrap items-center gap-x-2">
                            <span class="font-mono font-bold text-emerald-700">#${escapeAdminHtml(m.ma_thuoc)}</span>
                            <span>• ${escapeAdminHtml(m.don_vi_tinh || "")}</span>
                            <span>• <b class="text-teal-700">${Number(m.don_gia_thuoc || 0).toLocaleString("vi-VN")}đ</b></span>
                            <span>• Tồn: <b>${m.so_luong_ton_kho ?? 0}</b></span>
                        </div>
                    </div>
                </label>
            `;
        }).join("");
    }
}

function toggleMappingItem(itemId, isChecked) {
    const key = String(itemId);
    if (activeMappingSubTab === "CLS") {
        if (isChecked) mappingSelectedClsSet.add(key);
        else mappingSelectedClsSet.delete(key);
        mappingDirtyCls = true;
    } else {
        if (isChecked) mappingSelectedMedSet.add(key);
        else mappingSelectedMedSet.delete(key);
        mappingDirtyMed = true;
    }
    renderDeptMappingSection();
}

function toggleAllVisibleMappingItems(shouldCheck) {
    const visibleItems = getFilteredMappingItems();
    if (activeMappingSubTab === "CLS") {
        visibleItems.forEach(c => {
            if (shouldCheck) mappingSelectedClsSet.add(String(c.ma_dich_vu_cls));
            else mappingSelectedClsSet.delete(String(c.ma_dich_vu_cls));
        });
        mappingDirtyCls = true;
    } else {
        visibleItems.forEach(m => {
            if (shouldCheck) mappingSelectedMedSet.add(String(m.ma_thuoc));
            else mappingSelectedMedSet.delete(String(m.ma_thuoc));
        });
        mappingDirtyMed = true;
    }
    renderDeptMappingSection();
}

async function saveActiveDepartmentMapping() {
    if (!activeMappingMaKhoa) return;
    const btn = document.getElementById("dm-btn-save");
    if (btn) btn.disabled = true;

    try {
        const isCls = activeMappingSubTab === "CLS";
        const endpoint = isCls
            ? `${ADMIN_API_BASE}/department-cls/save`
            : `${ADMIN_API_BASE}/department-medicines/save`;

        const payload = isCls
            ? { ma_khoa: activeMappingMaKhoa, cls_ids: Array.from(mappingSelectedClsSet) }
            : { ma_khoa: activeMappingMaKhoa, medicine_ids: Array.from(mappingSelectedMedSet) };

        const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success") {
            alert("⚠️ " + (data.message || "Không thể lưu phân quyền!"));
            return;
        }

        alert("✅ " + data.message);
        await loadAdminOverviewData();
    } catch (e) {
        alert("⚠️ Lỗi kết nối Server Laravel khi lưu phân quyền!");
    } finally {
        if (btn) btn.disabled = false;
    }
}

// =========================================================================
// 7. GIÁM SÁT HỒ SƠ BỆNH ÁN & VIỆN PHÍ (TÌM KIẾM, LỌC NGÀY/THÁNG, PHÂN TRANG & XEM CHI TIẾT)
// =========================================================================
function populateAdminRecordsFilterOptions() {
    if (!cachedAdminData) return;

    const deptSel = document.getElementById("admin-rec-dept-filter");
    if (deptSel) {
        const prevVal = deptSel.value || "ALL";
        const depts = cachedAdminData.departments || [];
        deptSel.innerHTML = `<option value="ALL">-- Tất cả chuyên khoa --</option>` +
            depts.map(d => `<option value="${escapeAdminHtml(d.ma_khoa)}">${escapeAdminHtml(d.ten_khoa)}</option>`).join("");
        if (prevVal !== "ALL" && depts.some(d => String(d.ma_khoa) === String(prevVal))) {
            deptSel.value = prevVal;
        }
    }

    const yearSel = document.getElementById("admin-rec-year-val");
    if (yearSel) {
        const prevYear = yearSel.value;
        const years = new Set([new Date().getFullYear()]);
        (cachedAdminData.records || []).forEach(r => {
            const y = Number(extractAdminRecordDateYmd(r).substring(0, 4));
            if (y >= 2020 && y <= 2100) years.add(y);
        });
        const sortedYears = Array.from(years).sort((a, b) => b - a);
        yearSel.innerHTML = sortedYears.map(y => `<option value="${y}">Năm ${y}</option>`).join("");
        if (prevYear && sortedYears.includes(Number(prevYear))) {
            yearSel.value = prevYear;
        }
    }
}

function getActiveAdminRecordsPeriodFilter() {
    const type = document.getElementById("admin-rec-period-type")?.value || "ALL";
    const todayYmd = formatYmdDate(new Date());

    if (type === "DAY") {
        const dayVal = document.getElementById("admin-rec-day-val")?.value || todayYmd;
        return {
            type: "DAY",
            day: dayVal,
            label: `Theo ngày (${formatDmyFromYmdAdmin(dayVal)})`
        };
    }

    if (type === "WEEK") {
        const weekDate = document.getElementById("admin-rec-week-date")?.value || todayYmd;
        const range = getWeekRangeFromYmdAdmin(weekDate);
        return {
            type: "WEEK",
            start: range.start,
            end: range.end,
            label: `Theo tuần (${formatDmyFromYmdAdmin(range.start)} – ${formatDmyFromYmdAdmin(range.end)})`
        };
    }

    if (type === "MONTH") {
        const monthVal = document.getElementById("admin-rec-month-val")?.value || todayYmd.substring(0, 7);
        const [y, m] = monthVal.split("-");
        return {
            type: "MONTH",
            month: monthVal,
            label: `Theo tháng (Tháng ${m}/${y})`
        };
    }

    if (type === "YEAR") {
        const yearVal = document.getElementById("admin-rec-year-val")?.value || todayYmd.substring(0, 4);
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

function isYmdInAdminPeriod(ymd, period) {
    if (!period || period.type === "ALL") return true;
    if (!ymd || ymd.length < 10) return false;
    if (period.type === "DAY") return ymd === period.day;
    if (period.type === "WEEK") return ymd >= period.start && ymd <= period.end;
    if (period.type === "MONTH") return ymd.substring(0, 7) === period.month;
    if (period.type === "YEAR") return ymd.substring(0, 4) === String(period.year);
    return true;
}

function onAdminRecordsPeriodTypeChange() {
    const type = document.getElementById("admin-rec-period-type")?.value || "ALL";
    document.getElementById("admin-rec-day-wrap")?.classList.toggle("hidden", type !== "DAY");
    document.getElementById("admin-rec-week-wrap")?.classList.toggle("hidden", type !== "WEEK");
    document.getElementById("admin-rec-month-wrap")?.classList.toggle("hidden", type !== "MONTH");
    document.getElementById("admin-rec-year-wrap")?.classList.toggle("hidden", type !== "YEAR");
    renderAllRecordsTable(true);
}

function clearAdminRecordsFilters() {
    const kwEl = document.getElementById("admin-rec-search");
    const deptEl = document.getElementById("admin-rec-dept-filter");
    const statusEl = document.getElementById("admin-rec-status-filter");
    const pTypeEl = document.getElementById("admin-rec-period-type");

    if (kwEl) kwEl.value = "";
    if (deptEl) deptEl.value = "ALL";
    if (statusEl) statusEl.value = "ALL";
    if (pTypeEl) pTypeEl.value = "ALL";

    onAdminRecordsPeriodTypeChange();
}

function goToAdminRecordsPage(page) {
    adminRecordsCurrentPage = Math.max(1, page);
    renderAllRecordsTable(false);
}

function renderAdminRecordsPagination(totalItems, currentPage, pageSize) {
    const pagerEl = document.getElementById("admin-records-pagination");
    if (!pagerEl) return;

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
            <button type="button" onclick="goToAdminRecordsPage(${p})"
                    class="min-w-[32px] h-8 px-2.5 rounded-lg text-xs font-bold transition ${
                        isActive
                            ? "bg-teal-600 text-white shadow-2xs"
                            : "bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 border border-slate-200"
                    }">
                ${p}
            </button>
        `;
    }).join("");

    pagerEl.className = "px-4 py-3 border-t border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3 text-xs";
    pagerEl.innerHTML = `
        <div class="text-slate-500 font-semibold">
            Hiển thị <b class="text-slate-800">${startItem}–${endItem}</b> / <b class="text-slate-800">${totalItems}</b> hồ sơ bệnh án (Trang ${safePage}/${totalPages})
        </div>
        ${totalPages > 1 ? `
            <div class="flex items-center gap-1.5">
                <button type="button" onclick="goToAdminRecordsPage(${safePage - 1})" ${safePage <= 1 ? "disabled" : ""}
                        class="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition">
                    Trang trước
                </button>
                ${pageBtnsHtml}
                <button type="button" onclick="goToAdminRecordsPage(${safePage + 1})" ${safePage >= totalPages ? "disabled" : ""}
                        class="h-8 px-3 rounded-lg border border-slate-200 bg-white hover:bg-teal-50 text-slate-700 hover:text-teal-700 font-bold text-xs disabled:opacity-45 disabled:cursor-not-allowed transition">
                    Trang sau
                </button>
            </div>
        ` : ""}
    `;
}

function getAdminRecordStatusBadge(status) {
    const map = {
        HoanTat: { text: "HoanTat", cls: "bg-emerald-100 text-emerald-800" },
        ChoKhamBS: { text: "ChoKhamBS", cls: "bg-teal-100 text-teal-800" },
        ChoBSKham: { text: "ChoBSKham", cls: "bg-teal-100 text-teal-800" },
        ChoBSDocCLS: { text: "ChoBSDocCLS", cls: "bg-purple-100 text-purple-800" },
        ChoLamCLS: { text: "ChoLamCLS", cls: "bg-indigo-100 text-indigo-800" },
        ChoThuTienCLS: { text: "ChoThuTienCLS", cls: "bg-amber-100 text-amber-800" },
        ChoSinhHieu: { text: "ChoSinhHieu", cls: "bg-slate-100 text-slate-700" }
    };
    return map[status] || { text: status || "-", cls: "bg-teal-50 text-teal-800" };
}

function renderAllRecordsTable(resetOrRecords = true) {
    const tbody = document.getElementById("admin-all-records-tbody");
    if (!tbody) return;

    const allRecords = Array.isArray(resetOrRecords)
        ? resetOrRecords
        : ((cachedAdminData && cachedAdminData.records) || []);

    const shouldReset = typeof resetOrRecords === "boolean" ? resetOrRecords : false;
    if (shouldReset) adminRecordsCurrentPage = 1;

    const period = getActiveAdminRecordsPeriodFilter();
    const keyword = normalizeAdminSearchText(document.getElementById("admin-rec-search")?.value || "");
    const deptFilter = document.getElementById("admin-rec-dept-filter")?.value || "ALL";
    const statusFilter = document.getElementById("admin-rec-status-filter")?.value || "ALL";

    const periodBadge = document.getElementById("admin-rec-period-badge");
    if (periodBadge) {
        periodBadge.textContent = `Kỳ đang xem: ${period.label}`;
    }

    const filtered = allRecords.filter(r => {
        if (!isYmdInAdminPeriod(extractAdminRecordDateYmd(r), period)) return false;

        if (deptFilter !== "ALL") {
            const matchByCode = r.ma_khoa && String(r.ma_khoa) === String(deptFilter);
            const deptObj = (cachedAdminData?.departments || []).find(d => String(d.ma_khoa) === String(deptFilter));
            const matchByName = deptObj && r.ten_khoa && r.ten_khoa.trim() === deptObj.ten_khoa.trim();
            if (!matchByCode && !matchByName) return false;
        }

        if (statusFilter !== "ALL") {
            if (statusFilter === "ChoKhamBS") {
                if (!["ChoKhamBS", "ChoBSKham"].includes(r.trang_thai_hang_doi)) return false;
            } else if (r.trang_thai_hang_doi !== statusFilter) {
                return false;
            }
        }

        if (keyword) {
            const hay = normalizeAdminSearchText([
                r.ma_ho_so_kham,
                r.ma_benh_nhan,
                r.ten_benh_nhan,
                r.vneid,
                r.so_dien_thoai,
                r.so_the_bhyt,
                r.ket_luan_chan_doan,
                r.trieu_chung_lam_sang,
                r.ten_bac_si,
                r.ten_khoa,
                r.so_phong,
                r.ma_hoa_don
            ].join(" "));
            if (!hay.includes(keyword)) return false;
        }

        return true;
    });

    const countBadge = document.getElementById("admin-records-count-badge");
    if (countBadge) {
        const isFiltered = Boolean(keyword || deptFilter !== "ALL" || statusFilter !== "ALL" || period.type !== "ALL");
        countBadge.textContent = isFiltered
            ? `Tìm thấy ${filtered.length} / ${allRecords.length} hồ sơ`
            : `${allRecords.length} hồ sơ bệnh án`;
    }

    if (filtered.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="p-8 text-center text-slate-400">
                    Không tìm thấy hồ sơ bệnh án nào khớp với điều kiện tìm kiếm và thời gian đang chọn.
                </td>
            </tr>
        `;
        renderAdminRecordsPagination(0, 1, ADMIN_RECORDS_PAGE_SIZE);
        return;
    }

    const totalPages = Math.max(1, Math.ceil(filtered.length / ADMIN_RECORDS_PAGE_SIZE));
    if (adminRecordsCurrentPage > totalPages) adminRecordsCurrentPage = totalPages;
    const startIdx = (adminRecordsCurrentPage - 1) * ADMIN_RECORDS_PAGE_SIZE;
    const pageRows = filtered.slice(startIdx, startIdx + ADMIN_RECORDS_PAGE_SIZE);

    tbody.innerHTML = pageRows.map(r => {
        const st = getAdminRecordStatusBadge(r.trang_thai_hang_doi);
        return `
            <tr class="hover:bg-slate-50 transition">
                <td class="p-3.5 font-bold text-primary">
                    Hồ sơ #${escapeAdminHtml(r.ma_ho_so_kham)}<br/>
                    <span class="text-[11px] text-slate-400 font-normal">STT #${r.so_thu_tu_kham} • ${escapeAdminHtml(r.thoi_gian_tiep_nhan || "")}</span>
                </td>
                <td class="p-3.5 font-bold text-slate-900">
                    ${escapeAdminHtml(r.ten_benh_nhan || "-")} (Mã BN: #${escapeAdminHtml(r.ma_benh_nhan)})<br/>
                    <span class="text-[11px] text-indigo-700 font-semibold">CCCD/VNeID: ${escapeAdminHtml(r.vneid || "-")} • BHYT: ${escapeAdminHtml(r.so_the_bhyt || "Không có")}</span>
                    ${r.so_dien_thoai ? `<br/><span class="text-[10.5px] text-slate-500 font-normal">SĐT: ${escapeAdminHtml(r.so_dien_thoai)}</span>` : ""}
                </td>
                <td class="p-3.5 font-semibold">
                    Phòng ${escapeAdminHtml(r.so_phong || "-")}<br/>
                    <span class="text-[11px] text-slate-500">${escapeAdminHtml(r.ten_khoa || "")}</span>
                    ${r.ten_bac_si ? `<br/><span class="text-[10.5px] text-sky-800 font-bold">${escapeAdminHtml(r.ten_bac_si)}</span>` : ""}
                </td>
                <td class="p-3.5 max-w-xs">${escapeAdminHtml(r.ket_luan_chan_doan || r.trieu_chung_lam_sang || "-")}</td>
                <td class="p-3.5">
                    <span class="px-2.5 py-1 rounded-full font-bold text-[11px] inline-block whitespace-nowrap ${st.cls}">
                        ${escapeAdminHtml(st.text)}
                    </span>
                </td>
                <td class="p-3.5">
                    ${r.ma_hoa_don
                        ? `<span class="font-bold text-emerald-700">HĐ #${escapeAdminHtml(r.ma_hoa_don)}: ${Number(r.tong_tien_goc || 0).toLocaleString("vi-VN")}đ (${escapeAdminHtml(r.phuong_thuc_thanh_toan || "VietQR")})</span><br/>
                           <span class="text-[11px] text-slate-500">BHYT: ${Number(r.tien_bhyt_chi_tra || 0).toLocaleString("vi-VN")}đ | BN: ${Number(r.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}đ</span><br/>
                           <span class="text-[10px] text-primary font-semibold">STK Viện: ${escapeAdminHtml(r.stk_benh_vien || "-")}</span>`
                        : `<span class="text-slate-400 italic">Chưa lập hóa đơn</span>`}
                </td>
                <td class="p-3.5 text-right whitespace-nowrap">
                    <button type="button" onclick="openAdminRecordDetailModal('${escapeAdminHtml(r.ma_ho_so_kham)}')"
                            class="px-3 py-1.5 rounded-lg bg-sky-50 hover:bg-teal-600 text-sky-800 hover:text-white border border-sky-200 font-bold text-xs inline-flex items-center gap-1 transition">
                        <span class="material-symbols-outlined text-sm">visibility</span>
                        <span>Xem chi tiết</span>
                    </button>
                </td>
            </tr>
        `;
    }).join("");

    renderAdminRecordsPagination(filtered.length, adminRecordsCurrentPage, ADMIN_RECORDS_PAGE_SIZE);
}

async function openAdminRecordDetailModal(maHoSoKham) {
    const modal = document.getElementById("admin-record-detail-modal");
    const titleEl = document.getElementById("ardm-title");
    const subEl = document.getElementById("ardm-subtitle");
    const bodyEl = document.getElementById("ardm-body");
    const pdfBtn = document.getElementById("ardm-btn-pdf");
    if (!modal || !bodyEl) return;

    currentAdminViewedRecord = null;
    if (titleEl) titleEl.textContent = `Hồ Sơ Bệnh Án #${maHoSoKham}`;
    if (subEl) subEl.textContent = "Đang tải chi tiết bệnh án từ MySQL...";
    if (pdfBtn) pdfBtn.disabled = true;
    bodyEl.innerHTML = `
        <div class="p-10 text-center text-slate-500 font-semibold">
            Đang tải dữ liệu sinh hiệu, kết quả Cận lâm sàng, đơn thuốc và hóa đơn...
        </div>
    `;

    modal.classList.remove("hidden");

    try {
        const res = await fetch(`${ADMIN_API_BASE}/records/${encodeURIComponent(maHoSoKham)}`, {
            headers: { "Accept": "application/json" }
        });
        const data = await res.json();
        if (!res.ok || data.status !== "success" || !data.record) {
            bodyEl.innerHTML = `
                <div class="p-6 text-center rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-bold">
                    ${escapeAdminHtml(data.message || "Không thể tải chi tiết hồ sơ bệnh án!")}
                </div>
            `;
            return;
        }

        const rec = data.record;
        currentAdminViewedRecord = rec;
        if (pdfBtn) pdfBtn.disabled = false;

        if (titleEl) titleEl.textContent = `Hồ Sơ Bệnh Án #${rec.ma_ho_so_kham} (STT #${rec.so_thu_tu_kham || 1})`;
        if (subEl) {
            subEl.textContent = `Bệnh nhân: ${rec.ten_benh_nhan || "-"} • Phòng ${rec.so_phong || "-"} (${rec.ten_khoa || ""}) • BS: ${rec.ten_bac_si || "-"}`;
        }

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
                        <div class="flex flex-wrap items-center justify-between gap-2">
                            <span class="font-bold text-indigo-900">${escapeAdminHtml(c.ten_dich_vu_cls)} (#${escapeAdminHtml(c.ma_chi_dinh_cls)}) • Phòng ${escapeAdminHtml(c.phong_cls || "P201")}</span>
                            <div class="flex items-center gap-1.5">
                                <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-bold text-[10px]">${Number(c.don_gia_cls || 0).toLocaleString("vi-VN")}đ</span>
                                <span class="px-2 py-0.5 rounded ${c.trang_thai_thuc_hien === "DaCoKetQua" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"} font-bold text-[10px]">${escapeAdminHtml(c.trang_thai_thuc_hien || "-")}</span>
                            </div>
                        </div>
                        <p class="text-slate-700"><b>Kết quả:</b> ${escapeAdminHtml(c.ket_qua_cls || "Chưa có kết quả")}</p>
                        ${imgs}
                    </div>
                `;
            }).join("");

        const presItems = rec.prescription_items || [];
        const presInfo = rec.prescription;
        const presHtml = presItems.length === 0
            ? `<div class="p-3 rounded-xl bg-white border border-slate-200 text-slate-400 italic">Chưa có đơn thuốc được kê cho hồ sơ này.</div>`
            : `
                ${presInfo ? `
                    <div class="px-3 py-2 rounded-xl bg-teal-50/70 border border-teal-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span>Mã đơn: <b class="text-teal-800">#${escapeAdminHtml(presInfo.ma_don_thuoc)}</b> • Kê lúc: <b>${escapeAdminHtml(presInfo.thoi_gian_ke_don || "-")}</b></span>
                        <span>Trạng thái: <b class="text-emerald-700">${escapeAdminHtml(presInfo.trang_thai_cap_thuoc || "-")}</b>${presInfo.ten_duoc_si ? ` (${escapeAdminHtml(presInfo.ten_duoc_si)})` : ""}</span>
                    </div>
                ` : ""}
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
                                const buyOutside = isAdminMedItemBuyOutside(item);
                                return `
                                    <tr class="${buyOutside ? "bg-amber-50/70" : ""}">
                                        <td class="p-2.5 font-bold text-slate-900">
                                            ${escapeAdminHtml(item.ten_thuoc || item.ma_thuoc)}
                                            ${buyOutside ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">Cần mua ngoài</span>` : ""}
                                            <div class="text-[10px] font-normal text-slate-500">${escapeAdminHtml(item.hoat_chat || "")}</div>
                                        </td>
                                        <td class="p-2.5 text-center font-bold text-teal-700">${item.so_luong} ${escapeAdminHtml(item.don_vi_tinh || "")}</td>
                                        <td class="p-2.5 text-slate-700">${escapeAdminHtml(item.lieu_dung_huong_dan || "-")}</td>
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

        const invoices = rec.invoices || [];
        const invoicesHtml = invoices.length === 0
            ? `<div class="p-3 rounded-xl bg-white border border-slate-200 text-slate-400 italic">Hồ sơ này chưa lập hóa đơn viện phí.</div>`
            : invoices.map(inv => `
                <div class="p-3.5 rounded-xl bg-white border border-slate-200 space-y-2">
                    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                        <div>
                            <span class="font-bold text-teal-800">Hóa đơn #${escapeAdminHtml(inv.ma_hoa_don)}</span>
                            <span class="text-slate-500 ml-1">(${inv.loai_hoa_don === "Dot1_ThuTienCLS" ? "Đợt 1: Thu phí CLS" : "Đợt 2: Phí khám & Thuốc"})</span>
                        </div>
                        <span class="px-2.5 py-0.5 rounded-full font-bold text-[10.5px] ${inv.trang_thai_thu === "DaThu" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
                            ${inv.trang_thai_thu === "DaThu" ? `Đã thu (${escapeAdminHtml(inv.phuong_thuc_thanh_toan || "VietQR")})` : "Chưa thu"}
                        </span>
                    </div>
                    <div class="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50 p-2.5 rounded-lg">
                        <span>Tổng gốc: <b>${Number(inv.tong_tien_goc || 0).toLocaleString("vi-VN")}đ</b></span>
                        <span class="text-teal-700 font-bold">BHYT chi trả: ${Number(inv.tien_bhyt_chi_tra || 0).toLocaleString("vi-VN")}đ</span>
                        <span class="text-rose-600 font-extrabold">BN trả: ${Number(inv.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}đ</span>
                        <span class="text-slate-500">Thời gian thu: <b>${escapeAdminHtml(inv.thoi_gian_thu || "-")}</b></span>
                    </div>
                </div>
            `).join("");

        bodyEl.innerHTML = `
            <div class="p-4 rounded-xl bg-white border border-slate-200 space-y-2">
                <h4 class="font-heading font-bold text-sm text-teal-900 border-b border-slate-100 pb-2">1. Thông Tin Hành Chính & Khám Bệnh</h4>
                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div><span class="text-slate-500">Họ tên:</span> <b class="text-slate-900 uppercase">${escapeAdminHtml(rec.ten_benh_nhan || "-")}</b></div>
                    <div><span class="text-slate-500">Mã BN:</span> <b class="text-teal-700">#${escapeAdminHtml(rec.ma_benh_nhan || "-")}</b></div>
                    <div><span class="text-slate-500">CCCD/VNeID:</span> <b class="font-mono text-indigo-700">${escapeAdminHtml(rec.vneid || "-")}</b></div>
                    <div><span class="text-slate-500">Ngày sinh / GT:</span> <b>${rec.ngay_sinh ? String(rec.ngay_sinh).substring(0, 10) : "-"} (${escapeAdminHtml(rec.gioi_tinh || "-")})</b></div>
                    <div><span class="text-slate-500">SĐT:</span> <b>${escapeAdminHtml(rec.so_dien_thoai || "-")}</b></div>
                    <div><span class="text-slate-500">Thẻ BHYT:</span> <b class="text-emerald-700">${escapeAdminHtml(rec.so_the_bhyt || "Không có")}</b></div>
                    <div><span class="text-slate-500">Bác sĩ khám:</span> <b class="text-sky-800">${escapeAdminHtml(rec.ten_bac_si || "-")}</b></div>
                    <div><span class="text-slate-500">Tiếp nhận:</span> <b>${escapeAdminHtml(rec.thoi_gian_tiep_nhan || "-")}</b></div>
                    <div><span class="text-slate-500">Trạng thái:</span> <span class="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 font-bold text-[10px]">${escapeAdminHtml(rec.trang_thai_hang_doi || "-")}</span></div>
                    <div class="sm:col-span-3"><span class="text-slate-500">Địa chỉ:</span> <b>${escapeAdminHtml(rec.dia_chi || "Phường Hải Châu, TP. Đà Nẵng")}</b></div>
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
                <p><span class="font-bold text-rose-700">Tiền sử dị ứng / Bệnh nền:</span> ${escapeAdminHtml(rec.tien_su_di_ung_benh_nen || "Không có")}</p>
                <p><span class="font-bold text-slate-700">Triệu chứng lâm sàng:</span> ${escapeAdminHtml(rec.trieu_chung_lam_sang || "-")}</p>
                <p><span class="font-bold text-emerald-800">Kết luận chẩn đoán:</span> <b class="text-emerald-700">${escapeAdminHtml(rec.ket_luan_chan_doan || "Chưa kết luận")}</b></p>
                <p class="whitespace-pre-line"><span class="font-bold text-slate-700">Lời dặn của Bác sĩ:</span> ${escapeAdminHtml(rec.loi_dan_bac_si || "-")}</p>
                <p><span class="font-bold text-slate-700">Ngày hẹn tái khám:</span> ${escapeAdminHtml(rec.ngay_hen_tai_kham || "Không hẹn")}</p>
            </div>

            <div class="space-y-2">
                <h4 class="font-heading font-bold text-sm text-indigo-900">4. Chỉ Định & Kết Quả Cận Lâm Sàng (${clsOrders.length})</h4>
                ${clsHtml}
            </div>

            <div class="space-y-2">
                <h4 class="font-heading font-bold text-sm text-teal-900">5. Đơn Thuốc Điều Trị Ngoại Trú (${presItems.length} loại thuốc)</h4>
                ${presHtml}
            </div>

            <div class="space-y-2">
                <h4 class="font-heading font-bold text-sm text-emerald-900">6. Hóa Đơn Viện Phí Liên Quan (${invoices.length})</h4>
                ${invoicesHtml}
            </div>
        `;
    } catch (e) {
        bodyEl.innerHTML = `
            <div class="p-6 text-center rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-bold">
                Không kết nối được tới Server Laravel để tải chi tiết bệnh án!
            </div>
        `;
    }
}

function closeAdminRecordDetailModal() {
    currentAdminViewedRecord = null;
    document.getElementById("admin-record-detail-modal")?.classList.add("hidden");
}

function printAdminMedicalRecord() {
    const rec = currentAdminViewedRecord;
    if (!rec) return;

    const clsOrders = rec.cls_orders || [];
    const presItems = rec.prescription_items || [];
    const invoices = rec.invoices || [];
    const now = new Date();
    const ngayIn = `Ngày ${String(now.getDate()).padStart(2, "0")} tháng ${String(now.getMonth() + 1).padStart(2, "0")} năm ${now.getFullYear()}`;

    const clsRowsHtml = clsOrders.length === 0
        ? `<tr><td colspan="4" style="padding:7px; border:1px solid #94a3b8; text-align:center; color:#64748b; font-style:italic;">Không có chỉ định Cận lâm sàng</td></tr>`
        : clsOrders.map((c, idx) => `
            <tr>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">${idx + 1}</td>
                <td style="padding:7px; border:1px solid #94a3b8;"><b>${escapeAdminHtml(c.ten_dich_vu_cls)}</b> (#${escapeAdminHtml(c.ma_chi_dinh_cls)})</td>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">Phòng ${escapeAdminHtml(c.phong_cls || "P201")}</td>
                <td style="padding:7px; border:1px solid #94a3b8;">${escapeAdminHtml(c.ket_qua_cls || "Chưa có kết quả")}</td>
            </tr>
        `).join("");

    let tongTienThuoc = 0;
    const presRowsHtml = presItems.length === 0
        ? `<tr><td colspan="5" style="padding:7px; border:1px solid #94a3b8; text-align:center; color:#64748b; font-style:italic;">Không có đơn thuốc</td></tr>`
        : presItems.map((item, idx) => {
            const buyOutside = isAdminMedItemBuyOutside(item);
            const thanhTien = buyOutside ? 0 : (Number(item.so_luong || 0) * Number(item.don_gia_luc_ke || 0));
            tongTienThuoc += thanhTien;
            return `
                <tr style="${buyOutside ? "background:#fffbeb;" : ""}">
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:center;">${idx + 1}</td>
                    <td style="padding:7px; border:1px solid #94a3b8;">
                        <b>${escapeAdminHtml(item.ten_thuoc || item.ma_thuoc)}</b>
                        ${buyOutside ? ` <span style="color:#b45309; font-weight:bold;">(Hết kho - Cần mua ngoài)</span>` : ""}
                    </td>
                    <td style="padding:7px; border:1px solid #94a3b8; text-align:center;"><b>${item.so_luong}</b> ${escapeAdminHtml(item.don_vi_tinh || "")}</td>
                    <td style="padding:7px; border:1px solid #94a3b8;">${escapeAdminHtml(item.lieu_dung_huong_dan || "-")}</td>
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

    const invRowsHtml = invoices.length === 0
        ? `<tr><td colspan="5" style="padding:7px; border:1px solid #94a3b8; text-align:center; color:#64748b; font-style:italic;">Chưa lập hóa đơn viện phí</td></tr>`
        : invoices.map(inv => `
            <tr>
                <td style="padding:7px; border:1px solid #94a3b8; font-weight:bold;">#${escapeAdminHtml(inv.ma_hoa_don)}</td>
                <td style="padding:7px; border:1px solid #94a3b8;">${inv.loai_hoa_don === "Dot1_ThuTienCLS" ? "Đợt 1: Thu phí CLS" : "Đợt 2: Phí khám & Thuốc"}</td>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:right;">${Number(inv.tong_tien_goc || 0).toLocaleString("vi-VN")}đ</td>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:right;">${Number(inv.tien_bhyt_chi_tra || 0).toLocaleString("vi-VN")}đ</td>
                <td style="padding:7px; border:1px solid #94a3b8; text-align:right; font-weight:bold;">${Number(inv.tien_benh_nhan_tra || 0).toLocaleString("vi-VN")}đ (${inv.trang_thai_thu === "DaThu" ? "Đã thu" : "Chưa thu"})</td>
            </tr>
        `).join("");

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
            <title>Ho_So_Benh_An_${rec.ma_ho_so_kham} - TTYT Phường Hải Châu</title>
            <style>
                @page { size: A4 portrait; margin: 14mm; }
                body { margin: 0; padding: 16px; background: #fff; font-family: 'Times New Roman', Times, serif; color: #0f172a; font-size: 12pt; line-height: 1.45; }
                .no-print { font-family: Arial, sans-serif; max-width: 780px; margin: 0 auto 14px; padding: 10px 14px; background: #f0fdfa; border: 1px solid #99f6e4; border-radius: 10px; display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
                .no-print button { padding: 7px 14px; border: 0; border-radius: 8px; background: #0d9488; color: #fff; font-weight: bold; cursor: pointer; }
                @media print { body { padding: 0; } .no-print { display: none !important; } }
            </style>
        </head>
        <body>
            <div class="no-print">
                <span>Chọn máy in đích <b>"Lưu dưới dạng PDF / Save as PDF"</b> để tải file PDF bệnh án.</span>
                <button type="button" onclick="window.print()">Lưu PDF / In ngay</button>
            </div>
            <div style="max-width:780px; margin:0 auto;">
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; margin-bottom:12px;">
                    <tr>
                        <td width="58%" style="vertical-align:top;">
                            <div style="font-size:11pt; font-weight:bold;">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                            <div style="font-size:12pt; font-weight:bold; color:#0f766e;">TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</div>
                            <div style="font-size:10pt; color:#475569;">Địa chỉ: Phường Hải Châu, TP. Đà Nẵng • ĐT: (0236) 3822 292</div>
                        </td>
                        <td width="42%" style="vertical-align:top; text-align:right; font-size:11pt;">
                            <div><b>Mã hồ sơ:</b> #${escapeAdminHtml(rec.ma_ho_so_kham)}</div>
                            <div><b>STT khám:</b> #${escapeAdminHtml(rec.so_thu_tu_kham || 1)}</div>
                            <div><b>Ngày khám:</b> ${escapeAdminHtml(extractAdminRecordDateYmd(rec) || "-")}</div>
                        </td>
                    </tr>
                </table>

                <div style="text-align:center; margin:12px 0 16px;">
                    <div style="font-size:15.5pt; font-weight:bold; text-transform:uppercase;">HỒ SƠ BỆNH ÁN KHÁM CHỮA BỆNH NGOẠI TRÚ</div>
                    <div style="font-size:11pt; font-weight:bold; color:#0f766e; margin-top:3px;">
                        ${escapeAdminHtml(rec.ten_khoa || "Khoa Khám Bệnh")} — Phòng ${escapeAdminHtml(rec.so_phong || "P102")} • Bác sĩ: ${escapeAdminHtml(rec.ten_bac_si || "-")}
                    </div>
                </div>

                <div style="font-weight:bold; border-bottom:1px solid #cbd5e1; margin-bottom:6px;">I. THÔNG TIN HÀNH CHÍNH BỆNH NHÂN</div>
                <table width="100%" cellpadding="4" cellspacing="0" style="border-collapse:collapse; margin-bottom:12px;">
                    <tr>
                        <td width="50%"><b>Họ và tên:</b> <span style="text-transform:uppercase;">${escapeAdminHtml(rec.ten_benh_nhan || "-")}</span></td>
                        <td width="50%"><b>Mã bệnh nhân:</b> #${escapeAdminHtml(rec.ma_benh_nhan || "-")}</td>
                    </tr>
                    <tr>
                        <td><b>Ngày sinh:</b> ${rec.ngay_sinh ? escapeAdminHtml(String(rec.ngay_sinh).substring(0, 10)) : "-"} | <b>Giới tính:</b> ${escapeAdminHtml(rec.gioi_tinh || "-")}</td>
                        <td><b>CCCD / VNeID:</b> ${escapeAdminHtml(rec.vneid || "-")}</td>
                    </tr>
                    <tr>
                        <td><b>Số điện thoại:</b> ${escapeAdminHtml(rec.so_dien_thoai || "-")}</td>
                        <td><b>Số thẻ BHYT:</b> ${escapeAdminHtml(rec.so_the_bhyt || "Không có BHYT")}</td>
                    </tr>
                    <tr>
                        <td colspan="2"><b>Địa chỉ:</b> ${escapeAdminHtml(rec.dia_chi || "Phường Hải Châu, TP. Đà Nẵng")}</td>
                    </tr>
                    <tr>
                        <td colspan="2"><b>Tiền sử dị ứng / Bệnh nền:</b> ${escapeAdminHtml(rec.tien_su_di_ung_benh_nen || "Không có")}</td>
                    </tr>
                </table>

                <div style="font-weight:bold; border-bottom:1px solid #cbd5e1; margin-bottom:6px;">II. CHỈ SỐ SINH HIỆU</div>
                <table width="100%" cellpadding="6" cellspacing="0" style="border-collapse:collapse; text-align:center; margin-bottom:12px; font-size:11pt;">
                    <tr style="background:#f1f5f9; font-weight:bold;">
                        <td style="border:1px solid #94a3b8;">Mạch</td>
                        <td style="border:1px solid #94a3b8;">Nhiệt độ</td>
                        <td style="border:1px solid #94a3b8;">Huyết áp</td>
                        <td style="border:1px solid #94a3b8;">Nhịp thở</td>
                        <td style="border:1px solid #94a3b8;">Cân nặng</td>
                        <td style="border:1px solid #94a3b8;">Chiều cao</td>
                    </tr>
                    <tr>
                        <td style="border:1px solid #94a3b8;"><b>${rec.mach || "--"}</b> l/p</td>
                        <td style="border:1px solid #94a3b8;"><b>${rec.nhiet_do || "--"}</b> °C</td>
                        <td style="border:1px solid #94a3b8;"><b>${rec.huyet_ap || "--"}</b> mmHg</td>
                        <td style="border:1px solid #94a3b8;"><b>${rec.nhip_tho || "--"}</b> l/p</td>
                        <td style="border:1px solid #94a3b8;"><b>${rec.can_nang || "--"}</b> kg</td>
                        <td style="border:1px solid #94a3b8;"><b>${rec.chieu_cao || "--"}</b> cm</td>
                    </tr>
                </table>

                <div style="font-weight:bold; border-bottom:1px solid #cbd5e1; margin-bottom:6px;">III. KHÁM LÂM SÀNG & KẾT LUẬN CHẨN ĐOÁN</div>
                <div style="margin-bottom:12px;">
                    <p style="margin:3px 0;"><b>Triệu chứng lâm sàng:</b> ${escapeAdminHtml(rec.trieu_chung_lam_sang || "-")}</p>
                    <p style="margin:3px 0;"><b>Kết luận chẩn đoán:</b> <b>${escapeAdminHtml(rec.ket_luan_chan_doan || "Chưa kết luận")}</b></p>
                    <p style="margin:3px 0; white-space:pre-line;"><b>Lời dặn của Bác sĩ:</b> ${escapeAdminHtml(rec.loi_dan_bac_si || "-")}</p>
                    <p style="margin:3px 0;"><b>Ngày hẹn tái khám:</b> ${escapeAdminHtml(rec.ngay_hen_tai_kham || "Không hẹn")}</p>
                </div>

                <div style="font-weight:bold; border-bottom:1px solid #cbd5e1; margin-bottom:6px;">IV. CẬN LÂM SÀNG (${clsOrders.length})</div>
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:11pt; margin-bottom:12px;">
                    <thead>
                        <tr style="background:#f1f5f9; font-weight:bold;">
                            <th style="padding:6px; border:1px solid #94a3b8; width:7%;">STT</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:left; width:34%;">Tên dịch vụ</th>
                            <th style="padding:6px; border:1px solid #94a3b8; width:15%;">Phòng</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:left;">Kết quả</th>
                        </tr>
                    </thead>
                    <tbody>${clsRowsHtml}</tbody>
                </table>

                <div style="font-weight:bold; border-bottom:1px solid #cbd5e1; margin-bottom:6px;">V. ĐƠN THUỐC (${presItems.length} loại thuốc)</div>
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:11pt; margin-bottom:12px;">
                    <thead>
                        <tr style="background:#f1f5f9; font-weight:bold;">
                            <th style="padding:6px; border:1px solid #94a3b8; width:7%;">STT</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:left; width:30%;">Tên thuốc</th>
                            <th style="padding:6px; border:1px solid #94a3b8; width:14%;">Số lượng</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:left;">Liều dùng</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:right; width:18%;">Thành tiền</th>
                        </tr>
                    </thead>
                    <tbody>${presRowsHtml}</tbody>
                </table>

                <div style="font-weight:bold; border-bottom:1px solid #cbd5e1; margin-bottom:6px;">VI. HÓA ĐƠN VIỆN PHÍ (${invoices.length})</div>
                <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse; font-size:11pt; margin-bottom:18px;">
                    <thead>
                        <tr style="background:#f1f5f9; font-weight:bold;">
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:left;">Mã HĐ</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:left;">Loại hóa đơn</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:right;">Tổng gốc</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:right;">BHYT trả</th>
                            <th style="padding:6px; border:1px solid #94a3b8; text-align:right;">BN trả</th>
                        </tr>
                    </thead>
                    <tbody>${invRowsHtml}</tbody>
                </table>

                <table width="100%" cellpadding="4" cellspacing="0" style="border-collapse:collapse; font-size:11.5pt;">
                    <tr>
                        <td width="50%" style="text-align:center; vertical-align:top;">
                            <b>BÁC SĨ KHÁM BỆNH</b><br/>
                            <span style="font-size:10pt; font-style:italic;">(Ký, ghi rõ họ tên)</span><br/><br/><br/>
                            <b>${escapeAdminHtml(rec.ten_bac_si || "")}</b>
                        </td>
                        <td width="50%" style="text-align:center; vertical-align:top;">
                            <span style="font-size:10.5pt; font-style:italic;">Đà Nẵng, ${ngayIn}</span><br/>
                            <b>BAN GIÁM ĐỐC / QUẢN TRỊ HỆ THỐNG</b><br/>
                            <span style="font-size:10pt; font-style:italic;">(Ký tên, đóng dấu)</span><br/><br/><br/>
                            <b>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</b>
                        </td>
                    </tr>
                </table>
            </div>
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

// =========================================================================
// 8. THỐNG KÊ CHUYÊN SÂU THEO TUẦN / THÁNG / NĂM / TOÀN BỘ & XUẤT EXCEL / PDF
// =========================================================================
function setAdminStatsMode(mode) {
    adminStatsMode = mode;
    updateAdminStatsFilterUI();
    loadAdminStatistics();
}

function onAdminStatsDatePicked(ymd) {
    if (!ymd) return;
    adminStatsRefDate = ymd;
    if (adminStatsMode === "all") {
        adminStatsMode = "month";
    }
    updateAdminStatsFilterUI();
    loadAdminStatistics();
}

function resetAdminStatsToday() {
    adminStatsRefDate = formatYmdDate(new Date());
    if (adminStatsMode === "all") {
        adminStatsMode = "month";
    }
    updateAdminStatsFilterUI();
    loadAdminStatistics();
}

function shiftAdminStatsPeriod(step) {
    const baseStr = adminStatsRefDate || formatYmdDate(new Date());
    const parts = baseStr.split("-").map(Number);
    const d = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);

    if (adminStatsMode === "week") {
        d.setDate(d.getDate() + step * 7);
    } else if (adminStatsMode === "month") {
        d.setMonth(d.getMonth() + step);
    } else if (adminStatsMode === "year") {
        d.setFullYear(d.getFullYear() + step);
    } else {
        adminStatsMode = "month";
        d.setMonth(d.getMonth() + step);
    }

    adminStatsRefDate = formatYmdDate(d);
    updateAdminStatsFilterUI();
    loadAdminStatistics();
}

function updateAdminStatsFilterUI() {
    const modes = ["week", "month", "year", "all"];
    modes.forEach(m => {
        const btn = document.getElementById(`stat-mode-${m}`);
        if (!btn) return;
        btn.className = m === adminStatsMode
            ? "px-3 py-1.5 rounded-lg bg-teal-600 text-white shadow-xs whitespace-nowrap transition"
            : "px-3 py-1.5 rounded-lg text-slate-600 hover:text-teal-700 whitespace-nowrap transition";
    });

    const dateInput = document.getElementById("stat-ref-date");
    if (dateInput) dateInput.value = adminStatsRefDate || formatYmdDate(new Date());

    const navWrap = document.getElementById("stat-nav-controls");
    if (navWrap) {
        navWrap.classList.toggle("opacity-50", adminStatsMode === "all");
    }
}

async function loadAdminStatistics() {
    if (!adminStatsRefDate) {
        adminStatsRefDate = formatYmdDate(new Date());
    }
    updateAdminStatsFilterUI();
    try {
        const url = `${ADMIN_API_BASE}/statistics?period=${encodeURIComponent(adminStatsMode)}&ref_date=${encodeURIComponent(adminStatsRefDate)}`;
        const res = await fetch(url, { headers: { "Accept": "application/json" } });
        const data = await res.json();
        if (!res.ok || data.status !== "success") return;

        cachedAdminStats = data;
        renderAdminStatisticsDashboard(data);
    } catch (err) {
        console.error("Lỗi tải thống kê Admin:", err);
    }
}

function destroyAdminChart(key) {
    if (adminCharts[key]) {
        adminCharts[key].destroy();
        adminCharts[key] = null;
    }
}

function renderAdminStatisticsDashboard(data) {
    const kpi = data.kpi || {};
    const range = data.range || {};
    const hl = data.highlights || {};
    const methods = data.revenue_by_method || {};
    const methodDetail = data.revenue_by_method_detail || {};
    const srv = data.revenue_by_service || {};
    const paidInvoices = data.paid_invoices || [];
    const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    const earnedTotal = Number(kpi.tong_doanh_thu_da_thu || 0);
    const earnedBhyt  = Number(kpi.doanh_thu_bhyt || 0);
    const earnedBn    = Number(kpi.doanh_thu_benh_nhan || 0);
    const unpaidTotal = Number(kpi.doanh_thu_chua_thu || 0);
    const unpaidHd    = Number(kpi.doanh_thu_chua_thu_hd ?? unpaidTotal);
    const unpaidCls   = Number(kpi.doanh_thu_chua_thu_cls || 0);
    const grandGen    = Number(kpi.tong_phat_sinh ?? (earnedTotal + unpaidTotal));
    const rateVal     = kpi.ty_le_thu_hoi !== undefined
        ? Number(kpi.ty_le_thu_hoi).toFixed(1)
        : (grandGen > 0 ? ((earnedTotal / grandGen) * 100).toFixed(1) : "100.0");
    const avgPerInv   = Number(kpi.doanh_thu_binh_quan_hd ?? (kpi.so_hoa_don_da_thu > 0 ? Math.round(earnedTotal / kpi.so_hoa_don_da_thu) : 0));

    // 6 Thẻ KPI
    setTxt("stat-period-label", `Kỳ thống kê: ${range.label || "Toàn bộ thời gian"}`);
    setTxt("stat-total-revenue", `${fmt(earnedTotal)}đ`);
    setTxt("stat-revenue-sub", `BN trả: ${fmt(earnedBn)}đ + BHYT: ${fmt(earnedBhyt)}đ (${kpi.so_hoa_don_da_thu || 0} HĐ)`);

    setTxt("stat-total-records", fmt(kpi.tong_luot_kham));
    setTxt("stat-records-sub", `${fmt(kpi.so_benh_nhan_duy_nhat)} bệnh nhân • ${fmt(kpi.so_ca_hoan_tat)} ca hoàn tất`);

    setTxt("stat-total-bookings", fmt(kpi.tong_lich_hen));
    setTxt("stat-bookings-sub", `Tiếp nhận: ${fmt(kpi.lich_hen_da_tiep_nhan)} • Chờ: ${fmt(kpi.lich_hen_cho_tiep_nhan)} • Hủy: ${fmt(kpi.lich_hen_da_huy)}`);

    setTxt("stat-total-meds-used", `${fmt(kpi.tong_so_luong_thuoc)} đơn vị`);
    setTxt("stat-meds-sub", `${fmt(kpi.tong_don_thuoc)} đơn thuốc • ${fmt(kpi.tong_gia_tri_thuoc)}đ`);

    setTxt("stat-unpaid-sub", `Chưa thu trong kỳ: ${fmt(unpaidTotal)}đ (${kpi.so_hoa_don_chua_thu || 0} HĐ, ${kpi.so_cls_chua_nop || 0} CLS)`);

    setTxt("stat-total-ai", fmt(kpi.tong_phien_ai));
    setTxt("stat-cls-sub", `Chỉ định CLS: ${fmt(kpi.tong_luot_cls)} lượt • Phiên AI: ${fmt(kpi.tong_phien_ai)}`);

    setTxt("stat-dot1-pill", `Đợt 1 (CLS): ${fmt(kpi.doanh_thu_dot1_cls)}đ (${kpi.so_hd_dot1 || 0} HĐ)`);
    setTxt("stat-dot2-pill", `Đợt 2 (Khám & Thuốc): ${fmt(kpi.doanh_thu_dot2_kham_thuoc)}đ (${kpi.so_hd_dot2 || 0} HĐ)`);

    // Khối Chi tiết Số Tiền Bệnh Viện Kiếm Được
    setTxt("stat-collection-rate-badge", `Tỷ lệ thu hồi: ${rateVal}%`);
    setTxt("stat-earned-hd-count", `${fmt(kpi.so_hoa_don_da_thu)} hóa đơn đã thu`);
    setTxt("stat-earned-total-big", `${fmt(earnedTotal)} VNĐ`);
    setTxt("stat-earned-words", `Bằng chữ: ${readVietnameseMoneyWords(earnedTotal)}`);

    const vqrDet = methodDetail.ChuyenKhoan_VietQR || { count: 0, bn_tra: Number(methods.ChuyenKhoan_VietQR || 0) };
    const cashDet = methodDetail.TienMat || { count: 0, bn_tra: Number(methods.TienMat || 0) };
    const vneidDet = methodDetail.ViDienTu_VNeID || { count: 0, bn_tra: Number(methods.ViDienTu_VNeID || 0) };

    setTxt("stat-earned-bn", `${fmt(earnedBn)} VNĐ`);
    setTxt("stat-earned-bn-pct", calcPctLabel(earnedBn, earnedTotal));
    setTxt("stat-earned-vietqr-cnt", fmt(vqrDet.count));
    setTxt("stat-earned-vietqr", `${fmt(vqrDet.bn_tra)}đ`);
    setTxt("stat-earned-cash-cnt", fmt(cashDet.count));
    setTxt("stat-earned-cash", `${fmt(cashDet.bn_tra)}đ`);
    setTxt("stat-earned-vneid-cnt", fmt(vneidDet.count));
    setTxt("stat-earned-vneid", `${fmt(vneidDet.bn_tra)}đ`);

    setTxt("stat-earned-bhyt", `${fmt(earnedBhyt)} VNĐ`);
    setTxt("stat-earned-bhyt-pct", calcPctLabel(earnedBhyt, earnedTotal));

    const srvKham  = Number(srv.kham_lam_sang || 0);
    const srvCls   = Number(srv.can_lam_sang || 0);
    const srvThuoc = Number(srv.thuoc_xuat_kho || 0);
    const srvKhac  = Number(srv.khac || 0);

    setTxt("stat-srv-kham", `${fmt(srvKham)}đ`);
    setTxt("stat-srv-kham-pct", calcPctLabel(srvKham, earnedTotal));
    setTxt("stat-srv-cls", `${fmt(srvCls)}đ`);
    setTxt("stat-srv-cls-pct", calcPctLabel(srvCls, earnedTotal));
    setTxt("stat-srv-thuoc", `${fmt(srvThuoc)}đ`);
    setTxt("stat-srv-thuoc-pct", calcPctLabel(srvThuoc, earnedTotal));
    const khacRow = document.getElementById("stat-srv-khac-row");
    if (khacRow) {
        khacRow.classList.toggle("hidden", srvKhac <= 0);
        setTxt("stat-srv-khac", `${fmt(srvKhac)}đ`);
    }
    setTxt("stat-srv-total-check", `${fmt(earnedTotal)} VNĐ`);

    setTxt("stat-unpaid-total", `${fmt(unpaidTotal)} VNĐ`);
    setTxt("stat-unpaid-hd-detail", `• Hóa đơn chờ thu: ${fmt(unpaidHd)}đ (${fmt(kpi.so_hoa_don_chua_thu)} HĐ)`);
    setTxt("stat-unpaid-cls-detail", `• Chỉ định CLS chưa nộp: ${fmt(unpaidCls)}đ (${fmt(kpi.so_cls_chua_nop)} CĐ)`);
    setTxt("stat-grand-generated", `${fmt(grandGen)}đ`);
    setTxt("stat-avg-per-invoice", `${fmt(avgPerInv)}đ`);

    // Bảng Chi tiết hóa đơn đã thu trong kỳ
    setTxt("stat-paid-invoices-count", fmt(paidInvoices.length));
    const paidTbody = document.getElementById("stat-paid-invoices-tbody");
    const paidTfoot = document.getElementById("stat-paid-invoices-tfoot");
    if (paidTbody) {
        if (paidInvoices.length === 0) {
            paidTbody.innerHTML = `<tr><td colspan="8" class="p-6 text-center text-slate-400">Chưa có hóa đơn đã thu nào trong kỳ thống kê này.</td></tr>`;
        } else {
            paidTbody.innerHTML = paidInvoices.map(inv => `
                <tr class="hover:bg-slate-50">
                    <td class="p-2.5 font-bold text-teal-700">
                        #${escapeAdminHtml(inv.ma_hoa_don)}<br/>
                        <span class="text-[10px] text-slate-400 font-normal">HS #${escapeAdminHtml(inv.ma_ho_so_kham)}</span>
                    </td>
                    <td class="p-2.5 font-bold text-slate-900">
                        ${escapeAdminHtml(inv.ten_benh_nhan || "-")}<br/>
                        <span class="text-[10px] font-semibold ${inv.so_the_bhyt ? "text-emerald-700" : "text-slate-400"}">${inv.so_the_bhyt ? `BHYT: ${escapeAdminHtml(inv.so_the_bhyt)}` : "Viện phí 100%"}</span>
                    </td>
                    <td class="p-2.5">
                        <div class="font-semibold text-slate-800">${escapeAdminHtml(inv.ten_khoa || "-")}</div>
                        <span class="text-[10px] font-bold ${String(inv.loai_hoa_don || "").startsWith("Dot1") ? "text-indigo-700" : "text-emerald-700"}">
                            ${String(inv.loai_hoa_don || "").startsWith("Dot1") ? "Đợt 1: Phí CLS" : "Đợt 2: Khám & Thuốc"}
                        </span>
                    </td>
                    <td class="p-2.5 text-slate-700 font-semibold">${escapeAdminHtml(formatAdminPaymentMethod(inv.phuong_thuc_thanh_toan))}</td>
                    <td class="p-2.5 text-right font-bold text-teal-700">${fmt(inv.tien_bhyt_chi_tra)}đ</td>
                    <td class="p-2.5 text-right font-bold text-sky-700">${fmt(inv.tien_benh_nhan_tra)}đ</td>
                    <td class="p-2.5 text-right font-extrabold text-emerald-700">${fmt(inv.tong_tien_goc)}đ</td>
                    <td class="p-2.5 text-slate-500">${escapeAdminHtml(inv.thoi_gian_thu || "-")}</td>
                </tr>
            `).join("");
        }
    }
    if (paidTfoot) {
        paidTfoot.innerHTML = paidInvoices.length > 0 ? `
            <tr>
                <td colspan="4" class="p-2.5 text-right uppercase">Tổng số tiền bệnh viện kiếm được (${paidInvoices.length} HĐ):</td>
                <td class="p-2.5 text-right text-teal-800">${fmt(earnedBhyt)}đ</td>
                <td class="p-2.5 text-right text-sky-800">${fmt(earnedBn)}đ</td>
                <td class="p-2.5 text-right text-emerald-800 text-sm">${fmt(earnedTotal)}đ</td>
                <td class="p-2.5 text-[11px] font-bold text-emerald-700">Đã quyết toán</td>
            </tr>
        ` : "";
    }

    // 4 Thẻ Xếp hạng dẫn đầu
    if (hl.top_patient_dept) {
        setTxt("hl-top-patient-dept-name", hl.top_patient_dept.ten_khoa);
        setTxt("hl-top-patient-dept-meta", `${fmt(hl.top_patient_dept.so_luot_kham)} lượt khám • ${fmt(hl.top_patient_dept.so_benh_nhan)} bệnh nhân • ${fmt(hl.top_patient_dept.doanh_thu)}đ`);
    } else {
        setTxt("hl-top-patient-dept-name", "Chưa có lượt khám");
        setTxt("hl-top-patient-dept-meta", "0 lượt khám trong kỳ này");
    }

    if (hl.top_booking_dept) {
        setTxt("hl-top-booking-dept-name", hl.top_booking_dept.ten_khoa);
        setTxt("hl-top-booking-dept-meta", `${fmt(hl.top_booking_dept.so_lich_hen)} lịch đăng ký • Đã tiếp nhận: ${fmt(hl.top_booking_dept.lich_hen_tiep)}`);
    } else {
        setTxt("hl-top-booking-dept-name", "Chưa có lịch hẹn");
        setTxt("hl-top-booking-dept-meta", "0 lịch đặt khám trong kỳ này");
    }

    if (hl.top_medicine) {
        setTxt("hl-top-med-name", hl.top_medicine.ten_thuoc);
        setTxt("hl-top-med-meta", `${fmt(hl.top_medicine.tong_so_luong)} ${hl.top_medicine.don_vi_tinh} (${fmt(hl.top_medicine.so_don_ke)} đơn) • ${fmt(hl.top_medicine.tong_gia_tri)}đ`);
    } else {
        setTxt("hl-top-med-name", "Chưa có đơn thuốc");
        setTxt("hl-top-med-meta", "0 đơn vị thuốc trong kỳ này");
    }

    if (hl.top_cls) {
        setTxt("hl-top-cls-name", hl.top_cls.ten_dich_vu_cls);
        setTxt("hl-top-cls-meta", `${fmt(hl.top_cls.so_luot)} lượt chỉ định • ${fmt(hl.top_cls.tong_gia_tri)}đ`);
    } else {
        setTxt("hl-top-cls-name", "Chưa có chỉ định CLS");
        setTxt("hl-top-cls-meta", "0 lượt chỉ định trong kỳ này");
    }

    const methodBox = document.getElementById("stat-payment-methods-list");
    if (methodBox) {
        methodBox.innerHTML = `
            <div class="flex items-center justify-between"><span class="text-slate-600 font-semibold">VietQR — BN thực trả (${fmt(vqrDet.count)} HĐ)</span><b class="text-teal-700">${fmt(vqrDet.bn_tra)}đ</b></div>
            <div class="flex items-center justify-between"><span class="text-slate-600 font-semibold">Tiền mặt P104 — BN thực trả (${fmt(cashDet.count)} HĐ)</span><b class="text-emerald-700">${fmt(cashDet.bn_tra)}đ</b></div>
            <div class="flex items-center justify-between"><span class="text-slate-600 font-semibold">Ví VNeID — BN thực trả (${fmt(vneidDet.count)} HĐ)</span><b class="text-indigo-700">${fmt(vneidDet.bn_tra)}đ</b></div>
        `;
    }

    if (typeof Chart !== "undefined") {
        renderRevenueTimelineChart(data.timeline || []);
        renderRevenueBreakdownChart(kpi);
        renderDepartmentRankingChart(data.top_departments_patients || []);
        renderTopMedicinesChart((data.top_medicines || []).slice(0, 10));
    }

    const deptTbody = document.getElementById("stat-dept-ranking-tbody");
    if (deptTbody) {
        const list = data.top_departments_patients || [];
        if (list.length === 0) {
            deptTbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-slate-400">Chưa có dữ liệu chuyên khoa trong kỳ.</td></tr>`;
        } else {
            deptTbody.innerHTML = list.map((d, idx) => `
                <tr class="hover:bg-slate-50">
                    <td class="p-2.5 font-extrabold ${idx === 0 ? 'text-teal-700' : 'text-slate-400'}">${idx + 1}</td>
                    <td class="p-2.5 font-bold text-slate-900">${escapeAdminHtml(d.ten_khoa)} <span class="text-[10px] font-mono text-slate-400">(${escapeAdminHtml(d.ma_khoa)})</span></td>
                    <td class="p-2.5 text-center"><span class="px-2 py-0.5 rounded-full bg-teal-50 text-teal-800 font-extrabold">${fmt(d.so_luot_kham)}</span></td>
                    <td class="p-2.5 text-center font-bold text-slate-700">${fmt(d.so_benh_nhan)}</td>
                    <td class="p-2.5 text-center"><span class="px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 font-bold">${fmt(d.so_lich_hen)}</span></td>
                    <td class="p-2.5 text-right font-extrabold text-emerald-700">${fmt(d.doanh_thu)}đ</td>
                </tr>
            `).join("");
        }
    }

    const medTbody = document.getElementById("stat-top-meds-tbody");
    if (medTbody) {
        const list = (data.top_medicines || []).slice(0, 15);
        if (list.length === 0) {
            medTbody.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-slate-400">Chưa có thuốc nào được kê trong kỳ này.</td></tr>`;
        } else {
            medTbody.innerHTML = list.map((m, idx) => `
                <tr class="hover:bg-slate-50">
                    <td class="p-2.5 font-extrabold ${idx === 0 ? 'text-amber-600' : 'text-slate-400'}">${idx + 1}</td>
                    <td class="p-2.5">
                        <div class="font-bold text-slate-900">${escapeAdminHtml(m.ten_thuoc)}</div>
                        <div class="text-[10px] text-slate-400">#${escapeAdminHtml(m.ma_thuoc)} • Tồn kho: ${fmt(m.ton_kho)}</div>
                    </td>
                    <td class="p-2.5 text-center font-bold text-slate-700">${fmt(m.so_don_ke)}</td>
                    <td class="p-2.5 text-right font-extrabold text-amber-700">${fmt(m.tong_so_luong)} ${escapeAdminHtml(m.don_vi_tinh)}</td>
                    <td class="p-2.5 text-right font-bold text-emerald-700">${fmt(m.tong_gia_tri)}đ</td>
                </tr>
            `).join("");
        }
    }
}

function renderRevenueTimelineChart(timeline) {
    destroyAdminChart("revenueTimeline");
    const canvas = document.getElementById("chart-revenue-timeline");
    if (!canvas) return;

    adminCharts.revenueTimeline = new Chart(canvas.getContext("2d"), {
        data: {
            labels: timeline.map(t => t.label),
            datasets: [
                {
                    type: "bar",
                    label: "Số tiền kiếm được (VNĐ)",
                    data: timeline.map(t => Number(t.doanh_thu || 0)),
                    backgroundColor: "rgba(13, 148, 136, 0.78)",
                    borderRadius: 6,
                    yAxisID: "y"
                },
                {
                    type: "line",
                    label: "Lượt khám bệnh",
                    data: timeline.map(t => Number(t.luot_kham || 0)),
                    borderColor: "#f59e0b",
                    backgroundColor: "#f59e0b",
                    borderWidth: 2.5,
                    tension: 0.3,
                    pointRadius: 3,
                    yAxisID: "y1"
                },
                {
                    type: "line",
                    label: "Lịch hẹn đặt khám",
                    data: timeline.map(t => Number(t.lich_hen || 0)),
                    borderColor: "#0284c7",
                    backgroundColor: "#0284c7",
                    borderDash: [4, 4],
                    borderWidth: 2,
                    tension: 0.3,
                    pointRadius: 2.5,
                    yAxisID: "y1"
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: "index", intersect: false },
            plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } } },
            scales: {
                y: {
                    beginAtZero: true,
                    position: "left",
                    ticks: {
                        font: { size: 10 },
                        callback: (v) => Number(v).toLocaleString("vi-VN") + "đ"
                    }
                },
                y1: {
                    beginAtZero: true,
                    position: "right",
                    grid: { drawOnChartArea: false },
                    ticks: { precision: 0, font: { size: 10 } }
                },
                x: { ticks: { font: { size: 10 } } }
            }
        }
    });
}

function renderRevenueBreakdownChart(kpi) {
    destroyAdminChart("revenueBreakdown");
    const canvas = document.getElementById("chart-revenue-breakdown");
    if (!canvas) return;

    const bhyt = Number(kpi.doanh_thu_bhyt || 0);
    const bn   = Number(kpi.doanh_thu_benh_nhan || 0);
    const chua = Number(kpi.doanh_thu_chua_thu || 0);

    adminCharts.revenueBreakdown = new Chart(canvas.getContext("2d"), {
        type: "doughnut",
        data: {
            labels: ["BHYT chi trả (Đã thu)", "Bệnh nhân trả (Đã thu)", "Khoản chưa thu"],
            datasets: [{
                data: [bhyt, bn, chua],
                backgroundColor: ["#0d9488", "#0284c7", "#f59e0b"],
                borderWidth: 2,
                borderColor: "#ffffff"
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "60%",
            plugins: {
                legend: { position: "bottom", labels: { boxWidth: 11, font: { size: 11 } } }
            }
        }
    });
}

function renderDepartmentRankingChart(depts) {
    destroyAdminChart("deptRanking");
    const canvas = document.getElementById("chart-dept-ranking");
    if (!canvas) return;

    const activeDepts = depts.filter(d => d.so_luot_kham > 0 || d.so_lich_hen > 0).slice(0, 10);
    const list = activeDepts.length > 0 ? activeDepts : depts.slice(0, 8);

    adminCharts.deptRanking = new Chart(canvas.getContext("2d"), {
        type: "bar",
        data: {
            labels: list.map(d => d.ten_khoa.replace(/^Khoa\s+/i, "")),
            datasets: [
                {
                    label: "Lượt khám bệnh",
                    data: list.map(d => d.so_luot_kham),
                    backgroundColor: "rgba(13, 148, 136, 0.85)",
                    borderRadius: 5
                },
                {
                    label: "Lượt đặt lịch khám",
                    data: list.map(d => d.so_lich_hen),
                    backgroundColor: "rgba(2, 132, 199, 0.85)",
                    borderRadius: 5
                }
            ]
        },
        options: {
            indexAxis: "y",
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } } },
            scales: {
                x: { beginAtZero: true, ticks: { precision: 0, font: { size: 10 } } },
                y: { ticks: { font: { size: 11 } } }
            }
        }
    });
}

function renderTopMedicinesChart(meds) {
    destroyAdminChart("topMedicines");
    const canvas = document.getElementById("chart-top-medicines");
    if (!canvas) return;

    adminCharts.topMedicines = new Chart(canvas.getContext("2d"), {
        type: "bar",
        data: {
            labels: meds.map(m => m.ten_thuoc),
            datasets: [{
                label: "Số lượng đã kê (đơn vị)",
                data: meds.map(m => m.tong_so_luong),
                backgroundColor: "rgba(245, 158, 11, 0.85)",
                borderRadius: 5
            }]
        },
        options: {
            indexAxis: "y",
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { beginAtZero: true, ticks: { precision: 0, font: { size: 10 } } },
                y: { ticks: { font: { size: 11 } } }
            }
        }
    });
}

/**
 * Dựng mẫu HTML Báo cáo Tổng quan, Thống kê & Chi tiết Số Tiền Bệnh Viện Kiếm Được (Xuất Excel & PDF)
 */
function buildAdminStatisticsReportHtml(stats) {
    const kpi = stats.kpi || {};
    const range = stats.range || {};
    const hl = stats.highlights || {};
    const methodDetail = stats.revenue_by_method_detail || {};
    const methods = stats.revenue_by_method || {};
    const srv = stats.revenue_by_service || {};
    const paidInvoices = stats.paid_invoices || [];
    const depts = stats.top_departments_patients || [];
    const meds = stats.top_medicines || [];
    const clsList = stats.top_cls_services || [];
    const fmt = (n) => Number(n || 0).toLocaleString("vi-VN");
    const user = getCurrentUser();
    const reporterName = (user && user.ho_ten) ? user.ho_ten : "Quản trị viên Hệ thống";
    const now = new Date();
    const nowStr = now.toLocaleString("vi-VN");
    const ngayKy = `Ngày ${String(now.getDate()).padStart(2, "0")} tháng ${String(now.getMonth() + 1).padStart(2, "0")} năm ${now.getFullYear()}`;

    const earnedTotal = Number(kpi.tong_doanh_thu_da_thu || 0);
    const earnedBhyt  = Number(kpi.doanh_thu_bhyt || 0);
    const earnedBn    = Number(kpi.doanh_thu_benh_nhan || 0);
    const unpaidTotal = Number(kpi.doanh_thu_chua_thu || 0);
    const unpaidHd    = Number(kpi.doanh_thu_chua_thu_hd ?? unpaidTotal);
    const unpaidCls   = Number(kpi.doanh_thu_chua_thu_cls || 0);
    const grandGen    = Number(kpi.tong_phat_sinh ?? (earnedTotal + unpaidTotal));
    const rateVal     = kpi.ty_le_thu_hoi !== undefined
        ? Number(kpi.ty_le_thu_hoi).toFixed(1)
        : (grandGen > 0 ? ((earnedTotal / grandGen) * 100).toFixed(1) : "100.0");
    const avgPerInv   = Number(kpi.doanh_thu_binh_quan_hd ?? (kpi.so_hoa_don_da_thu > 0 ? Math.round(earnedTotal / kpi.so_hoa_don_da_thu) : 0));

    const vqrDet = methodDetail.ChuyenKhoan_VietQR || { count: 0, tong_goc: 0, bhyt_tra: 0, bn_tra: Number(methods.ChuyenKhoan_VietQR || 0) };
    const cashDet = methodDetail.TienMat || { count: 0, tong_goc: 0, bhyt_tra: 0, bn_tra: Number(methods.TienMat || 0) };
    const vneidDet = methodDetail.ViDienTu_VNeID || { count: 0, tong_goc: 0, bhyt_tra: 0, bn_tra: Number(methods.ViDienTu_VNeID || 0) };

    const srvKham  = Number(srv.kham_lam_sang || 0);
    const srvCls   = Number(srv.can_lam_sang || 0);
    const srvThuoc = Number(srv.thuoc_xuat_kho || 0);
    const srvKhac  = Number(srv.khac || 0);

    const paidInvoiceRows = paidInvoices.length === 0
        ? `<tr><td colspan="9" style="padding:8px; border:1px solid #cbd5e1; text-align:center; color:#64748b; font-style:italic;">Chưa có hóa đơn đã thu trong kỳ báo cáo này.</td></tr>`
        : paidInvoices.map((inv, idx) => `
            <tr style="background:${idx % 2 === 1 ? '#f8fafc' : '#ffffff'};">
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${idx + 1}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; font-weight:bold; color:#0f766e;">#${escapeAdminHtml(inv.ma_hoa_don)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">#${escapeAdminHtml(inv.ma_ho_so_kham)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; font-weight:bold;">${escapeAdminHtml(inv.ten_benh_nhan || "-")}</td>
                <td style="padding:6px; border:1px solid #cbd5e1;">${escapeAdminHtml(inv.ten_khoa || "-")} (${String(inv.loai_hoa_don || "").startsWith("Dot1") ? "Đợt 1: CLS" : "Đợt 2: Khám & Thuốc"})</td>
                <td style="padding:6px; border:1px solid #cbd5e1;">${escapeAdminHtml(formatAdminPaymentMethod(inv.phuong_thuc_thanh_toan))}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:right; color:#0f766e; font-weight:bold;">${fmt(inv.tien_bhyt_chi_tra)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:right; color:#0284c7; font-weight:bold;">${fmt(inv.tien_benh_nhan_tra)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:right; color:#047857; font-weight:800;">${fmt(inv.tong_tien_goc)}</td>
            </tr>
        `).join("") + `
            <tr style="background:#d1fae5; font-weight:800; font-size:12px;">
                <td colspan="6" style="padding:8px; border:1px solid #059669; text-align:right; text-transform:uppercase; color:#065f46;">
                    TỔNG CỘNG SỐ TIỀN BỆNH VIỆN KIẾM ĐƯỢC (${paidInvoices.length} HÓA ĐƠN ĐÃ THU):
                </td>
                <td style="padding:8px; border:1px solid #059669; text-align:right; color:#0f766e;">${fmt(earnedBhyt)} VNĐ</td>
                <td style="padding:8px; border:1px solid #059669; text-align:right; color:#0369a1;">${fmt(earnedBn)} VNĐ</td>
                <td style="padding:8px; border:1px solid #059669; text-align:right; color:#047857;">${fmt(earnedTotal)} VNĐ</td>
            </tr>
        `;

    const totalDeptLuot = depts.reduce((s, d) => s + Number(d.so_luot_kham || 0), 0);
    const totalDeptLh   = depts.reduce((s, d) => s + Number(d.so_lich_hen || 0), 0);
    const totalDeptRev  = depts.reduce((s, d) => s + Number(d.doanh_thu || 0), 0);
    const totalDeptBhyt = depts.reduce((s, d) => s + Number(d.doanh_thu_bhyt || 0), 0);
    const totalDeptBn   = depts.reduce((s, d) => s + Number(d.doanh_thu_bn || 0), 0);

    const deptRows = depts.length === 0
        ? `<tr><td colspan="9" style="padding:8px; border:1px solid #cbd5e1; text-align:center; color:#64748b; font-style:italic;">Chưa có dữ liệu chuyên khoa trong kỳ.</td></tr>`
        : depts.map((d, i) => `
            <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#ffffff'};">
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${i + 1}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center; font-weight:bold; color:#0f766e;">${escapeAdminHtml(d.ma_khoa)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold;">${escapeAdminHtml(d.ten_khoa)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center; font-weight:bold;">${fmt(d.so_luot_kham)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${fmt(d.so_benh_nhan)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${fmt(d.so_lich_hen)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; color:#0f766e;">${fmt(d.doanh_thu_bhyt || 0)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; color:#0284c7;">${fmt(d.doanh_thu_bn || 0)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${fmt(d.doanh_thu)} VNĐ</td>
            </tr>
        `).join("") + `
            <tr style="background:#ccfbf1; font-weight:800;">
                <td colspan="3" style="padding:7px 8px; border:1px solid #0f766e; text-align:right; color:#115e59;">TỔNG CỘNG THEO CHUYÊN KHOA:</td>
                <td style="padding:7px; border:1px solid #0f766e; text-align:center;">${fmt(totalDeptLuot)}</td>
                <td style="padding:7px; border:1px solid #0f766e; text-align:center;">${fmt(kpi.so_benh_nhan_duy_nhat)} BN</td>
                <td style="padding:7px; border:1px solid #0f766e; text-align:center;">${fmt(totalDeptLh)}</td>
                <td style="padding:7px 8px; border:1px solid #0f766e; text-align:right; color:#0f766e;">${fmt(totalDeptBhyt)}</td>
                <td style="padding:7px 8px; border:1px solid #0f766e; text-align:right; color:#0284c7;">${fmt(totalDeptBn)}</td>
                <td style="padding:7px 8px; border:1px solid #0f766e; text-align:right; color:#047857;">${fmt(totalDeptRev)} VNĐ</td>
            </tr>
        `;

    const medRows = meds.length === 0
        ? `<tr><td colspan="7" style="padding:8px; border:1px solid #cbd5e1; text-align:center; color:#64748b; font-style:italic;">Chưa có đơn thuốc trong kỳ.</td></tr>`
        : meds.slice(0, 20).map((m, i) => `
            <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#ffffff'};">
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${i + 1}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center; font-weight:bold; color:#0f766e;">${escapeAdminHtml(m.ma_thuoc)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold;">${escapeAdminHtml(m.ten_thuoc)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${escapeAdminHtml(m.don_vi_tinh)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${fmt(m.so_don_ke)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#b45309;">${fmt(m.tong_so_luong)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${fmt(m.tong_gia_tri)} VNĐ</td>
            </tr>
        `).join("");

    const clsRows = clsList.length === 0
        ? `<tr><td colspan="5" style="padding:8px; border:1px solid #cbd5e1; text-align:center; color:#64748b; font-style:italic;">Chưa có chỉ định Cận lâm sàng trong kỳ.</td></tr>`
        : clsList.slice(0, 15).map((c, i) => `
            <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#ffffff'};">
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center;">${i + 1}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center; font-weight:bold; color:#4338ca;">${escapeAdminHtml(c.ma_dich_vu_cls)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold;">${escapeAdminHtml(c.ten_dich_vu_cls)}</td>
                <td style="padding:6px; border:1px solid #cbd5e1; text-align:center; font-weight:bold;">${fmt(c.so_luot)}</td>
                <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${fmt(c.tong_gia_tri)} VNĐ</td>
            </tr>
        `).join("");

    return `
        <div style="font-family: Arial, sans-serif; color: #0f172a; font-size: 12px; line-height: 1.45;">
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:10px;">
                <tr>
                    <td colspan="5" style="vertical-align:top; padding:4px 0;">
                        <div style="font-size:11px; font-weight:bold; color:#334155;">SỞ Y TẾ THÀNH PHỐ ĐÀ NẴNG</div>
                        <div style="font-size:13.5px; font-weight:800; color:#0f766e;">TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</div>
                        <div style="font-size:10.5px; color:#64748b;">Địa chỉ: Phường Hải Châu, TP. Đà Nẵng • ĐT: (0236) 3822 292</div>
                    </td>
                    <td colspan="4" style="vertical-align:top; text-align:right; padding:4px 0; font-size:11px; color:#334155;">
                        <div><b>Mẫu biểu: BC-DT/TTYT-HC</b></div>
                        <div>Ngày xuất: <b>${escapeAdminHtml(nowStr)}</b></div>
                        <div>Người lập biểu: <b>${escapeAdminHtml(reporterName)}</b></div>
                    </td>
                </tr>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-bottom:14px;">
                <tr>
                    <td colspan="9" style="text-align:center; padding:12px 10px; background:#ecfdf5; border:2px solid #059669;">
                        <div style="font-size:16.5px; font-weight:800; color:#0f172a; text-transform:uppercase;">
                            BÁO CÁO THỐNG KÊ DOANH THU KIẾM ĐƯỢC & HOẠT ĐỘNG KHÁM CHỮA BỆNH
                        </div>
                        <div style="font-size:11.5px; color:#0f766e; font-weight:bold; margin-top:4px;">
                            Kỳ báo cáo: ${escapeAdminHtml(range.label || "Toàn bộ thời gian")}
                        </div>
                        <div style="font-size:14.5px; color:#047857; font-weight:800; margin-top:6px;">
                            TỔNG SỐ TIỀN BỆNH VIỆN KIẾM ĐƯỢC (ĐÃ QUYẾT TOÁN): ${fmt(earnedTotal)} VNĐ
                        </div>
                        <div style="font-size:11px; color:#334155; font-style:italic; margin-top:2px;">
                            (Bằng chữ: ${escapeAdminHtml(readVietnameseMoneyWords(earnedTotal))} — Đã thu ${kpi.so_hoa_don_da_thu || 0} hóa đơn • Tỷ lệ thu hồi: ${rateVal}%)
                        </div>
                    </td>
                </tr>
            </table>

            <div style="font-size:13px; font-weight:bold; color:#047857; text-transform:uppercase; margin:10px 0 6px;">
                I. PHÂN TÍCH CHI TIẾT SỐ TIỀN BỆNH VIỆN KIẾM ĐƯỢC TRONG KỲ
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:14px;">
                <thead>
                    <tr style="background:#059669; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #047857; width:45px; text-align:center;">STT</th>
                        <th style="padding:7px 8px; border:1px solid #047857; text-align:left;">Hạng Mục Tài Chính & Nguồn Tiền</th>
                        <th style="padding:7px; border:1px solid #047857; text-align:center; width:110px;">Số Chứng Từ</th>
                        <th style="padding:7px 8px; border:1px solid #047857; text-align:right; width:150px;">Số Tiền (VNĐ)</th>
                        <th style="padding:7px; border:1px solid #047857; text-align:center; width:85px;">Tỷ Trọng</th>
                        <th style="padding:7px 8px; border:1px solid #047857; text-align:left;">Ghi Chú Đối Chiếu</th>
                    </tr>
                </thead>
                <tbody>
                    <tr style="background:#d1fae5; font-weight:800; font-size:12.5px;">
                        <td style="padding:8px; border:1px solid #059669; text-align:center;">A</td>
                        <td style="padding:8px; border:1px solid #059669; color:#065f46; text-transform:uppercase;">
                            TỔNG SỐ TIỀN BỆNH VIỆN KIẾM ĐƯỢC (ĐÃ THU = A1 + A2)
                        </td>
                        <td style="padding:8px; border:1px solid #059669; text-align:center;">${fmt(kpi.so_hoa_don_da_thu)} HĐ</td>
                        <td style="padding:8px; border:1px solid #059669; text-align:right; color:#047857;">${fmt(earnedTotal)} VNĐ</td>
                        <td style="padding:8px; border:1px solid #059669; text-align:center;">100%</td>
                        <td style="padding:8px; border:1px solid #059669; font-weight:normal; font-size:11px;">Bình quân ${fmt(avgPerInv)} VNĐ / hóa đơn</td>
                    </tr>
                    <tr style="background:#f0f9ff; font-weight:bold;">
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">A1</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; color:#0369a1;">Thực thu trực tiếp từ Bệnh nhân đồng chi trả</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${fmt(kpi.so_hoa_don_da_thu)} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; color:#0369a1;">${fmt(earnedBn)} VNĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(earnedBn, earnedTotal)}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:normal;">Gồm 3 kênh thu ngân bên dưới</td>
                    </tr>
                    <tr>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">A1.1</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; padding-left:22px;">• Chuyển khoản VietQR về STK Bệnh viện</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${fmt(vqrDet.count)} HĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right;">${fmt(vqrDet.bn_tra)} VNĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(vqrDet.bn_tra, earnedTotal)}</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">STK: 0041000888999 - Vietcombank</td>
                    </tr>
                    <tr style="background:#f8fafc;">
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">A1.2</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; padding-left:22px;">• Tiền mặt trực tiếp tại Quầy Thu ngân P104</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${fmt(cashDet.count)} HĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right;">${fmt(cashDet.bn_tra)} VNĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(cashDet.bn_tra, earnedTotal)}</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Thu trực tiếp tại quầy P104</td>
                    </tr>
                    <tr>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">A1.3</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; padding-left:22px;">• Ví điện tử định danh VNeID</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${fmt(vneidDet.count)} HĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right;">${fmt(vneidDet.bn_tra)} VNĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(vneidDet.bn_tra, earnedTotal)}</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Thanh toán qua cổng VNeID</td>
                    </tr>
                    <tr style="background:#f0fdfa; font-weight:bold;">
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">A2</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; color:#0f766e;">Quỹ Bảo hiểm Y tế chi trả (80%) cho các HĐ đã quyết toán</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${fmt(kpi.so_hoa_don_da_thu)} HĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:right; color:#0f766e;">${fmt(earnedBhyt)} VNĐ</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(earnedBhyt, earnedTotal)}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:normal;">Phần quỹ BHXH thanh toán cho Bệnh viện</td>
                    </tr>

                    <tr style="background:#eef2ff; font-weight:bold;">
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; text-align:center;">B</td>
                        <td colspan="5" style="padding:6px 8px; border:1px solid #cbd5e1; color:#3730a3; text-transform:uppercase;">
                            Phân Bổ Số Tiền Kiếm Được Theo Nhóm Dịch Vụ Tạo Doanh Thu (Cộng lại = ${fmt(earnedTotal)} VNĐ)
                        </td>
                    </tr>
                    <tr>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">B1</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Tiền khám lâm sàng (Công khám chuyên khoa)</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">Đợt 2 (${fmt(kpi.so_hd_dot2)} HĐ)</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#0f766e;">${fmt(srvKham)} VNĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(srvKham, earnedTotal)}</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Giá khám niêm yết theo chuyên khoa</td>
                    </tr>
                    <tr style="background:#f8fafc;">
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">B2</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Dịch vụ Cận lâm sàng (Xét nghiệm, Siêu âm, XQ, CT, MRI...)</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">Đợt 1 (${fmt(kpi.so_hd_dot1)} HĐ)</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#4338ca;">${fmt(srvCls)} VNĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(srvCls, earnedTotal)}</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Đã thu đợt 1 trước khi thực hiện CLS</td>
                    </tr>
                    <tr>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">B3</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Tiền thuốc xuất kho BHYT</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${fmt(kpi.tong_don_thuoc)} đơn</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold; color:#047857;">${fmt(srvThuoc)} VNĐ</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(srvThuoc, earnedTotal)}</td>
                        <td style="padding:5px 8px; border:1px solid #cbd5e1;">Không tính thuốc hết kho mua ngoài (0đ)</td>
                    </tr>
                    ${srvKhac > 0 ? `
                        <tr style="background:#f8fafc;">
                            <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center; color:#64748b;">B4</td>
                            <td style="padding:5px 8px; border:1px solid #cbd5e1;">Khoản thu dịch vụ y tế khác</td>
                            <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">-</td>
                            <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:right; font-weight:bold;">${fmt(srvKhac)} VNĐ</td>
                            <td style="padding:5px 8px; border:1px solid #cbd5e1; text-align:center;">${calcPctLabel(srvKhac, earnedTotal)}</td>
                            <td style="padding:5px 8px; border:1px solid #cbd5e1;">Hạng mục bổ sung</td>
                        </tr>
                    ` : ""}

                    <tr style="background:#fffbeb; font-weight:bold;">
                        <td style="padding:6px 8px; border:1px solid #f59e0b; text-align:center; color:#92400e;">C</td>
                        <td style="padding:6px 8px; border:1px solid #f59e0b; color:#92400e;">KHOẢN CHƯA THU TRONG KỲ (Tách riêng — Chưa tính vào mục A)</td>
                        <td style="padding:6px 8px; border:1px solid #f59e0b; text-align:center;">${fmt(kpi.so_hoa_don_chua_thu)} HĐ + ${fmt(kpi.so_cls_chua_nop)} CLS</td>
                        <td style="padding:6px 8px; border:1px solid #f59e0b; text-align:right; color:#e11d48;">${fmt(unpaidTotal)} VNĐ</td>
                        <td style="padding:6px 8px; border:1px solid #f59e0b; text-align:center;">${calcPctLabel(unpaidTotal, grandGen)}</td>
                        <td style="padding:6px 8px; border:1px solid #f59e0b; font-weight:normal;">HĐ chờ thu: ${fmt(unpaidHd)}đ • CLS chưa nộp: ${fmt(unpaidCls)}đ</td>
                    </tr>
                    <tr style="background:#134e4a; color:#ffffff; font-weight:800;">
                        <td style="padding:8px; border:1px solid #134e4a; text-align:center;">D</td>
                        <td style="padding:8px; border:1px solid #134e4a; text-transform:uppercase;">TỔNG PHÁT SINH VIỆN PHÍ TRONG KỲ (A + C)</td>
                        <td style="padding:8px; border:1px solid #134e4a; text-align:center;">Tỷ lệ thu: ${rateVal}%</td>
                        <td style="padding:8px; border:1px solid #134e4a; text-align:right; color:#fde047;">${fmt(grandGen)} VNĐ</td>
                        <td style="padding:8px; border:1px solid #134e4a; text-align:center;">100%</td>
                        <td style="padding:8px; border:1px solid #134e4a; font-weight:normal; color:#ccfbf1;">Đã thu: ${fmt(earnedTotal)}đ • Chưa thu: ${fmt(unpaidTotal)}đ</td>
                    </tr>
                </tbody>
            </table>

            <div style="font-size:13px; font-weight:bold; color:#0f766e; text-transform:uppercase; margin:12px 0 6px;">
                II. CHỈ TIÊU HOẠT ĐỘNG KHÁM CHỮA BỆNH NỔI BẬT TRONG KỲ
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:14px;">
                <tbody>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc; font-weight:bold; width:28%;">Tổng lượt khám / Bệnh nhân</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; width:22%; font-weight:bold;">${fmt(kpi.tong_luot_kham)} lượt (${fmt(kpi.so_benh_nhan_duy_nhat)} BN)</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc; font-weight:bold; width:28%;">Lịch hẹn đặt khám (Tiếp nhận / Hủy)</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; width:22%; font-weight:bold;">${fmt(kpi.tong_lich_hen)} (${fmt(kpi.lich_hen_da_tiep_nhan)} / ${fmt(kpi.lich_hen_da_huy)})</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc; font-weight:bold;">Thuốc đã kê (${fmt(kpi.tong_don_thuoc)} đơn)</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold;">${fmt(kpi.tong_so_luong_thuoc)} đv (${fmt(kpi.tong_gia_tri_thuoc)}đ)</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; background:#f8fafc; font-weight:bold;">Chỉ định CLS / Phiên tư vấn AI</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold;">${fmt(kpi.tong_luot_cls)} lượt / ${fmt(kpi.tong_phien_ai)} phiên</td>
                    </tr>
                    <tr>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; background:#f0fdfa; font-weight:bold;">Khoa nhiều bệnh nhân nhất</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold; color:#0f766e;">${hl.top_patient_dept ? `${escapeAdminHtml(hl.top_patient_dept.ten_khoa)} (${fmt(hl.top_patient_dept.so_luot_kham)} lượt)` : "-"}</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; background:#f0fdfa; font-weight:bold;">Thuốc dùng nhiều nhất</td>
                        <td style="padding:6px 8px; border:1px solid #cbd5e1; font-weight:bold; color:#b45309;">${hl.top_medicine ? `${escapeAdminHtml(hl.top_medicine.ten_thuoc)} (${fmt(hl.top_medicine.tong_so_luong)} ${escapeAdminHtml(hl.top_medicine.don_vi_tinh)})` : "-"}</td>
                    </tr>
                </tbody>
            </table>

            <div style="font-size:13px; font-weight:bold; color:#047857; text-transform:uppercase; margin:12px 0 6px;">
                III. CHI TIẾT HÓA ĐƠN ĐÃ THU TẠO NÊN SỐ TIỀN BỆNH VIỆN KIẾM ĐƯỢC (${paidInvoices.length} HÓA ĐƠN)
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
                <thead>
                    <tr style="background:#047857; color:#ffffff; font-weight:bold;">
                        <th style="padding:6px; border:1px solid #065f46; width:35px;">STT</th>
                        <th style="padding:6px; border:1px solid #065f46; width:75px;">Mã HĐ</th>
                        <th style="padding:6px; border:1px solid #065f46; width:75px;">Hồ Sơ</th>
                        <th style="padding:6px; border:1px solid #065f46; text-align:left;">Bệnh Nhân</th>
                        <th style="padding:6px; border:1px solid #065f46; text-align:left;">Chuyên Khoa & Đợt Thu</th>
                        <th style="padding:6px; border:1px solid #065f46; text-align:left;">Phương Thức</th>
                        <th style="padding:6px; border:1px solid #065f46; text-align:right; width:95px;">BHYT Trả (đ)</th>
                        <th style="padding:6px; border:1px solid #065f46; text-align:right; width:95px;">BN Trả (đ)</th>
                        <th style="padding:6px; border:1px solid #065f46; text-align:right; width:115px;">Tiền Kiếm Được</th>
                    </tr>
                </thead>
                <tbody>${paidInvoiceRows}</tbody>
            </table>

            <div style="font-size:13px; font-weight:bold; color:#0f766e; text-transform:uppercase; margin:12px 0 6px;">
                IV. THỐNG KÊ XẾP HẠNG & DOANH THU KIẾM ĐƯỢC THEO CHUYÊN KHOA (${depts.length} KHOA)
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11px; margin-bottom:14px;">
                <thead>
                    <tr style="background:#0f766e; color:#ffffff; font-weight:bold;">
                        <th style="padding:6px; border:1px solid #0f766e; width:35px;">STT</th>
                        <th style="padding:6px; border:1px solid #0f766e; width:75px;">Mã Khoa</th>
                        <th style="padding:6px; border:1px solid #0f766e; text-align:left;">Tên Chuyên Khoa</th>
                        <th style="padding:6px; border:1px solid #0f766e; width:75px;">Lượt Khám</th>
                        <th style="padding:6px; border:1px solid #0f766e; width:75px;">Bệnh Nhân</th>
                        <th style="padding:6px; border:1px solid #0f766e; width:70px;">Đặt Lịch</th>
                        <th style="padding:6px; border:1px solid #0f766e; text-align:right; width:95px;">BHYT Trả (đ)</th>
                        <th style="padding:6px; border:1px solid #0f766e; text-align:right; width:95px;">BN Trả (đ)</th>
                        <th style="padding:6px; border:1px solid #0f766e; text-align:right; width:125px;">Tiền Kiếm Được</th>
                    </tr>
                </thead>
                <tbody>${deptRows}</tbody>
            </table>

            <div style="font-size:13px; font-weight:bold; color:#b45309; text-transform:uppercase; margin:12px 0 6px;">
                V. TOP THUỐC ĐƯỢC SỬ DỤNG NHIỀU NHẤT (${Math.min(20, meds.length)} LOẠI)
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:14px;">
                <thead>
                    <tr style="background:#d97706; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #b45309; width:40px;">STT</th>
                        <th style="padding:7px; border:1px solid #b45309; width:90px;">Mã Thuốc</th>
                        <th style="padding:7px; border:1px solid #b45309; text-align:left;">Tên Thuốc & Hàm Lượng</th>
                        <th style="padding:7px; border:1px solid #b45309; width:70px;">ĐVT</th>
                        <th style="padding:7px; border:1px solid #b45309; width:80px;">Số Đơn Kê</th>
                        <th style="padding:7px; border:1px solid #b45309; text-align:right; width:100px;">SL Đã Dùng</th>
                        <th style="padding:7px; border:1px solid #b45309; text-align:right; width:130px;">Giá Trị (VNĐ)</th>
                    </tr>
                </thead>
                <tbody>${medRows}</tbody>
            </table>

            <div style="font-size:13px; font-weight:bold; color:#4338ca; text-transform:uppercase; margin:12px 0 6px;">
                VI. TOP DỊCH VỤ CẬN LÂM SÀNG PHỔ BIẾN (${Math.min(15, clsList.length)} DỊCH VỤ)
            </div>
            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; font-size:11.5px; margin-bottom:16px;">
                <thead>
                    <tr style="background:#4f46e5; color:#ffffff; font-weight:bold;">
                        <th style="padding:7px; border:1px solid #4338ca; width:40px;">STT</th>
                        <th style="padding:7px; border:1px solid #4338ca; width:100px;">Mã DV CLS</th>
                        <th style="padding:7px; border:1px solid #4338ca; text-align:left;">Tên Dịch Vụ Cận Lâm Sàng</th>
                        <th style="padding:7px; border:1px solid #4338ca; width:100px;">Số Lượt</th>
                        <th style="padding:7px; border:1px solid #4338ca; text-align:right; width:140px;">Tổng Giá Trị (VNĐ)</th>
                    </tr>
                </thead>
                <tbody>${clsRows}</tbody>
            </table>

            <table width="100%" cellpadding="0" cellspacing="0" style="width:100%; border-collapse:collapse; margin-top:16px; font-size:12px; page-break-inside:avoid;">
                <tr>
                    <td colspan="4" style="text-align:center; padding:8px; vertical-align:top;">
                        <b>NGƯỜI LẬP BÁO CÁO</b><br/>
                        <span style="font-size:10.5px; color:#64748b; font-style:italic;">(Ký, ghi rõ họ tên)</span><br/><br/><br/>
                        <b style="color:#0f766e;">${escapeAdminHtml(reporterName)}</b>
                    </td>
                    <td colspan="5" style="text-align:center; padding:8px; vertical-align:top;">
                        <span style="font-size:10.5px; font-style:italic;">Đà Nẵng, ${escapeAdminHtml(ngayKy)}</span><br/>
                        <b>GIÁM ĐỐC TRUNG TÂM Y TẾ DUYỆT</b><br/>
                        <span style="font-size:10.5px; color:#64748b; font-style:italic;">(Ký tên, đóng dấu)</span><br/><br/><br/>
                        <b>TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU</b>
                    </td>
                </tr>
            </table>
        </div>
    `;
}

function exportAdminStatisticsExcel() {
    if (!cachedAdminStats) {
        alert("⚠️ Chưa có dữ liệu thống kê để xuất!");
        return;
    }

    const range = cachedAdminStats.range || {};
    const bodyHtml = buildAdminStatisticsReportHtml(cachedAdminStats);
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
                            <x:Name>Bao_Cao_Doanh_Thu</x:Name>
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
    link.download = `Bao_Cao_Doanh_Thu_Thong_Ke_${range.period || "all"}_${range.ref_date || "now"}.xls`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportAdminStatisticsPdf() {
    if (!cachedAdminStats) {
        alert("⚠️ Chưa có dữ liệu thống kê để xuất PDF!");
        return;
    }

    const range = cachedAdminStats.range || {};
    const bodyHtml = buildAdminStatisticsReportHtml(cachedAdminStats);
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
            <title>Bao_Cao_Doanh_Thu_Thong_Ke_${range.period || "all"}_${range.ref_date || "now"} - TTYT Phường Hải Châu</title>
            <style>
                @page { size: A4 landscape; margin: 12mm; }
                body { font-family: Arial, sans-serif; background: #fff; color: #0f172a; margin: 0; padding: 12px; }
                thead { display: table-header-group; }
                tr { break-inside: avoid; page-break-inside: avoid; }
                .pdf-toolbar {
                    display: flex; align-items: center; justify-content: space-between; gap: 12px;
                    padding: 10px 14px; margin-bottom: 14px; border-radius: 10px;
                    background: #ecfdf5; border: 1px solid #6ee7b7; font-size: 12px;
                }
                .pdf-toolbar button {
                    padding: 8px 16px; border-radius: 8px; border: 0; cursor: pointer;
                    background: #059669; color: #fff; font-weight: 700; font-size: 12px;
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
                    <b>Xuất PDF Báo Cáo Số Tiền Bệnh Viện Kiếm Được & Thống Kê (${escapeAdminHtml(range.label || "")})</b> —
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