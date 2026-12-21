import os
import glob
import json
import urllib.request
import chromadb
from dotenv import load_dotenv
from google import genai

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(BASE_DIR)
load_dotenv(os.path.join(ROOT_DIR, ".env"))
load_dotenv(os.path.join(ROOT_DIR, "backend", ".env"))

GEMINI_API_KEY = (
    os.getenv("GEMINI_API_KEY")
    or os.getenv("GOOGLE_API_KEY")
    or ""
).strip()

LARAVEL_API_URL = (os.getenv("LARAVEL_API_URL") or "http://127.0.0.1:8000/api").rstrip("/")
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


def fetch_json(url: str, timeout: float = 10.0):
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_embedding(text: str):
    response = client.models.embed_content(
        model="gemini-embedding-001",
        contents=text
    )
    return response.embeddings[0].values


def build_public_website_and_first_aid_docs():
    """Chỉ nạp thông tin công khai dành cho khách hàng/bệnh nhân và hướng dẫn sơ cứu ban đầu."""
    web_doc = """
[ThongTinWebsiteCongKhai - Tổng quan Website & Quy trình khám tại TTYT Phường Hải Châu, TP. Đà Nẵng]:
- Đơn vị: Trung tâm Y tế Phường Hải Châu, TP. Đà Nẵng (Sở Y tế TP. Đà Nẵng).
- Đường dây nóng / Tổng đài & Cấp cứu 24/7: (0236) 3822 292. Email chính thức: ttythaichau@danang.gov.vn.
- Giờ khám 3 ca 24/7: Ca Sáng (07:00 - 11:30), Ca Chiều (13:00 - 16:30), Ca Đêm (16:30 - 07:00).
- Các tiện ích công khai trên Website cho Khách vãng lai & Bệnh nhân:
  1. Xem thông tin giới thiệu, dịch vụ, danh sách Chuyên khoa kèm giá khám, Đội ngũ bác sĩ chuyên khoa, Tin tức y tế và Hướng dẫn đi khám 4 bước.
  2. Tra cứu hồ sơ bệnh án điện tử: Bấm nút "Tra cứu bệnh án" trên thanh menu hoặc khung tra cứu trên trang chủ; nhập Mã hồ sơ (HS...), Mã bệnh nhân (BN...), Họ tên, Số CCCD/VNeID hoặc Số thẻ BHYT, lọc theo Chuyên khoa & Ngày khám để xem kết quả khám, sinh hiệu, cận lâm sàng, đơn thuốc và chi phí.
  3. Đặt lịch khám trực tuyến: Chọn Chuyên khoa -> Bác sĩ -> Ngày trực còn chỗ -> Ca khám -> nhập triệu chứng trên trang chủ hoặc qua Chatbot AI.
  4. Đăng ký tài khoản xác thực OTP 6 số qua Gmail (tự đồng bộ hồ sơ khám trực tiếp cũ nếu trùng thông tin VNeID/SĐT/BHYT).
- Quy trình khám 4 bước:
  1. Đặt lịch trực tuyến nhận số ưu tiên hoặc đến trực tiếp Quầy Tiếp đón P101.
  2. Tiếp đón & Khám sàng lọc (Phòng P101): Xuất trình thẻ BHYT / CCCD gắn chip / VNeID để tiếp nhận và đo 6 chỉ số sinh hiệu.
  3. Khám chuyên khoa & Cận lâm sàng (P201 - P206): Bác sĩ thăm khám, chỉ định CLS (nếu cần), đọc kết quả và kê đơn thuốc.
  4. Thanh toán & Lĩnh thuốc: Thanh toán tại Quầy Kế toán P104 qua VNPay, Ví VNeID hoặc Tiền mặt (thẻ BHYT đúng tuyến được hỗ trợ 80%, gửi hóa đơn điện tử qua Gmail), sau đó nhận thuốc tại Quầy Dược P105.
- Chính sách bảo mật: Hệ thống không cung cấp thông tin cá nhân nhân viên/bác sĩ (SĐT riêng, email riêng, CCCD), doanh thu/tài chính bệnh viện, cấu trúc nội bộ hay dữ liệu của bệnh nhân khác qua khung chat.
""".strip()

    first_aid_doc = """
[HuongDanXuTriBanDau - Nguyên tắc hướng dẫn xử trí sơ bộ an toàn tại nhà trước khi giới thiệu chuyên khoa]:
- Đau tay, đau chân, đau khớp, bong gân, đau lưng (Cơ - Xương - Khớp): Nghỉ ngơi, hạn chế vận động mạnh/mang vác; chườm lạnh 15-20 phút/lần qua khăn mềm nếu mới chấn thương hoặc sưng nóng trong 24-48 giờ đầu và kê cao chi; chườm ấm nhẹ nếu đau mỏi cơ âm ỉ không sưng nóng; không tự nắn bóp mạnh hoặc tự uống thuốc kê đơn. Cảnh báo cấp cứu nếu biến dạng khớp, sưng bầm lan nhanh, tê bì hoặc mất cử động.
- Đau họng, ho, nghẹt mũi, ù tai (Tai - Mũi - Họng): Súc họng nước muối sinh lý 0,9%, uống nước ấm, giữ ấm cổ, tránh khói bụi và đồ lạnh, không tự dùng kháng sinh. Cảnh báo nếu khó thở, nuốt nghẹn hoặc sốt cao liên tục trên 39 độ C.
- Đau đầu, chóng mặt, sốt, đau dạ dày, mệt mỏi (Nội Tổng Quát): Nghỉ ngơi nơi thoáng mát, uống đủ nước/oresol, đo nhiệt độ và huyết áp nếu có, ăn nhẹ dễ tiêu. Cảnh báo cấp cứu nếu đau ngực, khó thở, yếu liệt tay chân, nói khó hoặc ngất.
- Ngứa, mẩn đỏ, nổi mề đay, dị ứng da (Da Liễu): Giữ da sạch thoáng, chườm mát dịu ngứa, tránh gãi và ngưng tác nhân nghi kích ứng, không tự bôi thuốc corticoid mạnh. Cảnh báo cấp cứu nếu sưng môi/mắt hoặc khó thở.
- Đau răng, sưng nướu (Răng - Hàm - Mặt): Súc miệng nước muối ấm, chườm lạnh ngoài má 10-15 phút, tránh nhai đồ cứng/nóng/lạnh. Cảnh báo nếu sưng mặt lan rộng, sốt cao hoặc khó há miệng.
- Đỏ mắt, cộm mắt, nhìn mờ (Mắt): Nghỉ ngơi mắt, nhỏ rửa nước muối sinh lý nhỏ mắt, tuyệt đối không dụi mắt và không tự ý dùng thuốc nhỏ mắt chứa corticoid. Cảnh báo cấp cứu nếu giảm thị lực đột ngột, đau nhức dữ dội hoặc dị vật/hóa chất vào mắt.
""".strip()

    return [
        ("web_overview_ttyt_haichau", web_doc, {"source": "website:TTYT_HaiChau", "phan_loai": "ThongTinWebsite"}),
        ("guide_first_aid_triage", first_aid_doc, {"source": "website:HuongDanSoCuu", "phan_loai": "HuongDanSoCuu"}),
    ]


def build_public_documents_from_mysql():
    """
    Chỉ nạp dữ liệu CÔNG KHAI phục vụ bệnh nhân từ MySQL vào ChromaDB.
    TUYỆT ĐỐI KHÔNG nạp SĐT/email nhân viên, danh sách nhân viên nội bộ, doanh thu, tài chính, hay thông tin bệnh nhân.
    """
    docs_payload = build_public_website_and_first_aid_docs()
    depts = []
    cls_by_id = {}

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

        # 1. Danh sách Chuyên khoa & Giá khám công khai
        dept_lines = [f"Danh sách {len(depts)} Chuyên khoa & Giá khám niêm yết tại Trung tâm Y tế Phường Hải Châu:"]
        for d in depts:
            mk = str(d.get("ma_khoa") or "")
            sp = room_by_khoa.get(mk, "P102")
            dept_lines.append(
                f"- {d.get('ten_khoa')} (Phòng {sp}) | Giá khám: {format_vnd(d.get('gia_kham'))} | "
                f"Chuyên môn: {d.get('mo_ta_chuyen_mon', '')}"
            )
        docs_payload.append((
            "db_khoa_phong",
            "\n".join(dept_lines),
            {"source": "mysql:KHOA+PHONG", "phan_loai": "ThongTinKhoaPhong"}
        ))

        # 2. Sơ đồ Phòng khám & Phòng CLS công khai
        room_lines = [f"Sơ đồ {len(rooms)} phòng khám và phòng chức năng tại TTYT Phường Hải Châu:"]
        for r in rooms:
            room_lines.append(f"- Phòng {r.get('so_phong', '-')} ({r.get('ten_phong', '-')})")
        docs_payload.append((
            "db_so_do_phong",
            "\n".join(room_lines),
            {"source": "mysql:PHONG", "phan_loai": "SoDoPhong"}
        ))

        # 3. Đội ngũ Bác sĩ công khai (CHỈ Họ tên, Khoa, Chuyên môn — KHÔNG SĐT, KHÔNG Email)
        doctors = [u for u in users if (u.get("vai_tro") == "BacSi" or u.get("chuc_vu") == "BacSi") and u.get("trang_thai") != "DaKhoa"]
        doc_lines = [f"Đội ngũ {len(doctors)} Bác sĩ chuyên khoa đang công tác tại TTYT Phường Hải Châu:"]
        for doc in doctors:
            doc_lines.append(
                f"- {doc.get('ho_ten')} | Khoa: {doc.get('ten_khoa', '-')} | Chuyên môn: {doc.get('chuyen_mon', 'Bác sĩ chuyên khoa')}"
            )
        docs_payload.append((
            "db_doi_ngu_bac_si",
            "\n".join(doc_lines),
            {"source": "mysql:BAC_SI_CONG_KHAI", "phan_loai": "DoiNguBacSi"}
        ))

        # 4. Danh mục Dịch vụ Cận lâm sàng & Bảng giá công khai
        cls_lines = [f"Danh mục {len(cls_list)} Dịch vụ Cận lâm sàng & Bảng giá tại TTYT Phường Hải Châu:"]
        for c in cls_list:
            cid = str(c.get("ma_dich_vu_cls") or "")
            cname = str(c.get("ten_dich_vu_cls") or "")
            cls_by_id[cid] = cname
            cls_lines.append(
                f"- {cname} | Phòng {c.get('so_phong', 'P201')} | Đơn giá: {format_vnd(c.get('don_gia_cls'))}"
            )
        docs_payload.append((
            "db_dich_vu_cls",
            "\n".join(cls_lines),
            {"source": "mysql:DANH_MUC_CAN_LAM_SANG", "phan_loai": "DichVuCLS"}
        ))

        # 5. Danh mục Thuốc BHYT tham khảo công khai (chỉ báo Có sẵn / Tạm hết)
        med_lines = [f"Danh mục {len(meds)} loại Thuốc BHYT tham khảo tại Quầy Dược P105 - TTYT Phường Hải Châu:"]
        for m in meds:
            stt = "Có sẵn" if int(m.get("so_luong_ton_kho") or 0) > 0 else "Tạm hết"
            med_lines.append(
                f"- {m.get('ten_thuoc')} (Hoạt chất: {m.get('hoat_chat', '-')}) | "
                f"ĐVT: {m.get('don_vi_tinh', '')} | Giá tham khảo: {format_vnd(m.get('don_gia_thuoc'))} | Trạng thái: {stt}"
            )
        docs_payload.append((
            "db_danh_muc_thuoc",
            "\n".join(med_lines),
            {"source": "mysql:DANH_MUC_THUOC", "phan_loai": "DanhMucThuoc"}
        ))

        print(f"Đã đọc dữ liệu công khai từ MySQL: {len(depts)} khoa, {len(rooms)} phòng, {len(doctors)} bác sĩ (ẩn SĐT/email), {len(cls_list)} CLS, {len(meds)} thuốc.")
    except Exception as e:
        print(f"Cảnh báo: Không thể đọc overview-data từ {LARAVEL_API_URL} ({e}). Hãy chắc chắn Laravel đang chạy cổng 8000!")

    # 6. Phân bổ dịch vụ CLS theo chuyên khoa
    try:
        mapping = fetch_json(f"{LARAVEL_API_URL}/admin/department-catalog-mapping")
        if mapping.get("status") == "success":
            cls_map = mapping.get("cls_map") or mapping.get("khoa_cls") or {}
            map_lines = ["Các dịch vụ Cận lâm sàng theo từng Chuyên khoa tại TTYT Phường Hải Châu:"]
            for d in depts:
                mk = str(d.get("ma_khoa") or "")
                c_names = [cls_by_id.get(str(x), str(x)) for x in (cls_map.get(mk) or [])]
                if c_names:
                    map_lines.append(f"- {d.get('ten_khoa')}: {', '.join(c_names)}")
            if len(map_lines) > 1:
                docs_payload.append((
                    "db_cls_theo_khoa",
                    "\n".join(map_lines),
                    {"source": "mysql:KHOA_DICH_VU_CLS", "phan_loai": "DichVuCLSTheoKhoa"}
                ))
    except Exception as e:
        print(f"Ghi chú: Bỏ qua department-catalog-mapping ({e}).")

    # 7. Lịch trực khám bác sĩ công khai
    try:
        bk = fetch_json(f"{LARAVEL_API_URL}/booking-schedules")
        scheds = bk.get("schedules") or []
        if scheds:
            sched_lines = ["Lịch khám công khai của Bác sĩ tại TTYT Phường Hải Châu:"]
            for s in scheds[:60]:
                trang_thai = "Đã kín lịch" if s.get("da_kin_lich") else "Còn nhận lịch"
                sched_lines.append(
                    f"- Ngày {str(s.get('ngay_lam_viec', ''))[:10]} | Ca {s.get('ca_truc')} | "
                    f"{s.get('ten_nhan_su')} ({s.get('ten_khoa')} - Phòng {s.get('so_phong')}) | {trang_thai}"
                )
            docs_payload.append((
                "db_lich_truc_bac_si",
                "\n".join(sched_lines),
                {"source": "mysql:LICH_LAM_VIEC", "phan_loai": "LichTrucBacSi"}
            ))
    except Exception as e:
        print(f"Ghi chú: Bỏ qua booking-schedules ({e}).")

    # 8. Tài liệu y khoa công khai từ bảng TAI_LIEU_HUAN_LUYEN_AI (tự lọc nội dung nhạy cảm)
    try:
        tbl_data = fetch_json(f"{LARAVEL_API_URL}/tables-manager/TAI_LIEU_HUAN_LUYEN_AI")
        rows = tbl_data if isinstance(tbl_data, list) else (tbl_data.get("rows") or tbl_data.get("data") or [])
        loaded_tl = 0
        for row in rows:
            ma_tl = str(row.get("ma_tai_lieu") or "")
            tieu_de = str(row.get("tieu_de_tai_lieu") or "").strip()
            noi_dung = str(row.get("noi_dung_van_ban") or "").strip()
            phan_loai = str(row.get("phan_loai_tri_thuc") or "TaiLieuYKHoa")
            low = (tieu_de + " " + noi_dung).lower()
            if ma_tl and noi_dung and "45.000" not in low and "doanh thu" not in low and "mật khẩu" not in low:
                docs_payload.append((
                    f"mysql_tl_{ma_tl}",
                    f"[{phan_loai} - {tieu_de}]: {noi_dung}",
                    {"source": f"mysql:TAI_LIEU_HUAN_LUYEN_AI#{ma_tl}", "phan_loai": phan_loai}
                ))
                loaded_tl += 1
        if loaded_tl:
            print(f"Đã đọc {loaded_tl} tài liệu y khoa công khai từ bảng TAI_LIEU_HUAN_LUYEN_AI.")
    except Exception as e:
        print(f"Ghi chú: Bỏ qua bảng TAI_LIEU_HUAN_LUYEN_AI ({e}).")

    return docs_payload


def train_knowledge_base():
    try:
        chroma_client.delete_collection(name=COLLECTION_NAME)
        print(f"Đã làm sạch collection cũ '{COLLECTION_NAME}' trong ChromaDB.")
    except Exception:
        pass

    collection = chroma_client.get_or_create_collection(name=COLLECTION_NAME)
    all_docs = build_public_documents_from_mysql()

    search_pattern = os.path.join(DATASETS_PATH, "**", "*.txt")
    files = glob.glob(search_pattern, recursive=True)
    for idx, filepath in enumerate(files):
        fname = os.path.basename(filepath)
        if "khoa_phong" in fname.lower() and any(d[0] == "db_khoa_phong" for d in all_docs):
            print(f"Bỏ qua file tĩnh '{fname}' vì đã nạp trực tiếp bảng KHOA/PHONG mới nhất từ MySQL.")
            continue
        with open(filepath, "r", encoding="utf-8") as f:
            content = f.read().strip()
            if content and "45.000" not in content and "13:30 - 19:00" not in content:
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
    print(f"THÀNH CÔNG: Đã đồng bộ {len(doc_ids)} tài liệu công khai (KHÔNG chứa SĐT nhân viên / doanh thu / dữ liệu cơ mật) vào ChromaDB tại: {CHROMA_PATH}")


if __name__ == "__main__":
    train_knowledge_base()
