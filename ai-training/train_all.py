import os
import glob
import json
import urllib.request
import chromadb
from dotenv import load_dotenv
from google import genai

# Tự động đọc GEMINI_API_KEY từ file .env ở thư mục gốc hoặc backend/.env
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv(os.path.join(ROOT_DIR, "backend", ".env"))

GEMINI_API_KEY = (
    os.getenv("GEMINI_API_KEY")
    or os.getenv("GOOGLE_API_KEY")
    or ""
).strip()

LARAVEL_API_URL = (os.getenv("LARAVEL_API_URL") or "[http://127.0.0.1:8000/api](http://127.0.0.1:8000/api)").rstrip("/")
CHROMA_PATH = os.path.join(BASE_DIR, "chroma_db")
DATASETS_PATH = os.path.join(BASE_DIR, "datasets")
COLLECTION_NAME = "tri_thuc_y_te_hai_chau"

client = genai.Client(api_key=GEMINI_API_KEY)
chroma_client = chromadb.PersistentClient(path=CHROMA_PATH)


def format_vnd(amount) -> str:
    try:
        return f"{int(round(float(amount or 0))):,}".replace(",", ".") + "đ"
    except Exception:
        return "0đ"


def fetch_json(url: str, timeout: float = 6.0):
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_embedding(text: str):
    response = client.models.embed_content(
        model="gemini-embedding-001",
        contents=text
    )
    return response.embeddings[0].values


def build_documents_from_mysql():
    """Đọc toàn bộ dữ liệu thật từ MySQL (qua Laravel API) để tạo tài liệu chuẩn nạp ChromaDB."""
    docs_payload = []
    try:
        overview = fetch_json(f"{LARAVEL_API_URL}/admin/overview-data")
        if overview.get("status") != "success":
            raise ValueError("overview-data không trả về success")

        depts = overview.get("departments") or []
        rooms = overview.get("rooms") or []
        users = overview.get("users") or []
        cls_list = overview.get("cls_services") or []
        meds = overview.get("medicines") or []

        room_by_khoa = {}
        for r in rooms:
            mk = str(r.get("ma_khoa") or "")
            if mk not in room_by_khoa and r.get("loai_phong") in ("PhongKhamBS", "PhongCLS"):
                room_by_khoa[mk] = r.get("so_phong")

        # 1. Tài liệu 12 Chuyên khoa & Giá khám
        dept_lines = [f"Danh sách {len(depts)} Chuyên khoa & Giá khám niêm yết tại Trung tâm Y tế Phường Hải Châu (TP. Đà Nẵng):"]
        for d in depts:
            mk = str(d.get("ma_khoa") or "")
            sp = room_by_khoa.get(mk, "P102")
            dept_lines.append(
                f"- {d.get('ten_khoa')} ({sp}) | Mã khoa: {mk} | Giá khám: {format_vnd(d.get('gia_kham'))} | "
                f"Chuyên môn: {d.get('mo_ta_chuyen_mon', '')}"
            )
        docs_payload.append((
            "db_khoa_phong",
            "\n".join(dept_lines),
            {"source": "mysql:KHOA+PHONG", "phan_loai": "ThongTinKhoaPhong"}
        ))

        # 2. Tài liệu Đội ngũ Bác sĩ theo Chuyên khoa
        doctors = [u for u in users if (u.get("vai_tro") == "BacSi" or u.get("chuc_vu") == "BacSi") and u.get("trang_thai") != "DaKhoa"]
        doc_lines = [f"Đội ngũ {len(doctors)} Bác sĩ chuyên khoa đang công tác tại TTYT Phường Hải Châu:"]
        for doc in doctors:
            doc_lines.append(
                f"- {doc.get('ho_ten')} (Mã NV: {doc.get('ma_nhan_vien')}) | "
                f"Khoa: {doc.get('ten_khoa', '-')} | Chuyên môn: {doc.get('chuyen_mon', '-')}"
            )
        docs_payload.append((
            "db_doi_ngu_bac_si",
            "\n".join(doc_lines),
            {"source": "mysql:NHAN_VIEN+NGUOI_DUNG", "phan_loai": "DoiNguBacSi"}
        ))

        # 3. Tài liệu Danh mục Dịch vụ Cận lâm sàng
        cls_lines = [f"Danh mục {len(cls_list)} Dịch vụ Cận lâm sàng & Bảng giá tại TTYT Phường Hải Châu:"]
        for c in cls_list:
            cls_lines.append(
                f"- {c.get('ten_dich_vu_cls')} (Mã: {c.get('ma_dich_vu_cls')}) | "
                f"Phòng {c.get('so_phong', 'P201')} | Đơn giá: {format_vnd(c.get('don_gia_cls'))}"
            )
        docs_payload.append((
            "db_dich_vu_cls",
            "\n".join(cls_lines),
            {"source": "mysql:DANH_MUC_CAN_LAM_SANG", "phan_loai": "DichVuCLS"}
        ))

        # 4. Tài liệu Danh mục Thuốc BHYT
        med_lines = [f"Danh mục {len(meds)} loại Thuốc BHYT tại Quầy Dược P105 - TTYT Phường Hải Châu:"]
        for m in meds:
            med_lines.append(
                f"- {m.get('ten_thuoc')} (Hoạt chất: {m.get('hoat_chat', '-')}) | "
                f"ĐVT: {m.get('don_vi_tinh', '')} | Giá: {format_vnd(m.get('don_gia_thuoc'))} | Tồn kho: {m.get('so_luong_ton_kho', 0)}"
            )
        docs_payload.append((
            "db_danh_muc_thuoc",
            "\n".join(med_lines),
            {"source": "mysql:DANH_MUC_THUOC", "phan_loai": "DanhMucThuoc"}
        ))

        print(f"Đã đọc trực tiếp từ MySQL: {len(depts)} khoa, {len(doctors)} bác sĩ, {len(cls_list)} CLS, {len(meds)} thuốc.")
    except Exception as e:
        print(f"Cảnh báo: Không thể đọc overview-data từ {LARAVEL_API_URL} ({e}). Hãy chắc chắn Laravel đang chạy cổng 8000!")

    # 5. Đọc thêm bảng TAI_LIEU_HUAN_LUYEN_AI trong MySQL
    try:
        tbl_data = fetch_json(f"{LARAVEL_API_URL}/tables-manager/TAI_LIEU_HUAN_LUYEN_AI")
        rows = tbl_data.get("rows") or tbl_data.get("data") or []
        for row in rows:
            ma_tl = str(row.get("ma_tai_lieu") or "")
            tieu_de = str(row.get("tieu_de_tai_lieu") or "").strip()
            noi_dung = str(row.get("noi_dung_van_ban") or "").strip()
            phan_loai = str(row.get("phan_loai_tri_thuc") or "TaiLieuNoiBo")
            if ma_tl and noi_dung:
                docs_payload.append((
                    f"mysql_tl_{ma_tl}",
                    f"[{phan_loai} - {tieu_de}]: {noi_dung}",
                    {"source": f"mysql:TAI_LIEU_HUAN_LUYEN_AI#{ma_tl}", "phan_loai": phan_loai}
                ))
        if rows:
            print(f"Đã đọc {len(rows)} tài liệu từ bảng TAI_LIEU_HUAN_LUYEN_AI.")
    except Exception as e:
        print(f"Ghi chú: Bỏ qua bảng TAI_LIEU_HUAN_LUYEN_AI ({e}).")

    return docs_payload


def train_knowledge_base():
    # Xóa collection cũ để loại bỏ hoàn toàn dữ liệu lỗi thời (4 khoa / giá cũ 45.000đ)
    try:
        chroma_client.delete_collection(name=COLLECTION_NAME)
        print(f"Đã làm sạch collection cũ '{COLLECTION_NAME}' trong ChromaDB.")
    except Exception:
        pass

    collection = chroma_client.get_or_create_collection(name=COLLECTION_NAME)

    all_docs = build_documents_from_mysql()

    # Nạp thêm các file .txt phác đồ trong thư mục datasets/ (nếu có)
    search_pattern = os.path.join(DATASETS_PATH, "**", "*.txt")
    files = glob.glob(search_pattern, recursive=True)
    for idx, filepath in enumerate(files):
        fname = os.path.basename(filepath)
        # Bỏ qua file khoa/phòng tĩnh cũ để tránh ghi đè dữ liệu giá mới từ MySQL
        if "khoa_phong" in fname.lower() and any(d[0] == "db_khoa_phong" for d in all_docs):
            print(f"Bỏ qua file tĩnh '{fname}' vì đã nạp trực tiếp bảng KHOA/PHONG mới nhất từ MySQL.")
            continue
        with open(filepath, "r", encoding="utf-8") as f:
            content = f.read().strip()
            if content:
                all_docs.append((
                    f"dataset_{idx + 1}_{fname}",
                    content,
                    {"source": fname, "phan_loai": "DatasetTxt"}
                ))

    if not all_docs:
        print("Không có tài liệu nào để nạp vào ChromaDB!")
        return

    doc_ids, documents, embeddings, metadatas = [], [], [], []
    for doc_id, content, meta in all_docs:
        doc_ids.append(doc_id)
        documents.append(content)
        embeddings.append(get_embedding(content))
        metadatas.append(meta)

    collection.upsert(
        ids=doc_ids,
        documents=documents,
        embeddings=embeddings,
        metadatas=metadatas
    )
    print(f"THÀNH CÔNG: Đã đồng bộ {len(doc_ids)} tài liệu chuẩn từ MySQL vào ChromaDB tại: {CHROMA_PATH}")


if __name__ == "__main__":
    train_knowledge_base()