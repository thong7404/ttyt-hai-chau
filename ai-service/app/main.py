import os
import io
import re
import json
import time
import unicodedata
import urllib.request
from datetime import datetime, timedelta
from typing import List, Optional, Union
import chromadb
from PIL import Image
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile, File, Form
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from google import genai
from google.genai import types

APP_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(os.path.dirname(APP_DIR))
load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv(os.path.join(ROOT_DIR, "backend", ".env"))

GEMINI_API_KEY = (
    os.getenv("GEMINI_API_KEY")
    or os.getenv("GOOGLE_API_KEY")
    or ""
).strip()

LARAVEL_API_URL = (os.getenv("LARAVEL_API_URL") or "http://127.0.0.1:8000/api").rstrip("/")
CHROMA_DB_PATH = os.getenv("CHROMA_DB_PATH") or os.path.join(ROOT_DIR, "ai-training", "chroma_db")
os.makedirs(CHROMA_DB_PATH, exist_ok=True)

ai_client = genai.Client(
    api_key=GEMINI_API_KEY,
    http_options={"api_version": "v1beta"}
)
chroma_client = chromadb.PersistentClient(path=CHROMA_DB_PATH)
collection = chroma_client.get_or_create_collection(name="tri_thuc_y_te_hai_chau")

app = FastAPI(title="AI Service - Trung tâm Y tế Phường Hải Châu")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5500",
        "http://127.0.0.1:5500",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "*"
    ],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# =====================================================================
# THÔNG TIN CÔNG KHAI DÀNH CHO KHÁCH HÀNG & BỆNH NHÂN TRÊN WEBSITE
# (CHỈ CHỨA THÔNG TIN PHỤC VỤ NGƯỜI BỆNH — KHÔNG CHỨA THÔNG TIN NỘI BỘ/CƠ MẬT)
# =====================================================================
WEBSITE_PUBLIC_KNOWLEDGE = """
=== THÔNG TIN CÔNG KHAI WEBSITE TRUNG TÂM Y TẾ PHƯỜNG HẢI CHÂU ===
1. Thông tin liên hệ chính thức của Trung tâm:
   - Tên đơn vị: Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng (trực thuộc Sở Y tế TP. Đà Nẵng).
   - Địa chỉ: Phường Hải Châu, TP. Đà Nẵng.
   - Đường dây nóng / Tổng đài & Cấp cứu 24/7: (0236) 3822 292.
   - Email liên hệ chính thức: ttythaichau@danang.gov.vn.
   - Khung giờ khám 3 ca chuẩn 24/7:
     * Ca Sáng: 07:00 - 11:30 (Khám BHYT & Sàng lọc).
     * Ca Chiều: 13:00 - 16:30 (Khám chuyên khoa phối hợp).
     * Ca Đêm: 16:30 - 07:00 sáng hôm sau (Cấp cứu & Trực đêm 24/7).

2. Các tiện ích trên Website dành cho Khách vãng lai & Bệnh nhân:
   - Xem thông tin giới thiệu, dịch vụ khám chữa bệnh, danh sách chuyên khoa kèm giá khám niêm yết, đội ngũ bác sĩ chuyên khoa, tin tức y tế và hướng dẫn đi khám.
   - Tra cứu hồ sơ bệnh án điện tử: Bấm nút "Tra cứu bệnh án" trên thanh menu đầu trang (hoặc khung tra cứu trên trang chủ), nhập Mã hồ sơ (HS...), Mã bệnh nhân (BN...), Họ tên, Số CCCD/VNeID hoặc Số thẻ BHYT, có thể lọc theo Chuyên khoa và Ngày khám để xem lại kết quả khám, sinh hiệu, kết quả & ảnh cận lâm sàng, đơn thuốc và chi phí.
   - Đặt lịch hẹn khám trực tuyến: Điền khung "Đăng Ký Lịch Hẹn Khám" trên trang chủ (chọn Chuyên khoa -> Bác sĩ -> Ngày có lịch trực -> Ca khám -> nhập triệu chứng) hoặc nhắn "Hãy đặt lịch cho tôi" trong khung Chat AI. Lưu ý: cần đăng nhập tài khoản Bệnh nhân để lưu lịch hẹn và nhận mã ưu tiên.
   - Đăng ký & Đăng nhập tài khoản: Đăng ký bằng Gmail xác thực mã OTP 6 số (nếu trước đó từng khám trực tiếp tại quầy, khi đăng ký đúng CCCD/VNeID hoặc SĐT/BHYT hệ thống tự động đồng bộ bệnh án cũ).
   - Cổng Tài khoản Bệnh nhân: Cập nhật thông tin cá nhân (VNeID, thẻ BHYT, tiền sử dị ứng), đổi mật khẩu, xem lịch sử khám bệnh, theo dõi/hủy lịch hẹn và nhận thông báo qua chuông & Gmail.

3. Quy trình khám chữa bệnh BHYT & Dịch vụ 4 bước tại Trung tâm:
   - Bước 1 (Đăng ký lịch / Đến khám): Đặt lịch trực tuyến nhận số thứ tự ưu tiên hoặc đến trực tiếp Quầy Tiếp đón P101.
   - Bước 2 (Tiếp đón & Khám sàng lọc tại Phòng P101): Xuất trình thẻ BHYT hoặc CCCD gắn chip/VNeID để quét nhận diện tự động, nhận số thứ tự và đo 6 chỉ số sinh hiệu (Mạch, Nhiệt độ, Huyết áp, Nhịp thở, Cân nặng, Chiều cao).
   - Bước 3 (Khám lâm sàng & Cận lâm sàng): Vào phòng Bác sĩ chuyên khoa. Nếu cần xét nghiệm/chụp chiếu (Siêu âm, X-Quang, CT, MRI, Nội soi, Điện tâm đồ...), bệnh nhân nộp phí dịch vụ CLS tại Quầy Kế toán P104 rồi thực hiện tại Khu Cận lâm sàng (P201 - P206), sau đó quay lại Bác sĩ đọc kết quả, kết luận chẩn đoán và kê đơn thuốc.
   - Bước 4 (Thanh toán viện phí & Nhận thuốc): Thanh toán viện phí tại Quầy Kế toán P104 qua Cổng VNPay, Ví VNeID hoặc Tiền mặt; thẻ BHYT đúng tuyến được Quỹ BHYT hỗ trợ 80% (bệnh nhân đồng chi trả 20%), xuất hóa đơn điện tử gửi về Gmail, sau đó nhận thuốc tại Quầy Dược P105.
"""

# =====================================================================
# BỘ ĐỌC DỮ LIỆU CÔNG KHAI TỪ MYSQL (CHỈ LẤY DỮ LIỆU PHỤC VỤ KHÁCH HÀNG)
# TUYỆT ĐỐI KHÔNG NẠP SĐT/EMAIL NHÂN VIÊN, DOANH THU, THỐNG KÊ TÀI CHÍNH, BỆNH NHÂN
# =====================================================================
_DB_CACHE = {
    "timestamp": 0.0,
    "snapshot": None
}
DB_CACHE_TTL_SECONDS = 30.0


def _strip_accents(text: str) -> str:
    if not text:
        return ""
    s = str(text).replace("đ", "d").replace("Đ", "D")
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return s.lower().strip()


def _format_vnd(amount) -> str:
    try:
        return f"{int(round(float(amount or 0))):,}".replace(",", ".") + "đ"
    except Exception:
        return "0đ"


def _shift_code_to_label(ca_truc: str) -> str:
    code = (ca_truc or "").strip()
    if code == "Toi":
        code = "Chieu"
    mapping = {
        "Sang": "Ca Sáng (07:00 - 11:30)",
        "Chieu": "Ca Chiều (13:00 - 16:30)",
        "Dem": "Ca Đêm (16:30 - 07:00)"
    }
    return mapping.get(code, "Ca Sáng (07:00 - 11:30)")


def _fetch_json(url: str, timeout: float = 8.0):
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _build_public_snapshot_from_raw(
    raw_depts,
    raw_rooms,
    raw_users,
    raw_schedules,
    raw_cls,
    raw_meds,
    prebuilt_doctors=None,
    booking_schedules=None,
    dept_mapping=None,
    ai_docs_rows=None
) -> dict:
    primary_room_by_khoa = {}
    rooms_by_khoa = {}
    public_rooms = []
    for r in raw_rooms or []:
        mk = str(r.get("ma_khoa") or "")
        so_phong = str(r.get("so_phong") or "")
        loai_phong = str(r.get("loai_phong") or "")
        rooms_by_khoa.setdefault(mk, []).append(r)
        if mk not in primary_room_by_khoa and loai_phong in ("PhongKhamBS", "PhongCLS"):
            primary_room_by_khoa[mk] = so_phong
        public_rooms.append({
            "so_phong": so_phong,
            "ten_phong": str(r.get("ten_phong") or ""),
            "loai_phong": loai_phong,
            "ma_khoa": mk
        })

    departments = []
    dept_by_code = {}
    valid_booking_values = []
    for d in raw_depts or []:
        mk = str(d.get("ma_khoa") or "")
        ten = str(d.get("ten_khoa") or "").strip()
        mo_ta = str(d.get("mo_ta_chuyen_mon") or "").strip()
        gia = float(d.get("gia_kham") or 0)
        so_phong = str(d.get("so_phong") or "") or primary_room_by_khoa.get(mk) or (
            str(rooms_by_khoa[mk][0].get("so_phong")) if rooms_by_khoa.get(mk) else "P102"
        )
        booking_val = str(d.get("booking_value") or f"{ten} ({so_phong})")
        item = {
            "ma_khoa": mk,
            "ten_khoa": ten,
            "mo_ta_chuyen_mon": mo_ta,
            "gia_kham": gia,
            "gia_kham_text": _format_vnd(gia),
            "so_phong": so_phong,
            "booking_value": booking_val
        }
        departments.append(item)
        dept_by_code[mk] = item
        valid_booking_values.append(booking_val)

    # CHỈ giữ thông tin công khai của Bác sĩ (Tên, Khoa, Phòng, Chuyên môn) — TUYỆT ĐỐI KHÔNG lấy SĐT, Email, CCCD hay nhân viên khác
    doctors = []
    doctors_by_khoa = {}
    source_docs = prebuilt_doctors if prebuilt_doctors is not None else [
        u for u in (raw_users or [])
        if (u.get("vai_tro") == "BacSi" or u.get("chuc_vu") == "BacSi") and u.get("trang_thai") != "DaKhoa"
    ]
    for u in source_docs:
        mk = str(u.get("ma_khoa") or "")
        doc_item = {
            "ma_nhan_vien": str(u.get("ma_nhan_vien") or ""),  # chỉ dùng nội bộ cho auto-fill đặt lịch
            "ho_ten": str(u.get("ho_ten") or "").strip(),
            "ma_khoa": mk,
            "ten_khoa": str(u.get("ten_khoa") or (dept_by_code.get(mk, {}).get("ten_khoa", ""))),
            "so_phong": str(u.get("so_phong") or (dept_by_code.get(mk, {}).get("so_phong", ""))),
            "chuyen_mon": str(u.get("chuyen_mon") or "Bác sĩ chuyên khoa").strip()
        }
        doctors.append(doc_item)
        doctors_by_khoa.setdefault(mk, []).append(doc_item)

    today_str = datetime.now().strftime("%Y-%m-%d")
    end_7d_str = (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d")

    schedule_source = booking_schedules if booking_schedules else (raw_schedules or [])
    upcoming_doctor_schedules = []
    for s in schedule_source:
        ngay = str(s.get("ngay_lam_viec") or s.get("ngay") or "")[:10]
        if not ngay or ngay < today_str or ngay > end_7d_str:
            continue
        if not booking_schedules and s.get("vai_tro") and s.get("vai_tro") != "BacSi" and s.get("chuc_vu") != "BacSi":
            continue
        ca_raw = str(s.get("ca_truc") or "Sang")
        max_slots = int(s.get("so_luong_bn_toi_da") or 30)
        used_slots = int(s.get("so_da_nhan") or s.get("so_lich_hen") or 0)
        left_slots = int(s.get("so_con_lai")) if s.get("so_con_lai") is not None else max(0, max_slots - used_slots)
        upcoming_doctor_schedules.append({
            "ngay": ngay,
            "ca_truc": ca_raw,
            "ca_label": _shift_code_to_label(ca_raw),
            "ma_nhan_vien": str(s.get("ma_nhan_vien") or ""),
            "ten_bac_si": str(s.get("ten_nhan_su") or s.get("ten_bac_si") or ""),
            "so_phong": str(s.get("so_phong") or ""),
            "ma_khoa": str(s.get("ma_khoa") or ""),
            "ten_khoa": str(s.get("ten_khoa") or ""),
            "so_con_lai": left_slots,
            "da_kin_lich": bool(s.get("da_kin_lich")) or (left_slots <= 0)
        })

    upcoming_doctor_schedules.sort(key=lambda x: (x["ngay"], x["ca_truc"], x["ten_khoa"]))

    # Danh mục CLS công khai
    public_cls = [
        {
            "ma_dich_vu_cls": str(c.get("ma_dich_vu_cls") or ""),
            "ten_dich_vu_cls": str(c.get("ten_dich_vu_cls") or ""),
            "so_phong": str(c.get("so_phong") or "P201"),
            "don_gia_cls": float(c.get("don_gia_cls") or 0)
        }
        for c in (raw_cls or [])
    ]

    # Danh mục thuốc công khai (chỉ báo Còn thuốc / Tạm hết, không lộ tồn kho nội bộ chi tiết)
    public_meds = [
        {
            "ma_thuoc": str(m.get("ma_thuoc") or ""),
            "ten_thuoc": str(m.get("ten_thuoc") or ""),
            "hoat_chat": str(m.get("hoat_chat") or "-"),
            "don_vi_tinh": str(m.get("don_vi_tinh") or ""),
            "don_gia_thuoc": float(m.get("don_gia_thuoc") or 0),
            "con_hang": int(m.get("so_luong_ton_kho") or 0) > 0,
            "so_luong_ton_kho": int(m.get("so_luong_ton_kho") or 0)  # chỉ dùng cho API doctor-consult nội bộ
        }
        for m in (raw_meds or [])
    ]

    return {
        "loaded": len(departments) > 0,
        "fetched_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "departments": departments,
        "dept_by_code": dept_by_code,
        "valid_booking_values": valid_booking_values,
        "rooms": public_rooms,
        "doctors": doctors,
        "doctors_by_khoa": doctors_by_khoa,
        "cls_services": public_cls,
        "medicines": public_meds,
        "upcoming_schedules": upcoming_doctor_schedules,
        "dept_mapping": dept_mapping or {},
        "ai_docs_rows": ai_docs_rows or []
    }


def parse_frontend_db_snapshot(raw_json: Optional[str]) -> Optional[dict]:
    if not raw_json or not raw_json.strip():
        return None
    try:
        parsed = json.loads(raw_json)
        if not isinstance(parsed, dict) or not parsed.get("departments"):
            return None
        snap = _build_public_snapshot_from_raw(
            raw_depts=parsed.get("departments") or [],
            raw_rooms=parsed.get("rooms") or [],
            raw_users=None,
            raw_schedules=parsed.get("upcoming_schedules") or [],
            raw_cls=parsed.get("cls_services") or [],
            raw_meds=parsed.get("medicines") or [],
            prebuilt_doctors=parsed.get("doctors") or []
        )
        return snap if snap.get("loaded") else None
    except Exception as e:
        print("Cảnh báo đọc db_snapshot_json từ frontend:", e)
        return None


def _fetch_public_snapshot_from_laravel() -> Optional[dict]:
    candidate_bases = []
    for base in [
        LARAVEL_API_URL,
        "http://127.0.0.1:8000/api",
        "http://localhost:8000/api",
        "http://host.docker.internal:8000/api",
        "http://backend:8000/api"
    ]:
        clean = base.rstrip("/")
        if clean not in candidate_bases:
            candidate_bases.append(clean)

    for base_url in candidate_bases:
        try:
            overview = _fetch_json(f"{base_url}/admin/overview-data", timeout=8.0)
            if not isinstance(overview, dict) or overview.get("status") != "success":
                continue

            booking_scheds = None
            try:
                bk_res = _fetch_json(f"{base_url}/booking-schedules", timeout=6.0)
                if isinstance(bk_res, dict) and bk_res.get("status") == "success" and isinstance(bk_res.get("schedules"), list):
                    booking_scheds = bk_res.get("schedules")
            except Exception:
                pass

            dept_mapping = {}
            try:
                mp_res = _fetch_json(f"{base_url}/admin/department-catalog-mapping", timeout=6.0)
                if isinstance(mp_res, dict) and mp_res.get("status") == "success":
                    dept_mapping = mp_res
            except Exception:
                pass

            ai_docs_rows = []
            try:
                td_res = _fetch_json(f"{base_url}/tables-manager/TAI_LIEU_HUAN_LUYEN_AI", timeout=5.0)
                if isinstance(td_res, list):
                    ai_docs_rows = td_res
                elif isinstance(td_res, dict):
                    rows = td_res.get("rows") or td_res.get("data") or []
                    if isinstance(rows, list):
                        ai_docs_rows = rows
            except Exception:
                pass

            snapshot = _build_public_snapshot_from_raw(
                raw_depts=overview.get("departments") or [],
                raw_rooms=overview.get("rooms") or [],
                raw_users=overview.get("users") or [],
                raw_schedules=overview.get("schedules") or [],
                raw_cls=overview.get("cls_services") or [],
                raw_meds=overview.get("medicines") or [],
                booking_schedules=booking_scheds,
                dept_mapping=dept_mapping,
                ai_docs_rows=ai_docs_rows
            )
            if snapshot.get("loaded"):
                return snapshot
        except Exception as e:
            print(f"Không kết nối được {base_url}/admin/overview-data: {e}")

    return None


def get_live_db_snapshot(force_refresh: bool = False, frontend_snapshot_json: Optional[str] = None) -> dict:
    now_ts = time.time()
    if (
        not force_refresh
        and _DB_CACHE["snapshot"] is not None
        and _DB_CACHE["snapshot"].get("loaded")
        and (now_ts - _DB_CACHE["timestamp"]) < DB_CACHE_TTL_SECONDS
    ):
        return _DB_CACHE["snapshot"]

    laravel_snap = _fetch_public_snapshot_from_laravel()
    if laravel_snap and laravel_snap.get("loaded"):
        _DB_CACHE["timestamp"] = time.time()
        _DB_CACHE["snapshot"] = laravel_snap
        return laravel_snap

    front_snap = parse_frontend_db_snapshot(frontend_snapshot_json)
    if front_snap and front_snap.get("loaded"):
        _DB_CACHE["timestamp"] = time.time()
        _DB_CACHE["snapshot"] = front_snap
        return front_snap

    if _DB_CACHE["snapshot"] is not None:
        return _DB_CACHE["snapshot"]

    return {
        "loaded": False,
        "fetched_at": None,
        "departments": [],
        "dept_by_code": {},
        "valid_booking_values": [],
        "rooms": [],
        "doctors": [],
        "doctors_by_khoa": {},
        "cls_services": [],
        "medicines": [],
        "upcoming_schedules": [],
        "dept_mapping": {},
        "ai_docs_rows": []
    }


def build_public_db_grounding_context(db: dict) -> str:
    """
    Chỉ xây dựng ngữ cảnh CÔNG KHAI phục vụ khách hàng/bệnh nhân.
    KHÔNG BAO GIỜ đưa SĐT/email nhân viên, mật khẩu, tài khoản nội bộ, doanh thu, hóa đơn, hay dữ liệu bệnh nhân khác vào prompt.
    """
    if not db.get("loaded"):
        return WEBSITE_PUBLIC_KNOWLEDGE.strip() + "\n\n(Hiện chưa tải được danh mục MySQL trực tiếp.)"

    lines = [WEBSITE_PUBLIC_KNOWLEDGE.strip()]

    lines.append(f"\n=== 1. DANH SÁCH {len(db['departments'])} CHUYÊN KHOA, PHÒNG KHÁM & GIÁ KHÁM NIÊM YẾT ===")
    for d in db["departments"]:
        docs_in_dept = db["doctors_by_khoa"].get(d["ma_khoa"], [])
        doc_names = ", ".join(doc["ho_ten"] for doc in docs_in_dept) if docs_in_dept else "Bác sĩ trực theo ca"
        lines.append(
            f"- \"{d['booking_value']}\" | Giá khám: {d['gia_kham_text']} (BHYT hỗ trợ 80%) | "
            f"Chuyên môn: {d['mo_ta_chuyen_mon']} | Bác sĩ: {doc_names}"
        )

    lines.append(f"\n=== 2. ĐỘI NGŨ {len(db['doctors'])} BÁC SĨ CHUYÊN KHOA (THÔNG TIN CÔNG KHAI) ===")
    for doc in db["doctors"]:
        lines.append(
            f"- {doc['ho_ten']} | Khoa: {doc['ten_khoa']} (Phòng {doc['so_phong']}) | Chuyên môn: {doc['chuyen_mon']}"
        )

    lines.append(f"\n=== 3. DANH MỤC {len(db['cls_services'])} DỊCH VỤ CẬN LÂM SÀNG & BẢNG GIÁ ===")
    cls_name_by_id = {}
    for c in db["cls_services"]:
        cid = c["ma_dich_vu_cls"]
        cname = c["ten_dich_vu_cls"]
        cls_name_by_id[cid] = cname
        lines.append(
            f"- {cname} | Phòng {c['so_phong']} | Đơn giá: {_format_vnd(c['don_gia_cls'])}"
        )

    lines.append(f"\n=== 4. DANH MỤC {len(db['medicines'])} THUỐC BHYT TẠI QUẦY DƯỢC P105 ===")
    med_name_by_id = {}
    for m in db["medicines"]:
        mid = m["ma_thuoc"]
        mname = m["ten_thuoc"]
        med_name_by_id[mid] = mname
        status_txt = "Có sẵn tại Quầy Dược" if m["con_hang"] else "Tạm hết tại kho (mua ngoài)"
        lines.append(
            f"- {mname} (Hoạt chất: {m['hoat_chat']}) | ĐVT: {m['don_vi_tinh']} | Giá tham khảo: {_format_vnd(m['don_gia_thuoc'])} | {status_txt}"
        )

    dept_mapping = db.get("dept_mapping") or {}
    cls_map = dept_mapping.get("cls_map") or dept_mapping.get("khoa_cls") or {}
    if isinstance(cls_map, dict) and cls_map:
        lines.append("\n=== 5. CÁC DỊCH VỤ CẬN LÂM SÀNG PHỔ BIẾN THEO CHUYÊN KHOA ===")
        for d in db["departments"]:
            c_ids = cls_map.get(d["ma_khoa"]) or []
            if c_ids:
                c_names = ", ".join(cls_name_by_id.get(str(x), str(x)) for x in c_ids[:8])
                lines.append(f"- {d['ten_khoa']}: {c_names}")

    scheds = db.get("upcoming_schedules") or []
    if scheds:
        lines.append("\n=== 6. LỊCH TRỰC KHÁM BÁC SĨ CÔNG KHAI (7 NGÀY TỚI) ===")
        grouped = {}
        for s in scheds:
            key = (s["ngay"], s["ca_truc"])
            slot_txt = "Đã kín lịch" if s.get("da_kin_lich") else "Còn nhận lịch"
            grouped.setdefault(key, []).append(f"{s['ten_bac_si']} ({s['ten_khoa']} - {s['so_phong']}, {slot_txt})")
        for (ngay, ca), entries in list(grouped.items())[:21]:
            lines.append(f"- Ngày {ngay} | {_shift_code_to_label(ca)}: " + "; ".join(entries[:12]))

    ai_docs = db.get("ai_docs_rows") or []
    if ai_docs:
        safe_docs = []
        for row in ai_docs[:8]:
            title = str(row.get("tieu_de_tai_lieu") or "").strip()
            content = str(row.get("noi_dung_van_ban") or "").strip()
            low = _strip_accents(title + " " + content)
            if not title or not content or "45.000" in content:
                continue
            if any(k in low for k in ["doanh thu", "mat khau", "tai khoan admin", "so dien thoai ca nhan"]):
                continue
            safe_docs.append(f"- {title}: {content[:350]}")
        if safe_docs:
            lines.append("\n=== 7. TÀI LIỆU HƯỚNG DẪN Y KHOA CÔNG KHAI ===")
            lines.extend(safe_docs)

    return "\n".join(lines)


def get_embedding(text: str):
    res = ai_client.models.embed_content(
        model="gemini-embedding-001",
        contents=text
    )
    return res.embeddings[0].values


def query_knowledge_base(query_text: str, n_results: int = 4):
    """Truy vấn ChromaDB và tự lọc bỏ tài liệu lỗi thời hoặc chứa dữ liệu nhạy cảm nội bộ."""
    try:
        total_items = collection.count()
        if total_items == 0:
            return "", []
        actual_k = min(n_results, total_items)
        query_vector = get_embedding(query_text)
        results = collection.query(query_embeddings=[query_vector], n_results=actual_k)
        raw_docs = results["documents"][0] if results.get("documents") else []
        raw_sources = results["metadatas"][0] if results.get("metadatas") else []

        clean_docs = []
        clean_sources = []
        for idx, doc in enumerate(raw_docs):
            doc_str = doc or ""
            doc_lower = doc_str.lower()
            meta = raw_sources[idx] if idx < len(raw_sources) else {}
            phan_loai = str((meta or {}).get("phan_loai") or "")
            if (
                "45.000" in doc_lower
                or "13:30 - 19:00" in doc_lower
                or "13:30-19:00" in doc_lower
                or phan_loai in ("NhanSuNoiBo", "TongQuanCSDL")
                or "sđt: 0" in doc_lower
            ):
                continue
            clean_docs.append(doc_str)
            clean_sources.append(meta)

        return "\n".join(clean_docs), clean_sources
    except Exception as e:
        print("Cảnh báo truy vấn ChromaDB:", e)
        return "", []


# =====================================================================
# BỘ LỌC BẢO MẬT: CHẶN TUYỆT ĐỐI YÊU CẦU THÔNG TIN CƠ MẬT / NỘI BỘ
# =====================================================================
def detect_confidential_request(message: str) -> Optional[str]:
    """
    Phát hiện và từ chối lịch sự mọi yêu cầu hỏi thông tin cơ mật / nội bộ:
    - Thông tin cá nhân của bác sĩ / nhân viên y tế (SĐT, email riêng, CCCD, địa chỉ, lương, tài khoản, mật khẩu)
    - Doanh thu, lợi nhuận, tài chính, báo cáo thu chi, thống kê nội bộ của bệnh viện
    - Thông tin / bệnh án của bệnh nhân khác qua khung chat
    - Cấu trúc CSDL nội bộ, danh sách bảng, API key, mật khẩu hệ thống
    """
    msg_ascii = _strip_accents(message)

    # 1. Yêu cầu doanh thu / tài chính / thống kê nội bộ bệnh viện
    revenue_kws = [
        "doanh thu", "loi nhuan", "thu chi", "tong thu", "tien kiem duoc",
        "bao cao tai chinh", "bao cao doanh thu", "thong ke doanh thu",
        "thong ke benh vien", "tong tien vien phi", "quy bhyt benh vien",
        "luong bac si", "luong nhan vien", "muc luong", "chi phi van hanh",
        "ngan sach", "so tien benh vien", "thu nhap cua benh vien", "thu nhap bac si"
    ]
    if any(k in msg_ascii for k in revenue_kws):
        return (
            "🔒 **Xin lỗi, thông tin về doanh thu, tài chính và báo cáo thống kê nội bộ của Trung tâm Y tế là thông tin bảo mật**, "
            "không được phép cung cấp qua khung trò chuyện khách hàng.\n\n"
            "Tôi có thể hỗ trợ bạn tra cứu các thông tin công khai phục vụ khám chữa bệnh như:\n"
            "- **Bảng giá khám** của các chuyên khoa và **bảng giá dịch vụ Cận lâm sàng**.\n"
            "- **Quyền lợi BHYT (hỗ trợ 80%)** và hình thức thanh toán (**VNPay, Ví VNeID, Tiền mặt**).\n"
            "- **Tư vấn triệu chứng sức khỏe**, gợi ý chuyên khoa, lịch trực bác sĩ và đặt lịch khám trực tuyến."
        )

    # 2. Yêu cầu thông tin cá nhân của nhân viên / bác sĩ / điều dưỡng / dược sĩ / kế toán / admin
    staff_target_kws = [
        "bac si", "bs ", "bs.", "nhan vien", "dieu duong", "y ta",
        "ky thuat vien", "ktv", "duoc si", "ke toan", "thu ngan",
        "quan tri", "admin", "giam doc", "truong khoa", "truong ca", "nhan su"
    ]
    private_field_kws = [
        "so dien thoai", "sdt", "dien thoai", "so phone", "so may", "lien lac rieng",
        "zalo", "facebook", "fb", "email", "gmail", "cccd", "cmnd", "vneid",
        "dia chi nha", "nha o dau", "que quan", "ngay sinh", "tuoi", "mat khau",
        "password", "tai khoan", "stk", "so tai khoan", "ngan hang", "thong tin ca nhan",
        "thong tin rieng", "thong tin noi bo", "ho so nhan vien", "danh sach nhan vien",
        "danh sach tai khoan", "ma nhan vien"
    ]
    if any(t in msg_ascii for t in staff_target_kws) and any(p in msg_ascii for p in private_field_kws):
        return (
            "🔒 **Xin lỗi, tôi không được phép cung cấp thông tin cá nhân hoặc thông tin nội bộ của bác sĩ và nhân viên y tế** "
            "(như số điện thoại riêng, email cá nhân, CCCD/VNeID, địa chỉ, tài khoản...) nhằm đảm bảo chính sách bảo mật của Trung tâm.\n\n"
            "Để liên hệ làm việc hoặc đặt lịch khám với bác sĩ tại **TTYT Phường Hải Châu**, bạn vui lòng sử dụng kênh chính thức:\n"
            "- **Đường dây nóng / Tổng đài 24/7:** **(0236) 3822 292**\n"
            "- **Email chính thức:** **ttythaichau@danang.gov.vn**\n"
            "- **Đặt lịch trực tiếp:** Chọn chuyên khoa và bác sĩ mong muốn ngay tại khung **Đăng Ký Lịch Hẹn Khám** trên trang chủ (hoặc nhắn tôi tên chuyên khoa để xem lịch trực khám công khai)."
        )

    # 3. Yêu cầu kỹ thuật nội bộ / bảo mật hệ thống / CSDL / dữ liệu bệnh nhân khác
    secret_system_kws = [
        "mat khau", "password", "api key", "secret key", "hash secret", "file .env",
        "cau truc csdl", "co so du lieu co bao nhieu bang", "danh sach bang mysql",
        "ten cac bang", "dump database", "tat ca benh nhan", "danh sach benh nhan",
        "thong tin benh nhan khac", "sdt benh nhan", "so dien thoai benh nhan",
        "cccd benh nhan", "vneid benh nhan", "benh an cua nguoi khac", "ho so cua ong", "ho so cua ba"
    ]
    if any(k in msg_ascii for k in secret_system_kws):
        return (
            "🔒 **Xin lỗi, tôi không thể cung cấp thông tin cơ mật của hệ thống hoặc dữ liệu cá nhân của bệnh nhân khác** qua khung chat nhằm bảo vệ quyền riêng tư và an toàn dữ liệu y tế.\n\n"
            "- Nếu bạn muốn xem **hồ sơ bệnh án của chính mình**, vui lòng bấm nút **Tra cứu bệnh án** trên thanh menu đầu trang hoặc **Đăng nhập** vào tài khoản Bệnh nhân.\n"
            "- Cần hỗ trợ trực tiếp, vui lòng gọi Tổng đài 24/7: **(0236) 3822 292**."
        )

    return None


def check_user_booking_intent(user_message: str) -> bool:
    msg_lower = (user_message or "").lower().strip()
    booking_keywords = [
        "đặt lịch", "đặt hẹn", "đăng ký khám", "đăng ký lịch",
        "tạo lịch", "lên lịch", "muốn đặt", "đặt giúp",
        "đặt cho tôi", "lập phiếu", "đặt khám"
    ]
    return any(kw in msg_lower for kw in booking_keywords)


def is_greeting_only(user_message: str) -> bool:
    clean_msg = re.sub(r"[^\w\s]", "", (user_message or "").lower()).strip()
    greetings = {
        "xin chào", "chào", "chào bạn", "chào bác sĩ", "chào ad",
        "hi", "hello", "alo", "ơi", "bác sĩ ơi", "chào ạ", "xin chao", "chao ban"
    }
    return clean_msg in greetings


def _clean_person_name_ascii(full_name: str) -> str:
    s = re.sub(r"\([^)]*\)", " ", str(full_name or ""))
    s = re.sub(r"\b(BS\.?CKII|BS\.?CKI|ThS\.?BS|TS\.?BS|PGS\.?TS|BS)\b\.?", " ", s, flags=re.IGNORECASE)
    s = re.sub(r"[^A-Za-zÀ-ỹ\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return _strip_accents(s)


def find_matching_public_doctors(message: str, db: dict) -> list:
    """Chỉ tìm thông tin CÔNG KHAI của Bác sĩ (Tên, Khoa, Phòng, Chuyên môn, Lịch khám) khi khách hỏi."""
    docs_pool = db.get("doctors") or []
    if not docs_pool:
        return []

    msg_ascii = _strip_accents(message)
    msg_tokens = set(re.findall(r"[a-z0-9]+", msg_ascii))
    common_surnames = {
        "nguyen", "tran", "le", "pham", "hoang", "huynh", "phan", "vu", "vo", "dang",
        "bui", "do", "ho", "ngo", "duong", "ly", "thi", "van", "minh", "duc",
        "ngoc", "thanh", "quoc", "hoai", "hong", "kim", "kieu", "thu"
    }

    scored = []
    for doc in docs_pool:
        clean_name = _clean_person_name_ascii(doc.get("ho_ten") or "")
        parts = [p for p in clean_name.split() if len(p) >= 2]
        if not parts:
            continue
        score = 0
        if clean_name and clean_name in msg_ascii:
            score += 80
        elif len(parts) >= 2 and " ".join(parts[-2:]) in msg_ascii:
            score += 60
        else:
            given = parts[-1]
            if given in msg_tokens and (len(given) >= 3 or given in {"an", "vy", "my", "ha", "tu", "vu", "ky", "ly"}):
                if given not in common_surnames or any(p in msg_tokens for p in parts[:-1]):
                    score += 35
        if score > 0:
            scored.append((score, doc))

    if not scored:
        return []
    scored.sort(key=lambda x: x[0], reverse=True)
    top_sc = scored[0][0]
    return [doc for sc, doc in scored if sc >= top_sc - 15][:5]


def is_symptom_or_health_query(message: str) -> bool:
    msg_ascii = _strip_accents(message)
    symptom_kws = [
        "dau", "nhuc", "sot", "ho ", "ho,", "ho.", "bi ho", "cam", "cum", "chong mat",
        "buon non", "non", "tieu chay", "tao bon", "ngua", "man do", "noi me day",
        "sung", "bam tim", "bong gan", "trat khop", "te bi", "kho tho", "nghet mui",
        "so mui", "chay mau", "met moi", "mat ngu", "viem", "di ung", "vet thuong",
        "nhin mo", "do mat", "u tai", "khan tieng", "da day", "huyet ap", "tim dap",
        "co giat", "ngat", "chan thuong", "gay xuong", "trieu chung", "benh", "kham khoa nao",
        "thi phai lam sao", "lam sao het", "cach giam", "so cuu"
    ]
    return any(k in msg_ascii for k in symptom_kws)


def find_best_department_from_db(text: str, db: dict) -> Optional[dict]:
    depts = db.get("departments") or []
    if not depts:
        return None

    msg = (text or "").lower()

    for d in depts:
        short_name = re.sub(r"^khoa\s+", "", d["ten_khoa"].lower()).strip()
        if d["ten_khoa"].lower() in msg or short_name in msg or d["ma_khoa"].lower() in msg or d["so_phong"].lower() in msg:
            return d

    keyword_rules = [
        ("KH012", ["cấp cứu", "ngất", "khó thở dữ dội", "đau ngực dữ dội", "co giật", "phản vệ", "chấn thương nặng", "gãy xương hở", "chảy máu nhiều"]),
        ("KH002", ["họng", "ho ", "ho,", "ho.", "amidan", "xoang", "tai ", "ù tai", "đau tai", "nghẹt mũi", "sổ mũi", "viêm mũi", "khàn tiếng", "chảy máu cam"]),
        ("KH004", ["cơ xương khớp", "xương khớp", "đau tay", "đau chân", "đau vai", "đau khớp", "khớp", "xương", "cột sống", "thắt lưng", "đau lưng", "cổ tay", "cánh tay", "khớp gối", "gout", "tê bì", "thoái hóa", "bong gân", "trật khớp", "đau mỏi"]),
        ("KH005", ["châm cứu", "bấm huyệt", "xoa bóp", "phục hồi chức năng", "vật lý trị liệu", "y học cổ truyền", "cổ vai gáy"]),
        ("KH006", ["tiểu phẫu", "cắt chỉ", "thay băng", "áp xe", "vết thương", "sỏi thận", "sỏi tiết niệu", "ngoại khoa", "rách da"]),
        ("KH007", ["thai", "bầu", "phụ khoa", "kinh nguyệt", "sản khoa", "kế hoạch hóa"]),
        ("KH008", ["trẻ em", "em bé", "bé ", "nhi khoa", "tiêm chủng trẻ"]),
        ("KH009", ["răng", "nướu", "lợi", "nha chu", "cao răng", "sâu răng", "nhổ răng"]),
        ("KH010", ["mắt", "nhìn mờ", "đỏ mắt", "cận thị", "khúc xạ", "thủy tinh thể", "nhãn áp", "kết mạc"]),
        ("KH011", ["da liễu", "ngứa da", "mẩn đỏ", "nấm da", "mề đay", "zona", "thủy đậu", "sốt xuất huyết", "phát ban", "dị ứng da"]),
        ("KH003", ["x-quang", "siêu âm", "xét nghiệm", "mri", "ct scanner", "nội soi", "điện tâm đồ", "ecg", "cận lâm sàng"]),
        ("KH001", ["huyết áp", "tim mạch", "đau đầu", "chóng mặt", "tiểu đường", "đái tháo đường", "dạ dày", "thượng vị", "đau bụng", "sốt", "mệt mỏi", "buồn nôn"])
    ]
    dept_by_code = db.get("dept_by_code") or {}
    for code, keywords in keyword_rules:
        if code in dept_by_code and any(k in msg for k in keywords):
            return dept_by_code[code]

    best_dept = None
    best_score = 0
    for d in depts:
        desc_tokens = [w for w in re.split(r"[\s,.;:/()-]+", d["mo_ta_chuyen_mon"].lower()) if len(w) >= 3]
        score = sum(1 for w in desc_tokens if w in msg)
        if score > best_score:
            best_score = score
            best_dept = d
    if best_dept and best_score > 0:
        return best_dept

    return dept_by_code.get("KH001") or depts[0]


def build_initial_care_guidance(dept_code: str, symptom_text: str) -> tuple:
    guidance_map = {
        "KH004": (
            [
                "**Nghỉ ngơi và giảm tải vùng đau:** Tạm ngừng các hoạt động mang vác nặng, xoay vặn hoặc tì đè mạnh lên vùng tay/chân/khớp đang đau.",
                "**Chườm đúng cách:** Nếu mới đau do va chạm, bong gân hoặc có sưng nóng (trong 24–48 giờ đầu), hãy **chườm lạnh 15–20 phút/lần** (bọc đá qua khăn mềm, ngày 3–4 lần) và kê cao vùng đau; nếu đau mỏi cơ âm ỉ kéo dài không sưng nóng, có thể **chườm ấm nhẹ** giúp giãn cơ.",
                "**Theo dõi và tránh xử trí sai:** Không tự ý nắn bóp mạnh, đắp lá thuốc không rõ nguồn gốc hoặc tự mua thuốc giảm đau/kháng viêm kê đơn khi chưa có chỉ định của bác sĩ."
            ],
            "Sưng to nhanh, bầm tím lan rộng, biến dạng khớp/xương, tê bì hoặc mất cảm giác bàn tay/ngón tay, không thể cử động được hoặc đau tăng dữ dội sau tai nạn/té ngã."
        ),
        "KH002": (
            [
                "**Làm dịu niêm mạc họng/mũi:** Súc miệng bằng nước muối sinh lý 0,9% 2–3 lần/ngày, uống nhiều nước ấm (có thể dùng nước ấm pha mật ong đối với người lớn).",
                "**Nghỉ ngơi và giữ ấm:** Giữ ấm vùng cổ, hạn chế đồ uống quá lạnh, khói bụi, thuốc lá và hạn chế nói to khi đang khàn tiếng.",
                "**Theo dõi thân nhiệt:** Đo nhiệt độ cơ thể định kỳ; không tự ý dùng kháng sinh khi chưa được bác sĩ thăm khám xác định nguyên nhân."
            ],
            "Khó thở, nuốt nghẹn không uống được nước, sốt cao liên tục trên 39°C không hạ, ho ra máu hoặc đau tai dữ dội kèm chảy dịch."
        ),
        "KH001": (
            [
                "**Nghỉ ngơi nơi thoáng mát:** Nằm nghỉ, tránh gắng sức hoặc thay đổi tư thế đột ngột; uống đủ nước (hoặc dung dịch oresol nếu có sốt/mất nước).",
                "**Theo dõi chỉ số cơ bản:** Đo nhiệt độ, huyết áp (nếu có máy đo tại nhà) và ghi lại thời điểm khởi phát, mức độ triệu chứng để báo cho bác sĩ.",
                "**Ăn uống nhẹ nhàng:** Chọn thức ăn mềm, dễ tiêu, tránh rượu bia, cà phê và không tự ý dùng thuốc kê đơn khi chưa rõ nguyên nhân."
            ],
            "Đau tức ngực dữ dội, khó thở, yếu liệt tay chân, nói khó, lơ mơ/ngất xỉu, đau bụng dữ dội hoặc sốt cao kéo dài không đáp ứng hạ sốt."
        ),
        "KH011": (
            [
                "**Giữ vùng da sạch và khô thoáng:** Rửa nhẹ nhàng bằng nước sạch hoặc nước muối sinh lý, mặc quần áo rộng thoáng, tránh gãi làm trầy xước nhiễm trùng.",
                "**Ngưng tác nhân nghi ngờ:** Tạm ngưng mỹ phẩm, hóa chất hoặc thực phẩm nghi gây kích ứng; có thể chườm mát nhẹ để dịu ngứa.",
                "**Tránh tự bôi thuốc không rõ thành phần:** Không tự ý bôi thuốc chứa corticoid mạnh hoặc đắp lá dân gian lên vùng da tổn thương."
            ],
            "Phát ban/mề đay lan nhanh toàn thân kèm sưng môi, sưng mí mắt, khó thở, chóng mặt (nghi sốc phản vệ) hoặc vết loét mưng mủ, sốt cao."
        ),
        "KH009": (
            [
                "**Vệ sinh nhẹ nhàng:** Súc miệng bằng nước muối ấm pha loãng sau ăn để làm sạch thức ăn giắt kẽ răng và giảm sưng nướu.",
                "**Giảm đau tạm thời:** Chườm lạnh ngoài má vùng đau 10–15 phút, tránh nhai đồ quá cứng, quá nóng hoặc quá lạnh bên hàm đau.",
                "**Không tự xử lý tại nhà:** Không chọc vỡ ổ sưng/mủ nướu và không tự mua kháng sinh khi chưa có đơn bác sĩ."
            ],
            "Sưng mặt/má lan rộng, sốt cao, khó há miệng, khó nuốt hoặc chảy máu chân răng kéo dài không cầm."
        ),
        "KH010": (
            [
                "**Để mắt nghỉ ngơi:** Hạn chế nhìn màn hình điện thoại/máy tính, nhỏ rửa nhẹ bằng nước muối sinh lý nhỏ mắt (NaCl 0,9% chuyên dụng).",
                "**Tuyệt đối không dụi mắt:** Rửa tay sạch trước khi chạm vùng quanh mắt, tháo kính áp tròng (nếu đang đeo).",
                "**Không tự ý mua thuốc nhỏ mắt chứa corticoid** vì có thể làm nặng thêm tổn thương giác mạc hoặc tăng nhãn áp."
            ],
            "Giảm/mất thị lực đột ngột, đau nhức mắt dữ dội kèm buồn nôn, dị vật/hóa chất bắn vào mắt hoặc chấn thương trực tiếp vùng mắt."
        ),
        "KH012": (
            [
                "**Giữ bình tĩnh và đặt người bệnh ở tư thế an toàn:** Nằm nơi thoáng khí, nới lỏng quần áo vùng cổ/ngực; nếu bất tỉnh nhưng còn thở thì đặt nằm nghiêng an toàn.",
                "**Liên hệ hỗ trợ y tế ngay lập tức:** Gọi ngay đường dây nóng Cấp cứu 24/7 **(0236) 3822 292** hoặc **115**.",
                "**Không tự ý cho uống nước/thuốc** khi người bệnh đang lơ mơ, co giật hoặc khó thở nặng."
            ],
            "Tình huống có dấu hiệu cấp cứu nguy hiểm — cần đưa đến ngay **Khoa Cấp Cứu - Hồi Sức Tích Cực (Phòng P114)** càng sớm càng tốt."
        )
    }

    default_care = (
        [
            "**Nghỉ ngơi và theo dõi triệu chứng:** Tạm ngưng hoạt động gắng sức, giữ tinh thần thoải mái và ghi chú thời điểm, mức độ triệu chứng.",
            "**Chăm sóc an toàn tại nhà:** Uống đủ nước, ăn uống nhẹ nhàng và giữ vệ sinh sạch sẽ vùng bị ảnh hưởng.",
            "**Tránh tự ý dùng thuốc kê đơn:** Không tự mua kháng sinh hoặc thuốc điều trị đặc hiệu trước khi được bác sĩ thăm khám."
        ],
        "Triệu chứng tăng nặng nhanh, sốt cao kéo dài, khó thở, đau dữ dội, chảy máu không cầm hoặc có dấu hiệu choáng/ngất."
    )
    return guidance_map.get(dept_code, default_care)


def find_next_schedule_for_dept(dept: dict, db: dict) -> tuple:
    today_str = datetime.now().strftime("%Y-%m-%d")
    if not dept:
        return today_str, "Ca Sáng (07:00 - 11:30)", None

    for s in db.get("upcoming_schedules") or []:
        if (s["ten_khoa"] == dept["ten_khoa"] or s["so_phong"] == dept["so_phong"]) and not s.get("da_kin_lich"):
            return s["ngay"], s["ca_label"], s["ma_nhan_vien"]
    for s in db.get("upcoming_schedules") or []:
        if s["ten_khoa"] == dept["ten_khoa"] or s["so_phong"] == dept["so_phong"]:
            return s["ngay"], s["ca_label"], s["ma_nhan_vien"]
    return today_str, "Ca Sáng (07:00 - 11:30)", None


def normalize_booking_suggestion(suggestion: Optional[dict], db: dict, fallback_text: str) -> Optional[dict]:
    if not suggestion or not isinstance(suggestion, dict):
        return None

    raw_ck = str(suggestion.get("chuyen_khoa") or "").strip()
    valid_values = db.get("valid_booking_values") or []
    matched_dept = None

    if raw_ck in valid_values:
        for d in db.get("departments") or []:
            if d["booking_value"] == raw_ck:
                matched_dept = d
                break
    else:
        matched_dept = find_best_department_from_db(raw_ck or fallback_text, db)

    if not matched_dept:
        return None

    next_date, next_shift, next_doc = find_next_schedule_for_dept(matched_dept, db)
    today_str = datetime.now().strftime("%Y-%m-%d")

    valid_shifts = {
        "Ca Sáng (07:00 - 11:30)",
        "Ca Chiều (13:00 - 16:30)",
        "Ca Đêm (16:30 - 07:00)"
    }
    raw_shift = str(suggestion.get("ca_kham") or "").strip()
    ca_kham = raw_shift if raw_shift in valid_shifts else next_shift

    raw_date = str(suggestion.get("ngay_hen") or "").strip()[:10]
    ngay_hen = raw_date if (re.match(r"^\d{4}-\d{2}-\d{2}$", raw_date) and raw_date >= today_str) else next_date

    return {
        "auto_fill": True,
        "ma_khoa": matched_dept["ma_khoa"],
        "chuyen_khoa": matched_dept["booking_value"],
        "ma_nhan_vien": suggestion.get("ma_nhan_vien") or next_doc,
        "ca_kham": ca_kham,
        "ngay_hen": ngay_hen,
        "trieu_chung_tom_tat": str(suggestion.get("trieu_chung_tom_tat") or fallback_text).strip()
    }


def build_db_triage_fallback(message: str, history_text: str, wants_booking: bool, db: dict, image_count: int = 0):
    # 0. Chặn tuyệt đối thông tin cơ mật (SĐT nhân viên, doanh thu, thống kê nội bộ, bệnh nhân khác)
    confidential_reply = detect_confidential_request(message)
    if confidential_reply:
        return confidential_reply, None

    msg = (message or "").lower().strip()
    msg_ascii = _strip_accents(msg)

    if is_greeting_only(msg) and image_count == 0:
        dept_count = len(db.get("departments") or [])
        reply = (
            f"Xin chào bạn! 👋 Tôi là **Bác sĩ Trợ lý AI** của **Trung tâm Y tế Phường Hải Châu**.\n\n"
            f"Trung tâm hiện có **{dept_count} chuyên khoa** hoạt động 3 ca mỗi ngày. "
            f"Bạn có thể mô tả triệu chứng để tôi hướng dẫn cách xử trí ban đầu và gợi ý chuyên khoa, hoặc hỏi về **bảng giá khám, dịch vụ Cận lâm sàng, đội ngũ bác sĩ & lịch trực khám, quy trình BHYT/VNPay và cách tra cứu bệnh án** nhé!"
        )
        return reply, None

    # 1. Hướng dẫn tra cứu bệnh án
    if any(k in msg for k in ["tra cứu bệnh án", "xem hồ sơ bệnh án", "tìm bệnh án", "xem kết quả khám"]):
        return (
            "📋 **Hướng dẫn Tra cứu Hồ sơ Bệnh án trên Website TTYT Phường Hải Châu:**\n"
            "1. Bấm nút **Tra cứu bệnh án** ngay trên thanh menu đầu trang (hoặc dùng khung **Tra Cứu Hồ Sơ Bệnh Án Điện Tử** trên trang chủ).\n"
            "2. Nhập **Mã hồ sơ (HS...)**, **Mã bệnh nhân (BN...)**, **Họ và tên**, **Số CCCD/VNeID** hoặc **Số thẻ BHYT**.\n"
            "3. Có thể lọc thêm theo **Chuyên khoa**, **Ngày khám** rồi bấm **Tra cứu hồ sơ** để xem sinh hiệu, kết quả & ảnh cận lâm sàng, đơn thuốc và chi phí.",
            None
        )

    # 2. Liên hệ chính thức của Trung tâm (KHÔNG tiết lộ SĐT riêng nhân viên)
    if any(k in msg_ascii for k in ["hotline", "so dien thoai benh vien", "so dien thoai trung tam", "tong dai", "dia chi", "lien he"]) and not wants_booking:
        return (
            "📞 **Thông tin liên hệ chính thức của Trung tâm Y tế Phường Hải Châu:**\n"
            "- **Đường dây nóng / Cấp cứu 24/7:** **(0236) 3822 292**\n"
            "- **Email chính thức:** **ttythaichau@danang.gov.vn**\n"
            "- **Địa chỉ:** Phường Hải Châu, TP. Đà Nẵng.\n"
            "- **Giờ làm việc 3 ca 24/7:** Sáng (**07:00 – 11:30**), Chiều (**13:00 – 16:30**), Đêm (**16:30 – 07:00**).",
            None
        )

    # 3. Quy trình khám, giờ làm việc, thanh toán VNPay/BHYT, chức năng website cho khách
    if any(k in msg for k in ["quy trình", "giờ làm việc", "mấy giờ", "thanh toán", "vnpay", "bhyt", "cách đăng ký", "website có gì", "chức năng của web"]) and not wants_booking:
        return (
            "🏥 **Thông tin & Quy trình khám chữa bệnh tại TTYT Phường Hải Châu:**\n"
            "- **Giờ làm việc 3 ca 24/7:** Ca Sáng (**07:00 – 11:30**), Ca Chiều (**13:00 – 16:30**), Ca Đêm (**16:30 – 07:00**).\n"
            "- **Đường dây nóng / Cấp cứu 24/7:** **(0236) 3822 292** • Email: **ttythaichau@danang.gov.vn**.\n"
            "- **Quy trình khám 4 bước:**\n"
            "  1. **Đặt lịch trực tuyến** trên trang chủ (hoặc qua Chatbot AI) để nhận số ưu tiên.\n"
            "  2. **Tiếp đón & Khám sàng lọc (Phòng P101):** Xuất trình thẻ BHYT/CCCD gắn chip hoặc VNeID để tiếp nhận và đo 6 chỉ số sinh hiệu.\n"
            "  3. **Khám chuyên khoa & Cận lâm sàng (P201–P206):** Bác sĩ thăm khám, chỉ định CLS (nếu cần), đọc kết quả và kê đơn thuốc.\n"
            "  4. **Thanh toán & Nhận thuốc:** Thanh toán tại **Quầy Kế toán P104** qua **VNPay, Ví VNeID hoặc Tiền mặt** (thẻ BHYT đúng tuyến được hỗ trợ **80%**, nhận hóa đơn điện tử qua Gmail), sau đó nhận thuốc tại **Quầy Dược P105**.",
            None
        )

    if not db.get("loaded"):
        return (
            "⚠️ Hiện chưa tải được danh mục chuyên khoa từ hệ thống. Bạn vui lòng thử lại sau ít giây hoặc gọi Tổng đài 24/7 **(0236) 3822 292**.",
            None
        )

    # 4. Tra cứu thông tin CÔNG KHAI của 1 bác sĩ cụ thể (chỉ Khoa, Phòng, Chuyên môn, Lịch khám — KHÔNG SĐT/Email)
    if not wants_booking and any(k in msg_ascii for k in ["bac si", "bs ", "bs."]):
        matched_docs = find_matching_public_doctors(message, db)
        if matched_docs:
            lines = ["👨‍⚕️ **Thông tin công khai của Bác sĩ tại TTYT Phường Hải Châu:**"]
            for doc in matched_docs:
                my_scheds = [
                    s for s in (db.get("upcoming_schedules") or [])
                    if s.get("ma_nhan_vien") == doc.get("ma_nhan_vien")
                ][:3]
                sched_str = ""
                if my_scheds:
                    sched_items = ", ".join(
                        f"{s['ngay']} ({s['ca_label']} — {'Đã kín lịch' if s.get('da_kin_lich') else 'Còn nhận lịch'})"
                        for s in my_scheds
                    )
                    sched_str = f"\n  - **Lịch khám gần nhất:** {sched_items}"
                lines.append(
                    f"- **{doc['ho_ten']}**\n"
                    f"  - **Chuyên khoa / Phòng:** **{doc['ten_khoa']}** (Phòng **{doc['so_phong']}**)\n"
                    f"  - **Chuyên môn:** {doc['chuyen_mon']}{sched_str}"
                )
            lines.append("\n👉 Bạn có thể đặt lịch trực tiếp với bác sĩ ngay trên trang chủ hoặc gọi Tổng đài **(0236) 3822 292**.")
            return "\n".join(lines), None

    # 5. Danh sách chuyên khoa & giá khám
    if any(k in msg for k in ["có những khoa nào", "danh sách khoa", "các chuyên khoa", "giá khám", "bảng giá khám"]) and not wants_booking:
        lines = [f"🏥 **Danh sách {len(db['departments'])} Chuyên khoa & Giá khám niêm yết tại TTYT Phường Hải Châu:**"]
        for d in db["departments"]:
            lines.append(f"- **{d['ten_khoa']}** (Phòng **{d['so_phong']}**) — Giá khám: **{d['gia_kham_text']}**")
        lines.append("\n💳 Thẻ BHYT đúng tuyến được hỗ trợ thanh toán **80%**. Bạn muốn đặt lịch khám khoa nào?")
        return "\n".join(lines), None

    # 6. Danh mục & bảng giá Cận lâm sàng
    if any(k in msg for k in ["giá siêu âm", "giá x-quang", "giá chụp", "giá xét nghiệm", "giá mri", "giá ct", "dịch vụ cận lâm sàng", "bảng giá cls"]) and not wants_booking:
        matched_cls = [c for c in db["cls_services"] if any(w in c["ten_dich_vu_cls"].lower() for w in re.split(r"\s+", msg) if len(w) >= 3)]
        target_list = matched_cls if matched_cls else db["cls_services"][:15]
        lines = ["🔬 **Bảng giá Dịch vụ Cận lâm sàng niêm yết tại TTYT Phường Hải Châu:**"]
        for c in target_list:
            lines.append(f"- **{c['ten_dich_vu_cls']}** (Phòng **{c['so_phong']}**) — Đơn giá: **{_format_vnd(c['don_gia_cls'])}**")
        return "\n".join(lines), None

    # 7. Danh mục thuốc công khai
    if any(k in msg for k in ["danh mục thuốc", "giá thuốc", "có thuốc", "quầy dược"]) and not wants_booking:
        matched_meds = [m for m in db["medicines"] if any(w in m["ten_thuoc"].lower() or w in m["hoat_chat"].lower() for w in re.split(r"\s+", msg) if len(w) >= 3)]
        target_meds = matched_meds if matched_meds else db["medicines"][:15]
        lines = ["💊 **Danh mục Thuốc BHYT tham khảo tại Quầy Dược P105:**"]
        for m in target_meds:
            stt = "Có sẵn" if m["con_hang"] else "Tạm hết"
            lines.append(f"- **{m['ten_thuoc']}** ({m['hoat_chat']}) — Giá tham khảo: **{_format_vnd(m['don_gia_thuoc'])}** ({stt})")
        lines.append("\n⚠️ Việc kê đơn và sử dụng thuốc cần có chỉ định trực tiếp từ Bác sĩ sau khi thăm khám.")
        return "\n".join(lines), None

    # 8. Danh sách đội ngũ bác sĩ công khai
    if any(k in msg for k in ["bác sĩ nào", "danh sách bác sĩ", "đội ngũ bác sĩ", "lịch trực"]) and not wants_booking:
        lines = [f"👨‍⚕️ **Đội ngũ Bác sĩ chuyên khoa tại TTYT Phường Hải Châu ({len(db['doctors'])} bác sĩ):**"]
        for d in db["departments"]:
            docs_d = db["doctors_by_khoa"].get(d["ma_khoa"], [])
            if docs_d:
                lines.append(f"- **{d['ten_khoa']} ({d['so_phong']}):** " + ", ".join(x["ho_ten"] for x in docs_d))
        return "\n".join(lines), None

    # 9. Câu hỏi không thuộc triệu chứng & không đặt lịch -> trả lời giới thiệu phạm vi hỗ trợ (không in nhầm sơ cứu)
    if not wants_booking and image_count == 0 and not is_symptom_or_health_query(message):
        return (
            "🤖 Tôi là **Bác sĩ Trợ lý AI của TTYT Phường Hải Châu**. Tôi có thể hỗ trợ bạn:\n"
            "- **Tư vấn triệu chứng sức khỏe:** Hướng dẫn cách xử trí an toàn ban đầu tại nhà trước, cảnh báo dấu hiệu nặng và gợi ý chuyên khoa phù hợp.\n"
            "- **Thông tin khám bệnh công khai:** Danh sách chuyên khoa, bảng giá khám, dịch vụ Cận lâm sàng, đội ngũ bác sĩ & lịch trực khám, quy trình BHYT/VNPay và hướng dẫn tra cứu bệnh án của bạn.\n"
            "- **Đặt lịch khám trực tuyến:** Nhắn *\"Hãy đặt lịch cho tôi\"* kèm triệu chứng hoặc chuyên khoa mong muốn.",
            None
        )

    # 10. LUỒNG TƯ VẤN TRIỆU CHỨNG: LUÔN ĐƯA HƯỚNG GIẢI QUYẾT TRƯỚC -> DẤU HIỆU CẢNH BÁO -> GIỚI THIỆU KHOA
    combined_symptom = message if not wants_booking else (history_text or message)
    dept = find_best_department_from_db(combined_symptom, db)
    if not dept:
        return "Hiện tôi chưa tìm thấy chuyên khoa phù hợp. Vui lòng mô tả rõ hơn triệu chứng của bạn nhé.", None

    care_steps, red_flags = build_initial_care_guidance(dept["ma_khoa"], combined_symptom)
    care_text = "\n".join(f"- {step}" for step in care_steps)

    docs = db["doctors_by_khoa"].get(dept["ma_khoa"], [])
    docs_text = ", ".join(x["ho_ten"] for x in docs[:3]) if docs else "Bác sĩ trực chuyên khoa"
    next_date, next_shift, next_doc = find_next_schedule_for_dept(dept, db)
    img_note = f" (đã nhận {image_count} ảnh đính kèm)" if image_count > 0 else ""

    if wants_booking:
        reply = (
            f"🩺 **1. Hướng xử trí & lưu ý trước khi đến khám:**\n"
            f"{care_text}\n\n"
            f"🏥 **2. Thông tin đặt lịch chuyên khoa phù hợp:**\n"
            f"- **Chuyên khoa chỉ định:** **{dept['booking_value']}** (Giá khám niêm yết: **{dept['gia_kham_text']}**, BHYT hỗ trợ 80%).\n"
            f"- **Bác sĩ phụ trách:** {docs_text}.\n"
            f"- **Lịch khám gần nhất:** Ngày **{next_date}** • **{next_shift}**.\n\n"
            f"📋 Tôi đã điền sẵn **Phiếu Đặt Lịch Khám** bên dưới để bạn xác nhận!"
        )
        suggestion = {
            "auto_fill": True,
            "ma_khoa": dept["ma_khoa"],
            "chuyen_khoa": dept["booking_value"],
            "ma_nhan_vien": next_doc,
            "ca_kham": next_shift,
            "ngay_hen": next_date,
            "trieu_chung_tom_tat": combined_symptom[:200]
        }
    else:
        reply = (
            f"🩺 **1. Hướng giải quyết & chăm sóc sơ bộ ban đầu tại nhà:**\n"
            f"{care_text}\n\n"
            f"⚠️ **2. Dấu hiệu cảnh báo cần đi khám / cấp cứu ngay:**\n"
            f"- {red_flags} Nếu gặp các dấu hiệu này, hãy đến ngay **Khoa Cấp Cứu - Hồi Sức Tích Cực (P114)** hoặc gọi **(0236) 3822 292**.\n\n"
            f"🏥 **3. Gợi ý chuyên khoa khám tại TTYT Phường Hải Châu:**\n"
            f"- **Chuyên khoa phù hợp:** **{dept['booking_value']}** — Giá khám: **{dept['gia_kham_text']}** (BHYT hỗ trợ 80%).\n"
            f"- **Phạm vi khám:** {dept['mo_ta_chuyen_mon']}.\n"
            f"- **Bác sĩ phụ trách:** {docs_text}.\n"
            f"- **Lịch trực gần nhất:** Ngày **{next_date}** • **{next_shift}**.\n"
            f"- **Thủ tục:** Ghé **Quầy Tiếp đón & Sàng lọc (Phòng P101)** để kiểm tra VNeID/BHYT và đo sinh hiệu{img_note}.\n\n"
            f"👉 Nếu bạn muốn đặt lịch khám ngay, hãy nhắn **\"Hãy đặt lịch cho tôi\"** nhé!"
        )
        suggestion = None

    return reply, suggestion


@app.get("/api/ai/db-sync-status")
def get_db_sync_status():
    db = get_live_db_snapshot(force_refresh=True)
    return {
        "loaded": db["loaded"],
        "fetched_at": db["fetched_at"],
        "departments_count": len(db["departments"]),
        "rooms_count": len(db["rooms"]),
        "doctors_count": len(db["doctors"]),
        "cls_services_count": len(db["cls_services"]),
        "medicines_count": len(db["medicines"]),
        "upcoming_schedules_count": len(db["upcoming_schedules"]),
        "chromadb_docs_count": collection.count(),
        "privacy_guard": "STRICT_PUBLIC_ONLY"
    }


# =====================================================================
# 1. API BỆNH NHÂN / KHÁCH VÃNG LAI CHAT TRIỆU CHỨNG & HỎI THÔNG TIN CÔNG KHAI
# =====================================================================
@app.post("/api/ai/triage-chat")
async def triage_chat(
    message: str = Form("Hãy phân tích các hình ảnh triệu chứng này giúp tôi"),
    history_json: str = Form("[]"),
    db_snapshot_json: Optional[str] = Form(default=None),
    user_context_json: Optional[str] = Form(default=None),
    symptom_images: Optional[List[UploadFile]] = File(default=None)
):
    # BƯỚC 0 (CHẶN CỨNG TRƯỚC KHI GỌI AI): Từ chối mọi yêu cầu thông tin cơ mật / SĐT nhân viên / doanh thu
    confidential_reply = detect_confidential_request(message)
    if confidential_reply and not symptom_images:
        return {
            "reply": confidential_reply,
            "booking_suggestion": None,
            "analyzed_images_count": 0,
            "sources": [],
            "ai_mode": "privacy_guard"
        }

    db = get_live_db_snapshot(frontend_snapshot_json=db_snapshot_json)

    if is_greeting_only(message) and not symptom_images:
        reply_text, _ = build_db_triage_fallback(message, "", False, db, 0)
        return {
            "reply": reply_text,
            "booking_suggestion": None,
            "analyzed_images_count": 0,
            "sources": [],
            "ai_mode": "greeting"
        }

    user_role_label = "Khách vãng lai (chưa đăng nhập)"
    try:
        if user_context_json:
            uctx = json.loads(user_context_json)
            if isinstance(uctx, dict) and uctx.get("is_logged_in"):
                user_role_label = "Bệnh nhân đã đăng nhập"
    except Exception:
        pass

    prev_user_symptoms = ""
    cleaned_history = []
    try:
        hist_list = json.loads(history_json or "[]")
        user_msgs = []
        for m in hist_list[-8:]:
            sender = m.get("nguoi_gui")
            content = str(m.get("noi_dung") or "").strip()
            low = content.lower()
            if sender == "AI" and ("45.000" in low or "chỉ có 2 khoa" in low or "không có thông tin về khoa cơ xương khớp" in low):
                continue
            cleaned_history.append({"nguoi_gui": sender, "noi_dung": content})
            if sender == "NguoiDung" and not check_user_booking_intent(content) and not is_greeting_only(content) and not detect_confidential_request(content):
                user_msgs.append(content)
        prev_user_symptoms = "; ".join(user_msgs[-3:])
    except Exception:
        cleaned_history = []
        prev_user_symptoms = ""

    query_text = message if message.strip() else "Khám bệnh triệu chứng lâm sàng tại khoa phòng nào"
    context_docs, sources = query_knowledge_base(query_text, n_results=4)
    db_context_text = build_public_db_grounding_context(db)

    contents = []
    image_count = 0
    if symptom_images:
        for img_file in symptom_images:
            if img_file.filename:
                try:
                    img_bytes = await img_file.read()
                    pil_img = Image.open(io.BytesIO(img_bytes))
                    contents.append(pil_img)
                    image_count += 1
                except Exception as img_err:
                    print("Lỗi đọc ảnh triệu chứng:", img_err)

    today_str = datetime.now().strftime("%Y-%m-%d")
    wants_booking = check_user_booking_intent(message)
    valid_dept_list_str = "\n".join(f'  * "{v}"' for v in db.get("valid_booking_values") or [])

    prompt = f"""
    Bạn là Bác sĩ Trợ lý AI phục vụ Khách hàng & Bệnh nhân của Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng.

    ================ THÔNG TIN CÔNG KHAI CỦA WEBSITE & DANH MỤC KHÁM CHỮA BỆNH (NGUỒN DUY NHẤT ĐƯỢC PHÉP DÙNG) ================
    {db_context_text}

    ================ TÀI LIỆU Y KHOA CÔNG KHAI BỔ SUNG (CHROMADB) ================
    {context_docs or "(Không có tài liệu bổ sung)"}

    ================ NGỮ CẢNH HỘI THOẠI ================
    Ngày hôm nay: {today_str}
    Đối tượng đang hỏi: {user_role_label}
    Lịch sử trò chuyện gần đây: {json.dumps(cleaned_history, ensure_ascii=False)}
    Tin nhắn hiện tại của người dùng: "{message}"
    Số lượng ảnh đính kèm: {image_count}
    Người dùng đang yêu cầu đặt lịch ngay trong tin nhắn này: {wants_booking}

    ================ QUY TẮC BẢO MẬT & TRẢ LỜI BẮT BUỘC ================
    1. BẢO MẬT TUYỆT ĐỐI (KHÔNG TIẾT LỘ THÔNG TIN CƠ MẬT):
       - TUYỆT ĐỐI KHÔNG tiết lộ thông tin cá nhân/nội bộ của bác sĩ hoặc nhân viên y tế (số điện thoại riêng, email cá nhân, CCCD/VNeID, địa chỉ, lương, tài khoản, mã nhân viên nội bộ).
       - TUYỆT ĐỐI KHÔNG tiết lộ doanh thu, lợi nhuận, báo cáo tài chính, số liệu thu chi, thống kê nội bộ của bệnh viện, cấu trúc cơ sở dữ liệu/tên bảng MySQL, hay hồ sơ/thông tin của bệnh nhân khác.
       - Nếu người dùng hỏi bất kỳ thông tin cơ mật nào kể trên (dù dưới hình thức nào), hãy TỪ CHỐI LỊCH SỰ, nêu rõ đây là thông tin bảo mật và hướng dẫn liên hệ Tổng đài chính thức **(0236) 3822 292** hoặc email **ttythaichau@danang.gov.vn**. TUYỆT ĐỐI KHÔNG chèn phần hướng dẫn sơ cứu vào câu trả lời từ chối bảo mật!

    2. CHỈ CUNG CẤP NHỮNG GÌ KHÁCH HÀNG CẦN KHI ĐI KHÁM TẠI BỆNH VIỆN:
       - Thông tin công khai được phép cung cấp: quy trình khám 4 bước, giờ khám 3 ca, đường dây nóng (0236) 3822 292, cách đặt lịch khám, cách tra cứu bệnh án của chính mình, bảng giá khám các chuyên khoa, bảng giá dịch vụ CLS, danh mục thuốc tham khảo, chính sách BHYT (80%) & thanh toán VNPay/VNeID/Tiền mặt, tên & chuyên môn công khai của bác sĩ và lịch trực khám công khai.
       - KHÔNG tự bịa bất kỳ thông tin nào ngoài dữ liệu công khai ở trên.

    3. BẮT BUỘC ĐƯA HƯỚNG GIẢI QUYẾT TRƯỚC RỒI MỚI GIỚI THIỆU KHOA (CHỈ ÁP DỤNG KHI NGƯỜI DÙNG HỎI VỀ TRIỆU CHỨNG / ĐAU NHỨC / BỆNH LÝ / SỨC KHỎE HOẶC GỬI ẢNH TRIỆU CHỨNG):
       - **PHẦN 1 — HƯỚNG GIẢI QUYẾT & CHĂM SÓC SƠ BỘ BAN ĐẦU TẠI NHÀ (ĐẶT LÊN ĐẦU TIÊN):**
         * Đưa ra 3–4 bước xử trí ban đầu cụ thể, thiết thực, an toàn sát với triệu chứng (VD đau tay: nghỉ ngơi, giảm vận động mạnh, chườm lạnh 15–20 phút nếu mới chấn thương/sưng nóng hoặc chườm ấm nhẹ nếu đau mỏi cơ kéo dài, kê cao tay; nhắc không tự nắn bóp mạnh hay tự mua thuốc kê đơn).
       - **PHẦN 2 — DẤU HIỆU CẢNH BÁO CẦN ĐI KHÁM / CẤP CỨU NGAY:**
         * Nêu ngắn gọn dấu hiệu nặng cần đến ngay **Khoa Cấp Cứu - Hồi Sức Tích Cực (P114)** hoặc gọi **(0236) 3822 292**.
       - **PHẦN 3 — GIỚI THIỆU CHUYÊN KHOA PHÙ HỢP TẠI TTYT PHƯỜNG HẢI CHÂU (ĐẶT Ở PHẦN SAU):**
         * Nêu đúng tên Chuyên khoa + Số phòng + Giá khám niêm yết (BHYT hỗ trợ 80%), tên Bác sĩ phụ trách (chỉ tên & chuyên môn, KHÔNG SĐT riêng), lịch khám gần nhất và thủ tục ghé Quầy Tiếp đón P101.
         * Gợi ý cuối câu: nếu muốn đặt lịch ngay hãy nhắn **"Hãy đặt lịch cho tôi"**.

    4. KHI NGƯỜI DÙNG HỎI THÔNG TIN CÔNG KHAI KHÁC (GIÁ KHÁM, CLS, THUỐC, QUY TRÌNH, LỊCH KHÁM BÁC SĨ, CÁCH TRA CỨU BỆNH ÁN):
       - Trả lời trực tiếp, rõ ràng, ngắn gọn — KHÔNG chèn phần hướng dẫn sơ cứu tại nhà!

    5. CHỐNG LẠC ĐỀ & ĐẶT LỊCH:
       - Chỉ hỗ trợ chủ đề sức khỏe và dịch vụ khám chữa bệnh công khai của TTYT Phường Hải Châu.
       - Chỉ tạo "booking_suggestion" khi wants_booking = True; ngược lại để null.
       - "chuyen_khoa" PHẢI khớp nguyên văn 1 trong các chuỗi:
{valid_dept_list_str}
       - "ca_kham" PHẢI là 1 trong 3 chuỗi:
         * "Ca Sáng (07:00 - 11:30)"
         * "Ca Chiều (13:00 - 16:30)"
         * "Ca Đêm (16:30 - 07:00)"

    Trả về duy nhất 1 JSON hợp lệ:
    {{
      "reply": "Nội dung trả lời tiếng Việt rõ ràng, lịch sự, có định dạng markdown **in đậm** và gạch đầu dòng dễ đọc",
      "booking_suggestion": null hoặc {{
        "auto_fill": true,
        "chuyen_khoa": "Khớp nguyên văn danh sách ở trên",
        "ca_kham": "Ca Sáng (07:00 - 11:30)",
        "ngay_hen": "{today_str}",
        "trieu_chung_tom_tat": "Tóm tắt triệu chứng thực tế"
      }}
    }}
    """
    contents.append(prompt)

    ai_mode = "gemini"
    reply_text = ""
    booking_suggestion = None
    last_err = None

    for model_name in ("gemini-2.5-flash", "gemini-2.0-flash"):
        try:
            response = ai_client.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(
                    response_mime_type="application/json",
                    temperature=0.2
                )
            )
            raw_text = (response.text or "").strip()
            if raw_text.startswith("```"):
                raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.DOTALL).strip()

            parsed_data = json.loads(raw_text)
            reply_text = str(parsed_data.get("reply") or "").strip()
            raw_suggestion = parsed_data.get("booking_suggestion")
            if not reply_text:
                raise ValueError("Gemini trả về reply rỗng")

            if not wants_booking:
                booking_suggestion = None
            else:
                fallback_sym = prev_user_symptoms or message
                booking_suggestion = normalize_booking_suggestion(raw_suggestion, db, fallback_sym)
                if not booking_suggestion:
                    _, booking_suggestion = build_db_triage_fallback(message, prev_user_symptoms, True, db, image_count)
            last_err = None
            break
        except Exception as e:
            last_err = e
            print(f"Cảnh báo Gemini ({model_name}) trong triage_chat:", repr(e))
            continue

    if last_err is not None or not reply_text:
        ai_mode = "fallback"
        reply_text, booking_suggestion = build_db_triage_fallback(message, prev_user_symptoms, wants_booking, db, image_count)

    return {
        "reply": reply_text,
        "booking_suggestion": booking_suggestion,
        "analyzed_images_count": image_count,
        "sources": sources,
        "ai_mode": ai_mode
    }


# =====================================================================
# 2. API CHỤP ẢNH THẺ BHYT / CCCD 2 MẶT TỰ ĐỘNG ĐIỀN FORM (NHÂN VIÊN Y TẾ)
# =====================================================================
@app.post("/api/ai/ocr-bhyt")
async def ocr_bhyt_card(
    front_file: UploadFile = File(...),
    back_file: Optional[UploadFile] = File(default=None),
    card_type: Optional[str] = Form(default=None)
):
    contents = []
    try:
        front_bytes = await front_file.read()
        contents.append(Image.open(io.BytesIO(front_bytes)))

        if back_file and back_file.filename:
            back_bytes = await back_file.read()
            contents.append(Image.open(io.BytesIO(back_bytes)))

        card_hint = f"Loại giấy tờ nhân viên chọn: {card_type}." if card_type else ""
        prompt = f"""
        Đọc hình ảnh Mặt trước (và Mặt sau nếu có) của thẻ Bảo hiểm Y tế (BHYT) hoặc Căn cước công dân / VNeID Việt Nam. {card_hint}
        Trích xuất chính xác thông tin thành JSON chuẩn với các khóa:
        {{
          "vneid": "Số CCCD / Định danh VNeID 12 số (nếu có)",
          "ho_ten": "HỌ VÀ TÊN IN HOA",
          "ngay_sinh": "YYYY-MM-DD",
          "gioi_tinh": "Nam hoặc Nu",
          "so_the_bhyt": "Mã số thẻ BHYT 15 ký tự",
          "han_the_bhyt": "YYYY-MM-DD",
          "noi_dang_ky_bhyt": "Nơi đăng ký khám chữa bệnh ban đầu",
          "noi_dk_kcb_ban_dau": "Nơi đăng ký khám chữa bệnh ban đầu",
          "dia_chi": "Địa chỉ cư trú đầy đủ trên thẻ"
        }}
        Chỉ trả về JSON hợp lệ. Nếu trường nào không có trên ảnh thì để chuỗi rỗng "".
        """
        contents.append(prompt)

        response = ai_client.models.generate_content(
            model="gemini-2.5-flash",
            contents=contents,
            config=types.GenerateContentConfig(response_mime_type="application/json", temperature=0.1)
        )
        return json.loads(response.text)
    except Exception as e:
        print("Cảnh báo OCR BHYT:", e)
        return {
            "status": "error",
            "message": "Không đọc được thông tin từ ảnh thẻ BHYT/CCCD, vui lòng chụp rõ nét hơn hoặc nhập thủ công.",
            "vneid": "",
            "ho_ten": "",
            "ngay_sinh": "",
            "gioi_tinh": "Nam",
            "so_the_bhyt": "",
            "han_the_bhyt": "",
            "noi_dang_ky_bhyt": "TTYT Phường Hải Châu",
            "noi_dk_kcb_ban_dau": "TTYT Phường Hải Châu",
            "dia_chi": ""
        }


# =====================================================================
# 3. API BÁC SĨ HỘI CHẨN NHIỀU ẢNH CẬN LÂM SÀNG, PHÁC ĐỒ & GỢI Ý THUỐC
# =====================================================================
@app.post("/api/ai/doctor-consult")
async def doctor_consult_cls(
    question: str = Form(...),
    tien_su_di_ung: str = Form("Không có"),
    danh_muc_thuoc_kho: str = Form(""),
    cls_image_urls: str = Form("[]"),
    cls_images: Optional[List[UploadFile]] = File(default=None)
):
    phac_do_context, _ = query_knowledge_base(question, n_results=3)

    if not danh_muc_thuoc_kho.strip():
        db = get_live_db_snapshot()
        if db.get("loaded"):
            danh_muc_thuoc_kho = "; ".join(
                f"{m.get('ten_thuoc')} ({m.get('hoat_chat', '')}, tồn: {m.get('so_luong_ton_kho', 0)})"
                for m in db.get("medicines") or []
            )

    contents = []
    loaded_images_count = 0

    if cls_images:
        for img_file in cls_images:
            if img_file.filename:
                try:
                    img_bytes = await img_file.read()
                    pil_img = Image.open(io.BytesIO(img_bytes))
                    contents.append(pil_img.convert("RGB"))
                    loaded_images_count += 1
                except Exception as img_err:
                    print("Cảnh báo đọc file ảnh CLS:", img_err)

    try:
        url_list = json.loads(cls_image_urls or "[]")
        if isinstance(url_list, list):
            for img_url in url_list:
                clean_url = str(img_url or "").strip()
                if not clean_url.startswith(("http://", "https://")):
                    continue
                try:
                    req = urllib.request.Request(
                        clean_url,
                        headers={"User-Agent": "TTYT-HaiChau-HIS/1.0 (https://localhost)"}
                    )
                    with urllib.request.urlopen(req, timeout=12.0) as resp:
                        img_bytes = resp.read()
                    pil_img = Image.open(io.BytesIO(img_bytes))
                    contents.append(pil_img.convert("RGB"))
                    loaded_images_count += 1
                except Exception as url_err:
                    print(f"Cảnh báo tải ảnh CLS từ URL ({clean_url}):", url_err)
    except Exception as parse_err:
        print("Cảnh báo đọc cls_image_urls:", parse_err)

    prompt = f"""
    Bạn là Trợ lý Hội chẩn Y khoa hỗ trợ Bác sĩ tại TTYT Phường Hải Châu.
    - Câu hỏi của Bác sĩ: {question}
    - Tiền sử dị ứng của bệnh nhân: {tien_su_di_ung}
    - Danh mục thuốc HIỆN CÓ trong kho của khoa (CHỈ ĐƯỢC đề xuất thuốc có trong danh sách này): {danh_muc_thuoc_kho}
    - Tài liệu phác đồ nội bộ từ ChromaDB: {phac_do_context}
    - Số lượng hình ảnh Cận lâm sàng đính kèm: {loaded_images_count}

    Quy tắc bắt buộc:
    1. Phân tích chi tiết các chỉ số/hình ảnh từ các ảnh Cận lâm sàng đính kèm (nếu có).
    2. Gợi ý hướng chẩn đoán xác định và phác đồ xử trí bám sát tài liệu nội bộ.
    3. CHỈ đề xuất thuốc nằm trong danh mục thuốc hiện có ở trên và tránh tuyệt đối thuốc bệnh nhân dị ứng. Không tự bịa thuốc ngoài danh mục.
    4. Trình bày rõ ràng, mạch lạc bằng tiếng Việt thuần, không dùng ký hiệu LaTeX như $\\rightarrow$.
    """
    contents.append(prompt)

    last_err = None
    for attempt in range(2):
        try:
            response = ai_client.models.generate_content(
                model="gemini-2.5-flash",
                contents=contents,
                config=types.GenerateContentConfig(temperature=0.15)
            )
            return {
                "ai_consultation": response.text,
                "analyzed_images_count": loaded_images_count,
                "is_fallback": False
            }
        except Exception as e:
            last_err = e
            print(f"Cảnh báo doctor_consult_cls (lần {attempt + 1}):", repr(e))
            if attempt == 0 and ("503" in str(e) or "UNAVAILABLE" in str(e)):
                time.sleep(2.0)
                continue
            break

    return {
        "is_fallback": True,
        "analyzed_images_count": loaded_images_count,
        "error_detail": str(last_err),
        "ai_consultation": (
            f"[Máy chủ Gemini tạm quá tải — Vui lòng bấm gửi lại sau vài giây. Chi tiết: {str(last_err)[:180]}]\n\n"
            f"Gợi ý hội chẩn dự phòng:\n"
            f"1. Lâm sàng & CLS: {question}\n"
            f"2. Lưu ý tiền sử dị ứng: {tien_su_di_ung}\n"
            f"3. Phác đồ đề xuất: Tham khảo danh mục thuốc hiện có trong kho, tránh tuyệt đối nhóm thuốc bệnh nhân dị ứng và hẹn tái khám theo dõi."
        )
    }


# =====================================================================
# 4. API ADMIN ĐỒNG BỘ TÀI LIỆU TỪ BẢNG TAI_LIEU_HUAN_LUYEN_AI VÀO CHROMADB
# =====================================================================
class TrainDocItem(BaseModel):
    ma_tai_lieu: Optional[Union[str, int]] = "TL001"
    ma_nhan_vien: Optional[Union[str, int]] = "NV001"
    tieu_de_tai_lieu: str
    phan_loai_tri_thuc: str
    duong_dan_file_tai_lieu: Optional[str] = ""
    noi_dung_van_ban: Optional[str] = ""
    ten_collection_chromadb: Optional[str] = "tri_thuc_y_te_hai_chau"


class TrainKnowledgeRequest(BaseModel):
    documents: List[TrainDocItem]


@app.post("/api/ai/train-knowledge")
async def train_ai_knowledge_base(req: TrainKnowledgeRequest):
    if not req.documents:
        return {"status": "warning", "message": "Không có tài liệu nào được gửi lên."}

    ids = []
    docs = []
    embeddings = []
    metadatas = []

    for item in req.documents:
        doc_id = f"vec_doc_{item.ma_tai_lieu}_chunk_1"
        full_text = f"[{item.phan_loai_tri_thuc} - {item.tieu_de_tai_lieu}]: {item.noi_dung_van_ban or ''}"

        try:
            vec = get_embedding(full_text)
            ids.append(doc_id)
            docs.append(full_text)
            embeddings.append(vec)
            metadatas.append({
                "ma_tai_lieu": str(item.ma_tai_lieu),
                "ma_nhan_vien": str(item.ma_nhan_vien or "NV001"),
                "tieu_de": item.tieu_de_tai_lieu,
                "phan_loai_tri_thuc": item.phan_loai_tri_thuc,
                "file": item.duong_dan_file_tai_lieu or "",
                "collection": item.ten_collection_chromadb or "tri_thuc_y_te_hai_chau"
            })
        except Exception as embed_err:
            print(f"Lỗi tạo vector cho tài liệu #{item.ma_tai_lieu}:", embed_err)

    if ids:
        collection.upsert(
            ids=ids,
            documents=docs,
            embeddings=embeddings,
            metadatas=metadatas
        )

    get_live_db_snapshot(force_refresh=True)

    return {
        "status": "success",
        "trained_count": len(ids),
        "vector_ids": ids,
        "message": f"Server AI (ChromaDB) đã xử lý đồng bộ {len(req.documents)} tài liệu tri thức y khoa!"
    }
