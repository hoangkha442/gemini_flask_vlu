# Gemini Routed Studio (Flask)

Bản dự án này được viết lại theo các yêu cầu mới:
- giao diện chính gần với ảnh tham chiếu hơn
- có routing riêng cho Chat / Introduction / Settings
- hiển thị 3 chấm động khi Gemini đang phản hồi
- giữ multimodal upload và render Markdown cho output
- lưu conversation ở localStorage
- lưu file đính kèm vào thư mục `uploads/`

## Cấu trúc chính

- `app.py`: Flask routes + Gemini API + upload API
- `templates/chat.html`: route chat chính
- `templates/introduction.html`: route introduction
- `templates/settings.html`: route settings
- `static/js/app.js`: quản lý localStorage, routing UI, chat, streaming
- `static/css/style.css`: giao diện dark/light, bố cục rõ ràng, không dùng gradient

## Tính năng

- Main page kiểu chat app với sidebar tối, hero state và composer trung tâm
- Settings page riêng để chỉnh model / temperature / system instruction / UX options
- Introduction page riêng để giới thiệu app
- Streaming response với thinking indicator 3 chấm
- Upload ảnh, PDF, txt, markdown
- Render output Gemini bằng Markdown (`marked` + `DOMPurify`)
- Search conversations ở sidebar
- Export conversation ra JSON
- Lưu state conversation vào localStorage

## Chạy dự án

### 1. Tạo môi trường ảo

```bash
python -m venv .venv
source .venv/bin/activate
```

Windows PowerShell:

```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
```

### 2. Cài dependencies

```bash
pip install -r requirements.txt
```

### 3. Tạo file `.env`

```bash
cp .env.example .env
```

Sửa lại:

```env
GEMINI_API_KEY=your_real_api_key
```

### 4. Chạy Flask

```bash
flask --app app run
```

hoặc:

```bash
python app.py
```

Mở tại:

```text
http://127.0.0.1:5000
```

## Ghi chú triển khai

- Conversation nằm ở localStorage nên reload trang vẫn còn.
- File thật nằm trong `uploads/` nên nếu xóa thư mục này, attachment cũ trong conversation sẽ không mở lại được.
- Main page giữ giao diện gọn để tập trung vào chat, còn settings/introduction được tách thành route riêng.
