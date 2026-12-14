import os
import io
import re
import json
import time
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
# BỘ ĐỌC DỮ LIỆU TRỰC TIẾP TỪ MYSQL (LARAVEL API + SNAPSHOT TỪ FRONTEND)
# =====================================================================
_DB_CACHE = {
    "timestamp": 0.0,
    "snapshot": None
}
DB_CACHE_TTL_SECONDS = 30.0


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


def _fetch_json(url: str, timeout: float = 12.0):
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _build_snapshot_from_raw(raw_depts, raw_rooms, raw_users, raw_schedules, raw_cls, raw_meds, prebuilt_doctors=None) -> dict:
    primary_room_by_khoa = {}
    rooms_by_khoa = {}
    for r in raw_rooms or []:
        mk = str(r.get("ma_khoa") or "")
        so_phong = str(r.get("so_phong") or "")
        loai_phong = str(r.get("loai_phong") or "")
        rooms_by_khoa.setdefault(mk, []).append(r)
        if mk not in primary_room_by_khoa and loai_phong in ("PhongKhamBS", "PhongCLS"):
            primary_room_by_khoa[mk] = so_phong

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

    doctors = []
    doctors_by_khoa = {}
    source_docs = prebuilt_doctors if prebuilt_doctors is not None else [
        u for u in (raw_users or [])
        if (u.get("vai_tro") == "BacSi" or u.get("chuc_vu") == "BacSi") and u.get("trang_thai") != "DaKhoa"
    ]
    for u in source_docs:
        mk = str(u.get("ma_khoa") or "")
        doc_item = {
            "ma_nhan_vien": str(u.get("ma_nhan_vien") or u.get("ma_nguoi_dung") or ""),
            "ho_ten": str(u.get("ho_ten") or "").strip(),
            "ma_khoa": mk,
            "ten_khoa": str(u.get("ten_khoa") or (dept_by_code.get(mk, {}).get("ten_khoa", ""))),
            "chuyen_mon": str(u.get("chuyen_mon") or "").strip()
        }
        doctors.append(doc_item)
        doctors_by_khoa.setdefault(mk, []).append(doc_item)

    today_str = datetime.now().strftime("%Y-%m-%d")
    end_7d_str = (datetime.now() + timedelta(days=7)).strftime("%Y-%m-%d")
    upcoming_doctor_schedules = []
    for s in raw_schedules or []:
        ngay = str(s.get("ngay_lam_viec") or s.get("ngay") or "")[:10]
        if not ngay or ngay < today_str or ngay > end_7d_str:
            continue
        if s.get("vai_tro") and s.get("vai_tro") != "BacSi" and s.get("chuc_vu") != "BacSi":
            continue
        ca_raw = str(s.get("ca_truc") or "Sang")
        upcoming_doctor_schedules.append({
            "ngay": ngay,
            "ca_truc": ca_raw,
            "ca_label": _shift_code_to_label(ca_raw),
            "ma_nhan_vien": str(s.get("ma_nhan_vien") or ""),
            "ten_bac_si": str(s.get("ten_nhan_su") or s.get("ten_bac_si") or ""),
            "so_phong": str(s.get("so_phong") or ""),
            "ten_khoa": str(s.get("ten_khoa") or "")
        })

    upcoming_doctor_schedules.sort(key=lambda x: (x["ngay"], x["ca_truc"], x["ten_khoa"]))

    return {
        "loaded": len(departments) > 0,
        "fetched_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "departments": departments,
        "dept_by_code": dept_by_code,
        "valid_booking_values": valid_booking_values,
        "rooms": raw_rooms or [],
        "doctors": doctors,
        "doctors_by_khoa": doctors_by_khoa,
        "cls_services": raw_cls or [],
        "medicines": raw_meds or [],
        "upcoming_schedules": upcoming_doctor_schedules
    }


def parse_frontend_db_snapshot(raw_json: Optional[str]) -> Optional[dict]:
    """Đọc dữ liệu MySQL thật được trang chủ gửi kèm để không bao giờ bị lỗi timeout / Docker host."""
    if not raw_json or not raw_json.strip():
        return None
    try:
        parsed = json.loads(raw_json)
        if not isinstance(parsed, dict) or not parsed.get("departments"):
            return None
        snap = _build_snapshot_from_raw(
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


def get_live_db_snapshot(force_refresh: bool = False, frontend_snapshot_json: Optional[str] = None) -> dict:
    # Ưu tiên 1: Nếu Frontend vừa gửi snapshot MySQL live mới nhất thì dùng ngay & cập nhật cache
    front_snap = parse_frontend_db_snapshot(frontend_snapshot_json)
    if front_snap and front_snap.get("loaded"):
        _DB_CACHE["timestamp"] = time.time()
        _DB_CACHE["snapshot"] = front_snap
        return front_snap

    now_ts = time.time()
    if (
        not force_refresh
        and _DB_CACHE["snapshot"] is not None
        and _DB_CACHE["snapshot"].get("loaded")
        and (now_ts - _DB_CACHE["timestamp"]) < DB_CACHE_TTL_SECONDS
    ):
        return _DB_CACHE["snapshot"]

    # Ưu tiên 2: Thử gọi trực tiếp sang Laravel trên nhiều địa chỉ host khác nhau (Windows local / Docker)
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
            data = _fetch_json(f"{base_url}/admin/overview-data", timeout=12.0)
            if data.get("status") != "success":
                continue
            snapshot = _build_snapshot_from_raw(
                raw_depts=data.get("departments") or [],
                raw_rooms=data.get("rooms") or [],
                raw_users=data.get("users") or [],
                raw_schedules=data.get("schedules") or [],
                raw_cls=data.get("cls_services") or [],
                raw_meds=data.get("medicines") or []
            )
            if snapshot.get("loaded"):
                _DB_CACHE["timestamp"] = time.time()
                _DB_CACHE["snapshot"] = snapshot
                return snapshot
        except Exception as e:
            print(f"Không kết nối được {base_url}/admin/overview-data: {e}")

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
        "upcoming_schedules": []
    }


def build_db_grounding_context(db: dict) -> str:
    if not db.get("loaded"):
        return "KHÔNG KẾT NỐI ĐƯỢC CƠ SỞ DỮ LIỆU MYSQL."

    lines = []
    lines.append("=== 1. THÔNG TIN CHUNG TRUNG TÂM ===")
    lines.append("- Tên: Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng (Sở Y tế TP. Đà Nẵng)")
    lines.append("- Đường dây nóng cấp cứu 24/7: (0236) 3822 292")
    lines.append("- Khung giờ làm việc 3 ca chuẩn: Ca Sáng (07:00 - 11:30) | Ca Chiều (13:00 - 16:30) | Ca Đêm (16:30 - 07:00)")
    lines.append("- Quy trình: Quầy Tiếp đón & Sàng lọc tại Phòng P101; Thu ngân Viện phí (BHYT 80%) tại Phòng P104; Quầy Dược tại Phòng P105.")

    lines.append(f"\n=== 2. DANH SÁCH ĐẦY ĐỦ {len(db['departments'])} CHUYÊN KHOA, PHÒNG KHÁM & GIÁ KHÁM (BẢNG KHOA + PHONG) ===")
    for d in db["departments"]:
        docs_in_dept = db["doctors_by_khoa"].get(d["ma_khoa"], [])
        doc_names = ", ".join(doc["ho_ten"] for doc in docs_in_dept) if docs_in_dept else "Nhân sự trực theo ca"
        lines.append(
            f"- [{d['ma_khoa']}] \"{d['booking_value']}\" | Giá khám: {d['gia_kham_text']} | "
            f"Chuyên môn: {d['mo_ta_chuyen_mon']} | Bác sĩ: {doc_names}"
        )

    lines.append(f"\n=== 3. DANH MỤC {len(db['cls_services'])} DỊCH VỤ CẬN LÂM SÀNG (BẢNG DANH_MUC_CAN_LAM_SANG) ===")
    for c in db["cls_services"]:
        lines.append(
            f"- [{c.get('ma_dich_vu_cls')}] {c.get('ten_dich_vu_cls')} | "
            f"Phòng {c.get('so_phong', 'P201')} | Đơn giá: {_format_vnd(c.get('don_gia_cls'))}"
        )

    lines.append(f"\n=== 4. DANH MỤC {len(db['medicines'])} THUỐC BHYT TỒN KHO (BẢNG DANH_MUC_THUOC) ===")
    for m in db["medicines"]:
        lines.append(
            f"- [{m.get('ma_thuoc')}] {m.get('ten_thuoc')} (Hoạt chất: {m.get('hoat_chat', '-')}) | "
            f"ĐVT: {m.get('don_vi_tinh', '')} | Giá: {_format_vnd(m.get('don_gia_thuoc'))} | Tồn kho: {m.get('so_luong_ton_kho', 0)}"
        )

    scheds = db.get("upcoming_schedules") or []
    if scheds:
        lines.append("\n=== 5. LỊCH TRỰC BÁC SĨ TỪ HÔM NAY ĐẾN 7 NGÀY TỚI (BẢNG LICH_LAM_VIEC) ===")
        grouped = {}
        for s in scheds:
            key = (s["ngay"], s["ca_truc"])
            grouped.setdefault(key, []).append(f"{s['ten_bac_si']} ({s['ten_khoa']} - {s['so_phong']})")
        for (ngay, ca), entries in list(grouped.items())[:21]:
            lines.append(f"- Ngày {ngay} | {_shift_code_to_label(ca)}: " + "; ".join(entries[:12]))
    else:
        lines.append("\n=== 5. LỊCH TRỰC BÁC SĨ ===\nChưa có lịch trực chi tiết trong 7 ngày tới.")

    return "\n".join(lines)


def get_embedding(text: str):
    res = ai_client.models.embed_content(
        model="gemini-embedding-001",
        contents=text
    )
    return res.embeddings[0].values


def query_knowledge_base(query_text: str, n_results: int = 3):
    """Truy vấn ChromaDB và tự loại bỏ các tài liệu cũ bị lệch giá (45.000đ / 2 khoa cũ)."""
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
            doc_lower = (doc or "").lower()
            # Lọc bỏ tài liệu lỗi thời từng ghi giá 45.000đ hoặc ca tối 13:30-19:00
            if "45.000" in doc_lower or "13:30 - 19:00" in doc_lower or "13:30-19:00" in doc_lower:
                continue
            clean_docs.append(doc)
            if idx < len(raw_sources):
                clean_sources.append(raw_sources[idx])

        return "\n".join(clean_docs), clean_sources
    except Exception as e:
        print("Cảnh báo truy vấn ChromaDB:", e)
        return "", []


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
        ("KH012", ["cấp cứu", "ngất", "khó thở dữ dội", "đau ngực dữ dội", "co giật", "phản vệ", "chấn thương nặng"]),
        ("KH002", ["họng", "ho ", "ho,", "ho.", "amidan", "xoang", "tai ", "ù tai", "đau tai", "nghẹt mũi", "sổ mũi", "viêm mũi", "khàn tiếng"]),
        ("KH004", ["cơ xương khớp", "xương khớp", "khớp", "xương", "cột sống", "thắt lưng", "đau lưng", "cổ tay", "khớp gối", "gout", "tê bì", "thoái hóa", "bong gân"]),
        ("KH005", ["châm cứu", "bấm huyệt", "xoa bóp", "phục hồi chức năng", "vật lý trị liệu", "y học cổ truyền", "cổ vai gáy"]),
        ("KH006", ["tiểu phẫu", "cắt chỉ", "thay băng", "áp xe", "vết thương", "sỏi thận", "sỏi tiết niệu", "ngoại khoa"]),
        ("KH007", ["thai", "bầu", "phụ khoa", "kinh nguyệt", "sản khoa", "kế hoạch hóa"]),
        ("KH008", ["trẻ em", "em bé", "bé ", "nhi khoa", "tiêm chủng trẻ"]),
        ("KH009", ["răng", "nướu", "lợi", "nha chu", "cao răng", "sâu răng", "nhổ răng"]),
        ("KH010", ["mắt", "nhìn mờ", "đỏ mắt", "cận thị", "khúc xạ", "thủy tinh thể", "nhãn áp", "kết mạc"]),
        ("KH011", ["da liễu", "ngứa da", "mẩn đỏ", "nấm da", "mề đay", "zona", "thủy đậu", "sốt xuất huyết", "phát ban"]),
        ("KH003", ["x-quang", "siêu âm", "xét nghiệm", "mri", "ct scanner", "nội soi", "điện tâm đồ", "ecg", "cận lâm sàng"]),
        ("KH001", ["huyết áp", "tim mạch", "đau đầu", "chóng mặt", "tiểu đường", "đái tháo đường", "dạ dày", "thượng vị", "đau bụng", "sốt", "mệt mỏi"])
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


def find_next_schedule_for_dept(dept: dict, db: dict) -> tuple:
    today_str = datetime.now().strftime("%Y-%m-%d")
    if not dept:
        return today_str, "Ca Sáng (07:00 - 11:30)", None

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
    msg = (message or "").lower().strip()

    if is_greeting_only(msg) and image_count == 0:
        dept_count = len(db.get("departments") or [])
        reply = (
            f"Xin chào bạn! 👋 Tôi là **Bác sĩ Trợ lý AI** của **Trung tâm Y tế Phường Hải Châu**.\n\n"
            f"Trung tâm hiện có **{dept_count} chuyên khoa** hoạt động 3 ca mỗi ngày. "
            f"Bạn có thể mô tả triệu chứng, gửi hình ảnh hoặc hỏi về **bảng giá khám, dịch vụ Cận lâm sàng, đội ngũ bác sĩ, lịch trực** để tôi tra cứu chính xác từ hệ thống giúp bạn!"
        )
        return reply, None

    if not db.get("loaded"):
        return (
            "⚠️ Hiện chưa kết nối được tới cơ sở dữ liệu MySQL nên tôi chưa thể tra cứu thông tin chính xác. "
            "Vui lòng kiểm tra máy chủ Laravel (cổng 8000) hoặc liên hệ **(0236) 3822 292**.",
            None
        )

    if any(k in msg for k in ["có những khoa nào", "danh sách khoa", "các chuyên khoa", "giá khám", "bảng giá khám"]) and not wants_booking:
        lines = [f"🏥 **Danh sách {len(db['departments'])} Chuyên khoa & Giá khám niêm yết tại TTYT Phường Hải Châu (từ MySQL):**"]
        for d in db["departments"]:
            lines.append(f"- **{d['ten_khoa']}** (Phòng **{d['so_phong']}**) — Giá khám: **{d['gia_kham_text']}**")
        lines.append("\n💳 BHYT đúng tuyến được hỗ trợ thanh toán **80%**. Bạn muốn đặt lịch khám khoa nào?")
        return "\n".join(lines), None

    if any(k in msg for k in ["giá siêu âm", "giá x-quang", "giá chụp", "giá xét nghiệm", "giá mri", "giá ct", "dịch vụ cận lâm sàng", "bảng giá cls"]) and not wants_booking:
        matched_cls = [c for c in db["cls_services"] if any(w in (c.get("ten_dich_vu_cls") or "").lower() for w in re.split(r"\s+", msg) if len(w) >= 3)]
        target_list = matched_cls if matched_cls else db["cls_services"][:12]
        lines = ["🔬 **Bảng giá Dịch vụ Cận lâm sàng tại TTYT Phường Hải Châu (từ MySQL):**"]
        for c in target_list:
            lines.append(f"- **{c.get('ten_dich_vu_cls')}** (Phòng **{c.get('so_phong', 'P201')}**) — Đơn giá: **{_format_vnd(c.get('don_gia_cls'))}**")
        return "\n".join(lines), None

    combined_symptom = message if not wants_booking else (history_text or message)
    dept = find_best_department_from_db(combined_symptom, db)
    if not dept:
        return "Hiện tôi chưa tìm thấy chuyên khoa phù hợp trong dữ liệu hệ thống. Vui lòng mô tả rõ hơn triệu chứng của bạn.", None

    docs = db["doctors_by_khoa"].get(dept["ma_khoa"], [])
    docs_text = ", ".join(x["ho_ten"] for x in docs[:3]) if docs else "Bác sĩ trực chuyên khoa"
    next_date, next_shift, next_doc = find_next_schedule_for_dept(dept, db)
    img_note = f" (đã nhận {image_count} ảnh đính kèm)" if image_count > 0 else ""

    if wants_booking:
        reply = (
            f"🩺 **Bác sĩ Trợ lý AI - TTYT Phường Hải Châu (Dữ liệu MySQL):**\n"
            f"- **Chuyên khoa chỉ định:** **{dept['booking_value']}** (Giá khám niêm yết: **{dept['gia_kham_text']}**, BHYT hỗ trợ 80%).\n"
            f"- **Chuyên môn khoa:** {dept['mo_ta_chuyen_mon']}.\n"
            f"- **Bác sĩ phụ trách:** {docs_text}.\n"
            f"- **Lịch khám gần nhất:** Ngày **{next_date}** • **{next_shift}**.\n\n"
            f"📋 Tôi đã điền sẵn **Phiếu Đặt Lịch Khám** bên dưới theo đúng dữ liệu hệ thống!"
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
            f"🩺 **Tư vấn từ Bác sĩ Trợ lý AI (TTYT Phường Hải Châu - Dữ liệu MySQL):**\n"
            f"- **Chuyên khoa phù hợp:** **{dept['booking_value']}** (Giá khám: **{dept['gia_kham_text']}**, BHYT hỗ trợ 80%).\n"
            f"- **Phạm vi khám:** {dept['mo_ta_chuyen_mon']}.\n"
            f"- **Bác sĩ của khoa:** {docs_text}.\n"
            f"- **Lưu ý:** Khi đến khám, vui lòng ghé **Quầy Tiếp đón P101** trước để kiểm tra VNeID/BHYT và đo sinh hiệu{img_note}.\n\n"
            f"👉 Nếu bạn muốn đặt lịch khám ngay, hãy nhắn **'Hãy đặt lịch cho tôi'** nhé!"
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
        "doctors_count": len(db["doctors"]),
        "cls_services_count": len(db["cls_services"]),
        "medicines_count": len(db["medicines"]),
        "upcoming_schedules_count": len(db["upcoming_schedules"]),
        "chromadb_docs_count": collection.count()
    }


# =====================================================================
# 1. API BỆNH NHÂN CHAT TRIỆU CHỨNG & TRA CỨU DỮ LIỆU THẬT TỪ MYSQL
# =====================================================================
@app.post("/api/ai/triage-chat")
async def triage_chat(
    message: str = Form("Hãy phân tích các hình ảnh triệu chứng này giúp tôi"),
    history_json: str = Form("[]"),
    db_snapshot_json: Optional[str] = Form(default=None),
    symptom_images: Optional[List[UploadFile]] = File(default=None)
):
    db = get_live_db_snapshot(frontend_snapshot_json=db_snapshot_json)

    if is_greeting_only(message) and not symptom_images:
        reply_text, _ = build_db_triage_fallback(message, "", False, db, 0)
        return {
            "reply": reply_text,
            "booking_suggestion": None,
            "analyzed_images_count": 0,
            "sources": []
        }

    # Lọc lịch sử chat: giữ ngữ cảnh triệu chứng của người dùng, bỏ các câu AI cũ bị lệch dữ liệu (45.000đ / chỉ có 2 khoa)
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
            if sender == "NguoiDung" and not check_user_booking_intent(content) and not is_greeting_only(content):
                user_msgs.append(content)
        prev_user_symptoms = "; ".join(user_msgs[-3:])
    except Exception:
        cleaned_history = []
        prev_user_symptoms = ""

    query_text = message if message.strip() else "Khám bệnh triệu chứng lâm sàng tại khoa phòng nào"
    context_docs, sources = query_knowledge_base(query_text, n_results=3)
    db_context_text = build_db_grounding_context(db)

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
    Bạn là Bác sĩ Trợ lý AI chính thức của Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng.

    ================ NGUỒN DỮ LIỆU THẬT TỪ CƠ SỞ DỮ LIỆU MYSQL (ĐỘ ƯU TIÊN TUYỆT ĐỐI - CHÂN LÝ DUY NHẤT) ================
    {db_context_text}

    ================ TÀI LIỆU Y KHOA BỔ SUNG (CHROMADB) ================
    {context_docs or "(Không có tài liệu bổ sung)"}

    ================ NGỮ CẢNH HỘI THOẠI ================
    Ngày hôm nay: {today_str}
    Lịch sử trò chuyện gần đây: {json.dumps(cleaned_history, ensure_ascii=False)}
    Tin nhắn hiện tại của người dùng: "{message}"
    Số lượng ảnh đính kèm: {image_count}
    Người dùng đang yêu cầu đặt lịch ngay trong tin nhắn này: {wants_booking}

    ================ QUY TẮC BẮT BUỘC ================
    1. TRUNG THỰC 100% VỚI NGUỒN DỮ LIỆU THẬT TỪ MYSQL Ở TRÊN:
       - Mọi thông tin về số lượng chuyên khoa, tên chuyên khoa, số phòng, giá khám, danh sách bác sĩ, lịch trực, dịch vụ CLS và thuốc BHYT PHẢI lấy chính xác từ phần NGUỒN DỮ LIỆU THẬT TỪ MYSQL.
       - Nếu tài liệu ChromaDB hoặc tin nhắn cũ trong lịch sử có thông tin mâu thuẫn với dữ liệu MySQL ở trên (ví dụ nói giá 45.000đ hoặc chỉ có 2 khoa), BẮT BUỘC BỎ QUA thông tin cũ và trả lời hoàn toàn theo dữ liệu MySQL ở trên.
       - TUYỆT ĐỐI KHÔNG tự bịa thêm tên bác sĩ, khoa, phòng, giá tiền hay dịch vụ không có trong phần dữ liệu MySQL ở trên.
       - Nếu người dùng hỏi một khoa/bác sĩ/dịch vụ/thuốc thực sự KHÔNG có trong phần dữ liệu MySQL ở trên, hãy trả lời rõ ràng là hệ thống hiện chưa có mục đó.
    2. CHỐNG LẠC ĐỀ:
       - Chỉ hỗ trợ các câu hỏi về sức khỏe, triệu chứng bệnh lý và thông tin/dịch vụ của TTYT Phường Hải Châu. Từ chối lịch sự các chủ đề ngoài lề.
    3. PHÂN LUỒNG & CẢNH BÁO:
       - Nếu có dấu hiệu cấp cứu nguy hiểm, cảnh báo đến ngay Khoa Cấp Cứu - Hồi Sức Tích Cực (P114) hoặc gọi (0236) 3822 292.
       - Với triệu chứng thông thường: tư vấn ngắn gọn, chỉ định đúng chuyên khoa + phòng + giá khám thật trong MySQL, nhắc ghé Quầy Tiếp đón P101.
    4. CẤU TRÚC ĐẶT LỊCH:
       - Chỉ tạo "booking_suggestion" khi wants_booking = True; ngược lại để null.
       - "chuyen_khoa" PHẢI khớp nguyên văn 1 trong các chuỗi:
{valid_dept_list_str}
       - "ca_kham" PHẢI là 1 trong 3 chuỗi:
         * "Ca Sáng (07:00 - 11:30)"
         * "Ca Chiều (13:00 - 16:30)"
         * "Ca Đêm (16:30 - 07:00)"

    Trả về duy nhất 1 JSON hợp lệ:
    {{
      "reply": "Nội dung trả lời tiếng Việt chính xác 100% theo dữ liệu MySQL",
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

    try:
        response = ai_client.models.generate_content(
            model="gemini-2.5-flash",
            contents=contents,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.1
            )
        )
        raw_text = response.text.strip()
        if raw_text.startswith("```"):
            raw_text = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text, flags=re.DOTALL).strip()

        parsed_data = json.loads(raw_text)
        reply_text = parsed_data.get("reply", "")
        raw_suggestion = parsed_data.get("booking_suggestion")

        if not wants_booking:
            booking_suggestion = None
        else:
            fallback_sym = prev_user_symptoms or message
            booking_suggestion = normalize_booking_suggestion(raw_suggestion, db, fallback_sym)
            if not booking_suggestion:
                _, booking_suggestion = build_db_triage_fallback(message, prev_user_symptoms, True, db, image_count)
    except Exception as e:
        print("Cảnh báo Gemini API trong triage_chat (dùng tra cứu trực tiếp MySQL):", e)
        reply_text, booking_suggestion = build_db_triage_fallback(message, prev_user_symptoms, wants_booking, db, image_count)

    return {
        "reply": reply_text,
        "booking_suggestion": booking_suggestion,
        "analyzed_images_count": image_count,
        "sources": sources
    }


# =====================================================================
# 2. API CHỤP ẢNH THẺ BHYT / VNeID TỰ ĐỘNG ĐIỀN FORM (NHÂN VIÊN Y TẾ)
# =====================================================================
@app.post("/api/ai/ocr-bhyt")
async def ocr_bhyt_card(
    front_file: UploadFile = File(...),
    back_file: Optional[UploadFile] = File(default=None)
):
    contents = []
    try:
        front_bytes = await front_file.read()
        contents.append(Image.open(io.BytesIO(front_bytes)))

        if back_file and back_file.filename:
            back_bytes = await back_file.read()
            contents.append(Image.open(io.BytesIO(back_bytes)))

        prompt = """
        Đọc hình ảnh Mặt trước (và Mặt sau nếu có) của thẻ Bảo hiểm Y tế (BHYT) hoặc Căn cước công dân / VNeID Việt Nam.
        Trích xuất chính xác thông tin thành JSON chuẩn với các khóa:
        {
          "vneid": "Số CCCD / Định danh VNeID 12 số (nếu có)",
          "ho_ten": "HỌ VÀ TÊN IN HOA",
          "ngay_sinh": "YYYY-MM-DD",
          "gioi_tinh": "Nam hoặc Nu",
          "so_the_bhyt": "Mã số thẻ BHYT 15 ký tự",
          "han_the_bhyt": "YYYY-MM-DD",
          "noi_dang_ky_bhyt": "Nơi đăng ký khám chữa bệnh ban đầu",
          "noi_dk_kcb_ban_dau": "Nơi đăng ký khám chữa bệnh ban đầu",
          "dia_chi": "Địa chỉ cư trú đầy đủ trên thẻ"
        }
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
            "message": "Không đọc được thông tin từ ảnh thẻ BHYT, vui lòng chụp rõ nét hơn hoặc nhập thủ công.",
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

    # 1. Đọc ảnh tải từ máy tính hoặc ảnh Base64 do trình duyệt gửi lên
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

    # 2. Tải ảnh từ URL ngoài trực tiếp phía server Python để tránh lỗi CORS trình duyệt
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