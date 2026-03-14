import json
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from dotenv import load_dotenv
from flask import Flask, Response, jsonify, render_template, request, send_from_directory, url_for
from google import genai
from google.genai import types
from werkzeug.utils import secure_filename

load_dotenv()

app = Flask(__name__)

BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "uploads"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

MODEL_OPTIONS = [
    {
        "value": "gemini-2.5-flash",
        "label": "Gemini 2.5 Flash",
        "note": "Nhanh, cân bằng và phù hợp cho hầu hết tác vụ",
    },
    {
        "value": "gemini-2.5-flash-lite",
        "label": "Gemini 2.5 Flash-Lite",
        "note": "Tiết kiệm hơn cho demo hoặc workload nhẹ",
    },
    {
        "value": "gemini-2.5-pro",
        "label": "Gemini 2.5 Pro",
        "note": "Phù hợp cho yêu cầu khó hoặc trả lời dài hơn",
    },
]

DEFAULTS = {
    "model": "gemini-2.5-flash",
    "temperature": 0.6,
    "max_output_tokens": 2048,
    "theme": "dark",
    "stream": True,
    "enter_to_send": True,
    "persist_local": True,
    "prefer_markdown": True,
}

STARTER_PROMPTS = [
    "Phân tích ảnh này và mô tả chủ thể chính, bối cảnh, màu sắc và cảm xúc tổng thể.",
    "Tóm tắt tài liệu đính kèm thành các mục Markdown rõ ràng, có tiêu đề và gạch đầu dòng.",
    "Đánh giá giao diện trong ảnh theo UX/UI và đề xuất 5 cải tiến cụ thể.",
    "Viết caption ngắn, chuyên nghiệp cho ảnh này bằng tiếng Việt và tiếng Anh.",
]

ALLOWED_MIME_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf",
    "text/plain",
    "text/markdown",
}

IMAGE_MIME_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
}

PROMPT_MAX_LEN = 6000
SYSTEM_MAX_LEN = 2000
MAX_ATTACHMENTS_PER_MESSAGE = 5
MAX_HISTORY_MESSAGES = 18
MAX_FILE_SIZE = 8 * 1024 * 1024
MAX_TOTAL_UPLOAD_SIZE = 18 * 1024 * 1024
MODEL_PATTERN = re.compile(r"^[A-Za-z0-9._-]{3,100}$")
STORED_NAME_PATTERN = re.compile(r"^[a-f0-9]{32}(?:\.[A-Za-z0-9]{1,10})?$")


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def get_client() -> genai.Client:
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError(
            "Chưa tìm thấy GEMINI_API_KEY. Hãy tạo file .env từ .env.example hoặc export biến môi trường trước khi chạy."
        )
    return genai.Client(api_key=api_key)


def clamp_float(value: Any, minimum: float, maximum: float, default: float) -> float:
    try:
        parsed = float(value)
        return max(minimum, min(parsed, maximum))
    except (TypeError, ValueError):
        return default


def clamp_int(value: Any, minimum: int, maximum: int, default: int) -> int:
    try:
        parsed = int(value)
        return max(minimum, min(parsed, maximum))
    except (TypeError, ValueError):
        return default


def secure_original_name(filename: str) -> str:
    cleaned = secure_filename(filename or "")
    return cleaned or "uploaded_file"


def attachment_kind(mime_type: str) -> str:
    if mime_type in IMAGE_MIME_TYPES:
        return "image"
    if mime_type == "application/pdf":
        return "pdf"
    return "text"


def extract_response_text(response: Any) -> str:
    direct = getattr(response, "text", None)
    if direct:
        return direct.strip()

    chunks: list[str] = []
    candidates = getattr(response, "candidates", []) or []
    for candidate in candidates:
        content = getattr(candidate, "content", None)
        if not content:
            continue
        parts = getattr(content, "parts", []) or []
        for part in parts:
            text = getattr(part, "text", None)
            if text:
                chunks.append(text)
    return "".join(chunks).strip()


def sse_event(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def validate_attachment_meta(item: Any) -> tuple[dict[str, Any] | None, str | None]:
    if not isinstance(item, dict):
        return None, "Metadata file không hợp lệ."

    stored_name = str(item.get("stored_name") or "").strip()
    original_name = str(item.get("name") or "file").strip()[:200]
    mime_type = str(item.get("mime_type") or "").strip()

    if not stored_name or not STORED_NAME_PATTERN.match(stored_name):
        return None, "stored_name không hợp lệ."

    if mime_type not in ALLOWED_MIME_TYPES:
        return None, f"mime_type không được hỗ trợ: {mime_type}"

    file_path = UPLOAD_DIR / stored_name
    if not file_path.exists():
        return None, f"Không tìm thấy file đính kèm: {original_name}"

    size = file_path.stat().st_size
    return {
        "id": str(item.get("id") or uuid4().hex),
        "name": original_name or stored_name,
        "stored_name": stored_name,
        "mime_type": mime_type,
        "size": size,
        "kind": attachment_kind(mime_type),
        "url": url_for("uploaded_file", filename=stored_name),
    }, None


def attachment_to_parts(meta: dict[str, Any]) -> list[types.Part]:
    file_path = UPLOAD_DIR / meta["stored_name"]
    data = file_path.read_bytes()
    mime_type = meta["mime_type"]

    if mime_type in {"text/plain", "text/markdown"}:
        text = data.decode("utf-8", errors="replace")
        prefix = f"Tệp đính kèm: {meta['name']}\n"
        return [types.Part.from_text(text=prefix + text)]

    return [types.Part.from_bytes(data=data, mime_type=mime_type)]


def build_system_instruction(user_text: str, prefer_markdown: bool) -> str | None:
    formatting_rule = (
        "Hãy trả lời bằng Markdown rõ ràng, dễ đọc. "
        "Ưu tiên tiêu đề ngắn, bullet points, bảng khi hữu ích, và kết luận ngắn ở cuối. "
        "Nếu mô tả ảnh, hãy chia theo các phần: Nhận diện, Chi tiết nổi bật, Suy luận hợp lý, Gợi ý tiếp theo."
    )
    user_text = (user_text or "").strip()
    if prefer_markdown and user_text:
        return user_text + "\n\n" + formatting_rule
    if prefer_markdown:
        return formatting_rule
    return user_text or None


def normalize_history(history: Any) -> tuple[list[dict[str, Any]], dict[str, str]]:
    if history is None:
        return [], {}
    if not isinstance(history, list):
        return [], {"history": "Lịch sử hội thoại không hợp lệ."}

    result: list[dict[str, Any]] = []
    errors: dict[str, str] = {}

    for message in history[-MAX_HISTORY_MESSAGES:]:
        if not isinstance(message, dict):
            errors["history"] = "Một phần tử trong history không hợp lệ."
            break

        role = str(message.get("role") or "").strip()
        text = str(message.get("text") or "")
        attachments_raw = message.get("attachments") or []

        if role not in {"user", "model"}:
            errors["history"] = "role trong history phải là user hoặc model."
            break

        if len(text) > 16000:
            errors["history"] = "Một tin nhắn trong history quá dài."
            break

        if not isinstance(attachments_raw, list):
            errors["history"] = "attachments trong history không hợp lệ."
            break

        attachments: list[dict[str, Any]] = []
        for attachment in attachments_raw[:MAX_ATTACHMENTS_PER_MESSAGE]:
            meta, err = validate_attachment_meta(attachment)
            if err:
                errors["history"] = err
                break
            attachments.append(meta)
        if errors:
            break

        result.append({
            "role": role,
            "text": text,
            "attachments": attachments,
        })

    return result, errors


def validate_payload(data: dict[str, Any]) -> tuple[dict[str, Any], dict[str, str]]:
    errors: dict[str, str] = {}

    prompt = str(data.get("prompt") or "").strip()
    system_instruction = str(data.get("system_instruction") or "").strip()
    model = str(data.get("model") or DEFAULTS["model"]).strip()
    attachments_raw = data.get("attachments") or []
    prefer_markdown = bool(data.get("prefer_markdown", True))

    temperature = clamp_float(data.get("temperature"), 0.0, 2.0, DEFAULTS["temperature"])
    max_output_tokens = clamp_int(data.get("max_output_tokens"), 128, 8192, DEFAULTS["max_output_tokens"])

    if not model:
        errors["model"] = "Model không được để trống."
    elif not MODEL_PATTERN.match(model):
        errors["model"] = "Tên model không hợp lệ."

    if len(prompt) > PROMPT_MAX_LEN:
        errors["prompt"] = f"Prompt tối đa {PROMPT_MAX_LEN} ký tự."

    if len(system_instruction) > SYSTEM_MAX_LEN:
        errors["system_instruction"] = f"System instruction tối đa {SYSTEM_MAX_LEN} ký tự."

    if not isinstance(attachments_raw, list):
        errors["attachments"] = "Danh sách file đính kèm không hợp lệ."
        attachments_raw = []

    if len(attachments_raw) > MAX_ATTACHMENTS_PER_MESSAGE:
        errors["attachments"] = f"Tối đa {MAX_ATTACHMENTS_PER_MESSAGE} file cho mỗi lượt gửi."

    attachments: list[dict[str, Any]] = []
    if "attachments" not in errors:
        for attachment in attachments_raw:
            meta, err = validate_attachment_meta(attachment)
            if err:
                errors["attachments"] = err
                break
            attachments.append(meta)

    history, history_errors = normalize_history(data.get("history"))
    errors.update(history_errors)

    if not prompt and not attachments:
        errors["prompt"] = "Hãy nhập prompt hoặc đính kèm ít nhất một tệp."

    total_bytes = sum(item["size"] for item in attachments)
    for message in history:
        total_bytes += sum(att["size"] for att in message["attachments"])
    if total_bytes > MAX_TOTAL_UPLOAD_SIZE:
        errors["attachments"] = "Tổng dung lượng tệp dùng trong request hiện tại quá lớn."

    return {
        "prompt": prompt,
        "system_instruction": system_instruction,
        "model": model,
        "temperature": temperature,
        "max_output_tokens": max_output_tokens,
        "attachments": attachments,
        "history": history,
        "prefer_markdown": prefer_markdown,
    }, errors


def build_contents(history: list[dict[str, Any]], prompt: str, attachments: list[dict[str, Any]]) -> list[types.Content]:
    contents: list[types.Content] = []

    for message in history:
        if message["role"] == "user":
            parts: list[types.Part] = []
            if message["text"]:
                parts.append(types.Part.from_text(text=message["text"]))
            for attachment in message["attachments"]:
                parts.extend(attachment_to_parts(attachment))
            if parts:
                contents.append(types.Content(role="user", parts=parts))
        else:
            if message["text"].strip():
                contents.append(
                    types.Content(role="model", parts=[types.Part.from_text(text=message["text"])])
                )

    current_parts: list[types.Part] = []
    effective_prompt = prompt or "Hãy phân tích các tệp đính kèm này một cách rõ ràng."
    current_parts.append(types.Part.from_text(text=effective_prompt))
    for attachment in attachments:
        current_parts.extend(attachment_to_parts(attachment))

    contents.append(types.Content(role="user", parts=current_parts))
    return contents


def page_context(active_page: str) -> dict[str, Any]:
    return {
        "models": MODEL_OPTIONS,
        "defaults": DEFAULTS,
        "starter_prompts": STARTER_PROMPTS,
        "upload_accept": "image/jpeg,image/png,image/webp,application/pdf,text/plain,text/markdown,.md,.txt",
        "active_page": active_page,
    }


@app.route("/", methods=["GET"])
def chat_page():
    return render_template("chat.html", **page_context("chat"))


@app.route("/introduction", methods=["GET"])
def introduction_page():
    return render_template("introduction.html", **page_context("introduction"))


@app.route("/settings", methods=["GET"])
def settings_page():
    return render_template("settings.html", **page_context("settings"))


@app.route("/uploads/<path:filename>", methods=["GET"])
def uploaded_file(filename: str):
    return send_from_directory(UPLOAD_DIR, filename, as_attachment=False)


@app.route("/api/upload", methods=["POST"])
def api_upload():
    files = request.files.getlist("files")
    if not files:
        return jsonify({"ok": False, "error": "Không có file nào được gửi lên."}), 400

    if len(files) > MAX_ATTACHMENTS_PER_MESSAGE:
        return jsonify({"ok": False, "error": f"Tối đa {MAX_ATTACHMENTS_PER_MESSAGE} file mỗi lần upload."}), 400

    total_size = 0
    uploaded_items: list[dict[str, Any]] = []

    for file in files:
        original_name = secure_original_name(file.filename or "")
        mime_type = (file.mimetype or "").strip()
        if mime_type == "application/octet-stream":
            suffix = Path(original_name).suffix.lower()
            if suffix == ".md":
                mime_type = "text/markdown"
            elif suffix == ".txt":
                mime_type = "text/plain"

        if mime_type not in ALLOWED_MIME_TYPES:
            return jsonify({"ok": False, "error": f"Định dạng file không hỗ trợ: {original_name}"}), 400

        data = file.read()
        size = len(data)
        if size == 0:
            return jsonify({"ok": False, "error": f"File rỗng: {original_name}"}), 400
        if size > MAX_FILE_SIZE:
            return jsonify({"ok": False, "error": f"File quá lớn (>{MAX_FILE_SIZE // (1024 * 1024)}MB): {original_name}"}), 400

        total_size += size
        if total_size > MAX_TOTAL_UPLOAD_SIZE:
            return jsonify({"ok": False, "error": "Tổng dung lượng upload vượt quá giới hạn cho phép."}), 400

        ext = Path(original_name).suffix.lower()
        stored_name = f"{uuid4().hex}{ext}"
        (UPLOAD_DIR / stored_name).write_bytes(data)

        uploaded_items.append({
            "id": uuid4().hex,
            "name": original_name,
            "stored_name": stored_name,
            "mime_type": mime_type,
            "size": size,
            "kind": attachment_kind(mime_type),
            "url": url_for("uploaded_file", filename=stored_name),
            "created_at": now_iso(),
        })

    return jsonify({"ok": True, "files": uploaded_items})


@app.route("/api/chat", methods=["POST"])
def api_chat():
    raw_data = request.get_json(silent=True) or {}
    payload, errors = validate_payload(raw_data)
    if errors:
        return jsonify({"ok": False, "errors": errors}), 400

    config_kwargs = {
        "temperature": payload["temperature"],
        "max_output_tokens": payload["max_output_tokens"],
    }
    system_instruction = build_system_instruction(payload["system_instruction"], payload["prefer_markdown"])
    if system_instruction:
        config_kwargs["system_instruction"] = system_instruction
    config = types.GenerateContentConfig(**config_kwargs)

    try:
        client = get_client()
        response = client.models.generate_content(
            model=payload["model"],
            contents=build_contents(payload["history"], payload["prompt"], payload["attachments"]),
            config=config,
        )
        text = extract_response_text(response) or "Model đã phản hồi nhưng chưa có nội dung văn bản để hiển thị."
        return jsonify({
            "ok": True,
            "assistant_text": text,
            "usage": {
                "model": payload["model"],
                "temperature": payload["temperature"],
                "max_output_tokens": payload["max_output_tokens"],
            },
        })
    except Exception as exc:
        return jsonify({"ok": False, "error": str(exc)}), 500


@app.route("/api/chat/stream", methods=["POST"])
def api_chat_stream():
    raw_data = request.get_json(silent=True) or {}
    payload, errors = validate_payload(raw_data)
    if errors:
        return jsonify({"ok": False, "errors": errors}), 400

    config_kwargs = {
        "temperature": payload["temperature"],
        "max_output_tokens": payload["max_output_tokens"],
    }
    system_instruction = build_system_instruction(payload["system_instruction"], payload["prefer_markdown"])
    if system_instruction:
        config_kwargs["system_instruction"] = system_instruction
    config = types.GenerateContentConfig(**config_kwargs)

    def generate():
        fragments: list[str] = []
        try:
            client = get_client()
            stream = client.models.generate_content_stream(
                model=payload["model"],
                contents=build_contents(payload["history"], payload["prompt"], payload["attachments"]),
                config=config,
            )

            yield sse_event("meta", {
                "model": payload["model"],
                "temperature": payload["temperature"],
                "max_output_tokens": payload["max_output_tokens"],
            })

            for chunk in stream:
                text = extract_response_text(chunk)
                if not text:
                    continue
                fragments.append(text)
                yield sse_event("delta", {"text": text})

            final_text = "".join(fragments).strip() or "Model đã phản hồi nhưng chưa có nội dung văn bản để hiển thị."
            yield sse_event("done", {"assistant_text": final_text})
        except Exception as exc:
            yield sse_event("error", {"message": str(exc)})

    return Response(generate(), mimetype="text/event-stream", headers={
        "Cache-Control": "no-cache",
        "X-Accel-Buffering": "no",
    })

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)