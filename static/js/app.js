document.addEventListener("DOMContentLoaded", () => {
    const bootstrapNode = document.getElementById("bootstrap-data");
    if (!bootstrapNode) return;

    const bootstrap = JSON.parse(bootstrapNode.textContent);
    const page = document.body.dataset.page || bootstrap.active_page || "chat";

    const STORE_KEY = "gemini_routed_studio_store_v2";
    const THEME_KEY = "gemini_routed_studio_theme";
    const SIDEBAR_COLLAPSED_KEY = "gemini_routed_studio_sidebar_collapsed";

    const state = {
        store: null,
        pendingAttachments: [],
        lastAssistantText: "",
        isSending: false,
        callbacks: {
            onConversationChange: null,
        },
    };

    const shared = {
        sidebar: document.getElementById("sidebar"),
        menuBtn: document.getElementById("sidebarMenuBtn"),
        searchBtn: document.getElementById("sidebarSearchBtn"),
        searchCard: document.getElementById("sidebarSearchCard"),
        newConversationBtn: document.getElementById("newConversationBtn"),
        sidebarConversationSearch: document.getElementById("sidebarConversationSearch"),
        sidebarConversationList: document.getElementById("sidebarConversationList"),
        sidebarModelName: document.getElementById("sidebarModelName"),
        sidebarModelSelect: document.getElementById("sidebarModelSelect"),
    };

    function uid() {
        return `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    }

    function nowIso() {
        return new Date().toISOString();
    }

    function createConversation() {
        return {
            id: uid(),
            title: "Workspace mới",
            created_at: nowIso(),
            updated_at: nowIso(),
            messages: [],
        };
    }

    function defaultStore() {
        const conversation = createConversation();
        return {
            settings: {
                model: bootstrap.defaults.model,
                temperature: bootstrap.defaults.temperature,
                max_output_tokens: bootstrap.defaults.max_output_tokens,
                system_instruction: "",
                theme: bootstrap.defaults.theme,
                stream: !!bootstrap.defaults.stream,
                prefer_markdown: !!bootstrap.defaults.prefer_markdown,
                enter_to_send: !!bootstrap.defaults.enter_to_send,
                persist_local: !!bootstrap.defaults.persist_local,
            },
            conversations: [conversation],
            activeConversationId: conversation.id,
        };
    }

    function loadStore() {
        try {
            const raw = localStorage.getItem(STORE_KEY);
            if (!raw) return defaultStore();
            const parsed = JSON.parse(raw);
            const base = defaultStore();
            return {
                settings: {
                    ...base.settings,
                    ...(parsed.settings || {}),
                },
                conversations: Array.isArray(parsed.conversations) && parsed.conversations.length
                    ? parsed.conversations
                    : base.conversations,
                activeConversationId:
                    parsed.activeConversationId ||
                    parsed.conversations?.[0]?.id ||
                    base.activeConversationId,
            };
        } catch (error) {
            return defaultStore();
        }
    }

    function saveStore() {
        if (!state.store?.settings?.persist_local) return;
        localStorage.setItem(STORE_KEY, JSON.stringify(state.store));
    }

    function getSettingValue(name) {
        return state.store?.settings?.[name];
    }

    function applyTheme(theme) {
        const resolved = theme === "system"
            ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
            : theme;

        document.documentElement.setAttribute("data-theme", resolved);
        localStorage.setItem(THEME_KEY, theme);
    }

    function applySidebarState() {
        if (!shared.sidebar) return;
        const collapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true";
        shared.sidebar.classList.toggle("is-collapsed", collapsed);
    }

    function toggleSidebar() {
        if (!shared.sidebar) return;
        const collapsed = !shared.sidebar.classList.contains("is-collapsed");
        shared.sidebar.classList.toggle("is-collapsed", collapsed);
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(collapsed));
    }

    function escapeHtml(text) {
        return String(text || "")
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#039;");
    }

    function formatDate(value) {
        try {
            return new Date(value).toLocaleString("vi-VN");
        } catch (error) {
            return value || "";
        }
    }

    function modelLabel(value) {
        const found = (bootstrap.models || []).find((item) => item.value === value);
        return found ? found.label : value || "Chưa chọn";
    }

    function prettifyAssistantText(text) {
        let output = String(text || "").trim();
        if (!output) return "";
        output = output.replace(/\r\n/g, "\n");
        output = output.replace(/\n{3,}/g, "\n\n");
        output = output.replace(/^([A-Za-zÀ-ỹ0-9][^\n:]{0,60}):$/gm, "## $1");
        output = output.replace(/^\s*[•-]\s+/gm, "- ");
        return output;
    }

    function renderMarkdown(text) {
        const cleaned = prettifyAssistantText(text);
        const rawHtml = marked.parse(cleaned, {
            breaks: true,
            gfm: true,
        });
        return DOMPurify.sanitize(rawHtml);
    }

    function getActiveConversation() {
        let conversation = state.store.conversations.find(
            (item) => item.id === state.store.activeConversationId
        );

        if (!conversation) {
            conversation = state.store.conversations[0];
            if (!conversation) {
                conversation = createConversation();
                state.store.conversations = [conversation];
            }
            state.store.activeConversationId = conversation.id;
        }

        return conversation;
    }

    function setActiveConversation(id) {
        state.store.activeConversationId = id;
        saveStore();
        renderSidebarConversations();
        state.callbacks.onConversationChange?.();
    }

    function inferConversationTitle(prompt, attachments) {
        const clean = String(prompt || "").trim().replace(/\s+/g, " ");
        if (clean) return clean.length > 56 ? `${clean.slice(0, 56)}…` : clean;
        if (attachments?.length) return `Tệp: ${attachments[0].name}`;
        return "Workspace mới";
    }

    function clearErrors() {
        document.querySelectorAll(".field-error").forEach((node) => {
            node.textContent = "";
            node.classList.remove("show");
        });
    }

    function setFieldError(name, message) {
        const node = document.querySelector(`[data-error-for="${name}"]`);
        if (!node) return;
        node.textContent = message;
        node.classList.add("show");
    }

    function updateSidebarModelUI() {
        const model = getSettingValue("model") || bootstrap.defaults.model;
        if (shared.sidebarModelName) shared.sidebarModelName.textContent = modelLabel(model);
        if (shared.sidebarModelSelect) shared.sidebarModelSelect.value = model;
    }

    function renderSidebarConversations() {
        if (!shared.sidebarConversationList) return;

        const keyword = shared.sidebarConversationSearch?.value.trim().toLowerCase() || "";
        const conversations = state.store.conversations.filter((conversation) => {
            const haystack = [
                conversation.title,
                ...conversation.messages.map((item) => item.text || ""),
            ].join(" ").toLowerCase();
            return haystack.includes(keyword);
        });

        if (!conversations.length) {
            shared.sidebarConversationList.innerHTML = `
                <div class="sidebar-empty">
                    ${state.store.conversations.length ? "Không tìm thấy conversation phù hợp." : "Chưa có conversation nào."}
                </div>
            `;
            return;
        }

        shared.sidebarConversationList.innerHTML = conversations.map((conversation) => {
            const activeClass = conversation.id === state.store.activeConversationId ? "active" : "";
            const lastMessage = conversation.messages[conversation.messages.length - 1];
            return `
                <button type="button" class="sidebar-conversation-item ${activeClass}" data-conversation-id="${conversation.id}">
                    <strong>${escapeHtml(conversation.title)}</strong>
                    <span>${escapeHtml((lastMessage?.text || "Chưa có nội dung").slice(0, 84))}</span>
                </button>
            `;
        }).join("");
    }

    function removeStoreIfDisabled() {
        if (!state.store.settings.persist_local) {
            localStorage.removeItem(STORE_KEY);
        }
    }

    function syncSettingsFromInputs(elements) {
        state.store.settings = {
            ...state.store.settings,
            model: elements.modelInput.value.trim() || bootstrap.defaults.model,
            temperature: Number(elements.temperatureInput.value),
            max_output_tokens: Number(elements.maxOutputTokensInput.value),
            system_instruction: elements.systemInstructionInput.value,
            theme: elements.themeSelect.value,
            stream: elements.streamMode.checked,
            prefer_markdown: elements.preferMarkdown.checked,
            enter_to_send: elements.enterToSend.checked,
            persist_local: elements.persistLocal.checked,
        };

        applyTheme(state.store.settings.theme);
        updateSidebarModelUI();
        renderSidebarConversations();
        removeStoreIfDisabled();
        saveStore();
    }

    function hydrateSettingsToInputs(elements) {
        const settings = state.store.settings;
        elements.modelInput.value = settings.model;
        elements.temperatureInput.value = settings.temperature;
        elements.temperatureValue.textContent = String(settings.temperature);
        elements.maxOutputTokensInput.value = settings.max_output_tokens;
        elements.systemInstructionInput.value = settings.system_instruction || "";
        elements.themeSelect.value = settings.theme || "dark";
        elements.streamMode.checked = !!settings.stream;
        elements.preferMarkdown.checked = !!settings.prefer_markdown;
        elements.enterToSend.checked = !!settings.enter_to_send;
        elements.persistLocal.checked = !!settings.persist_local;
    }

    function createNewConversation(goToChat = true) {
        const conversation = createConversation();
        state.store.conversations.unshift(conversation);
        state.store.activeConversationId = conversation.id;
        state.pendingAttachments = [];
        saveStore();
        renderSidebarConversations();
        if (goToChat && page !== "chat") {
            window.location.href = "/";
            return;
        }
        state.callbacks.onConversationChange?.();
    }

    function deleteActiveConversation() {
        if (state.store.conversations.length <= 1) {
            state.store.conversations = [createConversation()];
            state.store.activeConversationId = state.store.conversations[0].id;
        } else {
            state.store.conversations = state.store.conversations.filter(
                (item) => item.id !== state.store.activeConversationId
            );
            state.store.activeConversationId = state.store.conversations[0].id;
        }
        state.pendingAttachments = [];
        saveStore();
        renderSidebarConversations();
        state.callbacks.onConversationChange?.();
    }

    function exportActiveConversation() {
        const conversation = getActiveConversation();
        const blob = new Blob([JSON.stringify(conversation, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${(conversation.title || "conversation").replace(/[^\w\d-]+/g, "_")}.json`;
        link.click();
        URL.revokeObjectURL(url);
    }

    function initSharedSidebar() {
        applySidebarState();
        updateSidebarModelUI();
        renderSidebarConversations();

        shared.menuBtn?.addEventListener("click", toggleSidebar);
        shared.searchBtn?.addEventListener("click", () => {
            shared.searchCard?.classList.toggle("is-highlighted");
            shared.sidebarConversationSearch?.focus();
        });
        shared.newConversationBtn?.addEventListener("click", () => createNewConversation(true));
        shared.sidebarConversationSearch?.addEventListener("input", renderSidebarConversations);
        shared.sidebarConversationList?.addEventListener("click", (event) => {
            const button = event.target.closest("[data-conversation-id]");
            if (!button) return;
            const id = button.dataset.conversationId;
            state.store.activeConversationId = id;
            saveStore();
            renderSidebarConversations();
            if (page !== "chat") {
                window.location.href = "/";
            } else {
                state.callbacks.onConversationChange?.();
            }
        });
        shared.sidebarModelSelect?.addEventListener("change", () => {
            state.store.settings.model = shared.sidebarModelSelect.value;
            updateSidebarModelUI();
            saveStore();
            state.callbacks.onConversationChange?.();
        });
    }

    function initSettingsPage() {
        const elements = {
            modelInput: document.getElementById("modelInput"),
            temperatureInput: document.getElementById("temperatureInput"),
            temperatureValue: document.getElementById("temperatureValue"),
            maxOutputTokensInput: document.getElementById("maxOutputTokensInput"),
            systemInstructionInput: document.getElementById("systemInstructionInput"),
            themeSelect: document.getElementById("themeSelect"),
            streamMode: document.getElementById("streamMode"),
            preferMarkdown: document.getElementById("preferMarkdown"),
            enterToSend: document.getElementById("enterToSend"),
            persistLocal: document.getElementById("persistLocal"),
            resetSettingsBtn: document.getElementById("resetSettingsBtn"),
        };

        if (!elements.modelInput) return;

        state.callbacks.onConversationChange = () => {
            hydrateSettingsToInputs(elements);
            renderSidebarConversations();
            updateSidebarModelUI();
        };

        hydrateSettingsToInputs(elements);

        document.querySelectorAll(".model-chip").forEach((chip) => {
            chip.addEventListener("click", () => {
                elements.modelInput.value = chip.dataset.model || bootstrap.defaults.model;
                syncSettingsFromInputs(elements);
            });
        });

        elements.temperatureInput.addEventListener("input", () => {
            elements.temperatureValue.textContent = elements.temperatureInput.value;
            syncSettingsFromInputs(elements);
        });

        [
            elements.modelInput,
            elements.maxOutputTokensInput,
            elements.systemInstructionInput,
            elements.themeSelect,
            elements.streamMode,
            elements.preferMarkdown,
            elements.enterToSend,
            elements.persistLocal,
        ].forEach((element) => {
            element?.addEventListener("input", () => syncSettingsFromInputs(elements));
            element?.addEventListener("change", () => syncSettingsFromInputs(elements));
        });

        elements.resetSettingsBtn?.addEventListener("click", () => {
            state.store.settings = {
                ...state.store.settings,
                ...bootstrap.defaults,
                system_instruction: "",
            };
            hydrateSettingsToInputs(elements);
            updateSidebarModelUI();
            saveStore();
        });
    }

    function initChatPage() {
        const elements = {
            heroState: document.getElementById("heroState"),
            chatThread: document.getElementById("chatThread"),
            conversationTitle: document.getElementById("conversationTitle"),
            conversationMeta: document.getElementById("conversationMeta"),
            statusPill: document.getElementById("statusPill"),
            modelShortcutLabel: document.getElementById("modelShortcutLabel"),
            copyLastBtn: document.getElementById("copyLastBtn"),
            exportConversationBtn: document.getElementById("exportConversationBtn"),
            deleteConversationBtn: document.getElementById("deleteConversationBtn"),
            promptInput: document.getElementById("promptInput"),
            composerForm: document.getElementById("composerForm"),
            attachmentInput: document.getElementById("attachmentInput"),
            pendingAttachments: document.getElementById("pendingAttachments"),
            dropzone: document.getElementById("dropzone"),
            sendBtn: document.getElementById("sendBtn"),
        };

        if (!elements.composerForm || !elements.chatThread || !elements.conversationTitle) return;

        function setStatus(text, mode = "idle") {
            if (!elements.statusPill) return;
            elements.statusPill.textContent = text;
            elements.statusPill.dataset.mode = mode;
        }

        function renderThinkingDots() {
            return `
                <div class="thinking-indicator" aria-label="Gemini đang suy nghĩ">
                    <span></span><span></span><span></span>
                </div>
            `;
        }

        function renderMessageAttachments(attachments) {
            if (!attachments?.length) return "";
            return `
                <div class="chat-attachments">
                    ${attachments.map((item) => {
                        if (item.kind === "image") {
                            return `
                                <a class="chat-attachment image-attachment" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">
                                    <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.name)}" />
                                    <span>${escapeHtml(item.name)}</span>
                                </a>
                            `;
                        }
                        return `
                            <a class="chat-attachment file-attachment" href="${escapeHtml(item.url)}" target="_blank" rel="noreferrer">
                                <span class="file-chip">${item.kind === "pdf" ? "PDF" : "TXT"}</span>
                                <span>${escapeHtml(item.name)}</span>
                            </a>
                        `;
                    }).join("")}
                </div>
            `;
        }

        function renderPendingAttachments() {
            if (!elements.pendingAttachments) return;
            if (!state.pendingAttachments.length) {
                elements.pendingAttachments.innerHTML = `<div class="empty-attachments">Chưa có tệp nào trong lượt gửi này.</div>`;
                return;
            }

            elements.pendingAttachments.innerHTML = state.pendingAttachments.map((item) => {
                if (item.kind === "image") {
                    return `
                        <div class="attachment-card pending-image">
                            <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.name)}" />
                            <div class="attachment-card-meta">
                                <strong>${escapeHtml(item.name)}</strong>
                                <span>${escapeHtml(item.mime_type)}</span>
                            </div>
                            <button type="button" class="attachment-remove-btn" data-remove-id="${item.id}">✕</button>
                        </div>
                    `;
                }
                return `
                    <div class="attachment-card pending-file">
                        <div class="attachment-badge">${item.kind === "pdf" ? "PDF" : "TXT"}</div>
                        <div class="attachment-card-meta">
                            <strong>${escapeHtml(item.name)}</strong>
                            <span>${escapeHtml(item.mime_type)}</span>
                        </div>
                        <button type="button" class="attachment-remove-btn" data-remove-id="${item.id}">✕</button>
                    </div>
                `;
            }).join("");
        }

        function renderChat() {
            const conversation = getActiveConversation();

            elements.conversationTitle.textContent = conversation.title;
            elements.conversationMeta.textContent = `${conversation.messages.length} tin nhắn · cập nhật ${formatDate(conversation.updated_at)}`;
            if (elements.modelShortcutLabel) {
                elements.modelShortcutLabel.textContent = modelLabel(getSettingValue("model"));
            }

            if (!conversation.messages.length) {
                elements.heroState?.classList.remove("hidden");
                elements.chatThread.classList.add("hidden");
                elements.chatThread.innerHTML = "";
                state.lastAssistantText = "";
                return;
            }

            elements.heroState?.classList.add("hidden");
            elements.chatThread.classList.remove("hidden");
            elements.chatThread.innerHTML = conversation.messages.map((message) => {
                const roleLabel = message.role === "user" ? "User" : "Gemini";
                const bubbleClass = message.role === "user" ? "user-bubble" : "assistant-bubble";
                const bodyHtml = message.isThinking
                    ? renderThinkingDots()
                    : (message.role === "user"
                        ? `<div class="chat-message-body plain-chat-body">${escapeHtml(message.text || "").replaceAll("\n", "<br>")}</div>`
                        : `<div class="chat-message-body markdown-chat-body">${renderMarkdown(message.text || "")}</div>`);

                return `
                    <article class="chat-message ${bubbleClass}">
                        <div class="chat-message-top">
                            <span class="chat-role">${roleLabel}</span>
                            <span class="chat-time">${escapeHtml(formatDate(message.created_at))}</span>
                        </div>
                        ${bodyHtml}
                        ${message.isThinking ? "" : renderMessageAttachments(message.attachments)}
                    </article>
                `;
            }).join("");

            const lastAssistant = [...conversation.messages]
                .reverse()
                .find((item) => item.role === "model" && !item.isThinking);
            state.lastAssistantText = lastAssistant?.text || "";
            elements.chatThread.scrollTop = elements.chatThread.scrollHeight;
        }

        function refreshChatView() {
            renderChat();
            renderPendingAttachments();
            renderSidebarConversations();
            updateSidebarModelUI();
        }

        state.callbacks.onConversationChange = refreshChatView;

        async function uploadFiles(fileList) {
            if (!fileList?.length) return;
            const formData = new FormData();
            Array.from(fileList).forEach((file) => formData.append("files", file));

            setStatus("Đang upload tệp", "loading");
            const response = await fetch("/api/upload", {
                method: "POST",
                body: formData,
            });
            const result = await response.json();

            if (!response.ok || !result.ok) {
                throw new Error(result.error || "Upload thất bại.");
            }

            state.pendingAttachments.push(...result.files);
            renderPendingAttachments();
            setStatus("Upload thành công", "success");
        }

        function validateChatForm() {
            clearErrors();
            let valid = true;
            const prompt = elements.promptInput.value.trim();
            const model = getSettingValue("model");

            if (!model || !/^[A-Za-z0-9._-]{3,100}$/.test(model)) {
                setFieldError("model", "Model không hợp lệ. Hãy chỉnh ở sidebar hoặc trang Settings.");
                valid = false;
            }
            if (!prompt && state.pendingAttachments.length === 0) {
                setFieldError("prompt", "Hãy nhập prompt hoặc đính kèm ít nhất một tệp.");
                valid = false;
            }
            if (prompt.length > 6000) {
                setFieldError("prompt", "Prompt tối đa 6000 ký tự.");
                valid = false;
            }
            return valid;
        }

        function buildPayload(history, prompt, attachments) {
            return {
                history,
                prompt,
                attachments,
                model: getSettingValue("model"),
                temperature: getSettingValue("temperature"),
                max_output_tokens: getSettingValue("max_output_tokens"),
                system_instruction: getSettingValue("system_instruction"),
                prefer_markdown: !!getSettingValue("prefer_markdown"),
            };
        }

        async function sendSync(payload, assistantMessage, conversation) {
            const response = await fetch("/api/chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });
            const result = await response.json();

            if (result.errors) {
                Object.entries(result.errors).forEach(([field, message]) => setFieldError(field, message));
            }
            if (!response.ok || !result.ok) {
                throw new Error(result.error || "Không thể tạo phản hồi.");
            }

            assistantMessage.isThinking = false;
            assistantMessage.text = result.assistant_text || "";
            conversation.updated_at = nowIso();
            renderChat();
        }

        async function sendStream(payload, assistantMessage, conversation) {
            const response = await fetch("/api/chat/stream", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
            });

            if (!response.ok) {
                let result = {};
                try {
                    result = await response.json();
                } catch (error) {
                    result = {};
                }
                if (result.errors) {
                    Object.entries(result.errors).forEach(([field, message]) => setFieldError(field, message));
                }
                throw new Error(result.error || "Không thể khởi động stream.");
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder("utf-8");
            let buffer = "";
            let doneReceived = false;

            function handleBlock(block) {
                let eventName = "message";
                let dataStr = "";

                block.split("\n").forEach((line) => {
                    if (line.startsWith("event:")) eventName = line.slice(6).trim();
                    if (line.startsWith("data:")) dataStr += line.slice(5).trim();
                });

                if (!dataStr) return;
                const data = JSON.parse(dataStr);

                if (eventName === "delta") {
                    assistantMessage.isThinking = false;
                    assistantMessage.text += data.text || "";
                    renderChat();
                }
                if (eventName === "done") {
                    assistantMessage.isThinking = false;
                    assistantMessage.text = data.assistant_text || assistantMessage.text;
                    conversation.updated_at = nowIso();
                    doneReceived = true;
                    renderChat();
                }
                if (eventName === "error") {
                    throw new Error(data.message || "Lỗi trong quá trình stream.");
                }
            }

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                buffer += decoder.decode(value, { stream: true });
                const blocks = buffer.split("\n\n");
                buffer = blocks.pop() || "";
                for (const block of blocks) {
                    if (block.trim()) handleBlock(block);
                }
            }

            if (!doneReceived && !assistantMessage.text) {
                throw new Error("Stream kết thúc nhưng không có dữ liệu trả về.");
            }
        }

        async function handleSubmit(event) {
            event.preventDefault();
            if (state.isSending) return;
            if (!validateChatForm()) {
                setStatus("Kiểm tra lại dữ liệu", "error");
                return;
            }

            const conversation = getActiveConversation();
            const prompt = elements.promptInput.value.trim();
            const attachments = [...state.pendingAttachments];
            const history = conversation.messages
                .filter((message) => !message.isThinking)
                .slice(-18)
                .map((message) => ({
                    role: message.role,
                    text: message.text,
                    attachments: message.attachments || [],
                }));

            const userMessage = {
                id: uid(),
                role: "user",
                text: prompt,
                attachments,
                created_at: nowIso(),
            };
            const assistantMessage = {
                id: uid(),
                role: "model",
                text: "",
                attachments: [],
                created_at: nowIso(),
                isThinking: true,
            };

            if (!conversation.messages.length) {
                conversation.title = inferConversationTitle(prompt, attachments);
            }

            conversation.messages.push(userMessage, assistantMessage);
            conversation.updated_at = nowIso();
            state.pendingAttachments = [];
            elements.promptInput.value = "";
            refreshChatView();
            saveStore();

            const payload = buildPayload(history, prompt, attachments);
            state.isSending = true;
            elements.sendBtn.disabled = true;

            try {
                if (getSettingValue("stream")) {
                    setStatus("Gemini đang suy nghĩ", "loading");
                    await sendStream(payload, assistantMessage, conversation);
                } else {
                    setStatus("Gemini đang xử lý", "loading");
                    await sendSync(payload, assistantMessage, conversation);
                }
                saveStore();
                renderSidebarConversations();
                setStatus("Hoàn tất", "success");
            } catch (error) {
                assistantMessage.isThinking = false;
                assistantMessage.text = `## Lỗi\n\n${error.message || "Không thể tạo phản hồi."}`;
                conversation.updated_at = nowIso();
                refreshChatView();
                saveStore();
                setStatus("Có lỗi", "error");
            } finally {
                state.isSending = false;
                elements.sendBtn.disabled = false;
            }
        }

        elements.composerForm.addEventListener("submit", handleSubmit);
        elements.promptInput.addEventListener("keydown", (event) => {
            if (!getSettingValue("enter_to_send")) return;
            if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                elements.composerForm.requestSubmit();
            }
        });

        elements.attachmentInput?.addEventListener("change", async (event) => {
            const files = event.target.files;
            if (!files?.length) return;
            try {
                await uploadFiles(files);
            } catch (error) {
                setStatus(error.message || "Upload thất bại", "error");
            } finally {
                elements.attachmentInput.value = "";
            }
        });

        elements.pendingAttachments?.addEventListener("click", (event) => {
            const button = event.target.closest("[data-remove-id]");
            if (!button) return;
            state.pendingAttachments = state.pendingAttachments.filter(
                (item) => item.id !== button.dataset.removeId
            );
            renderPendingAttachments();
        });

        ["dragenter", "dragover"].forEach((eventName) => {
            elements.dropzone?.addEventListener(eventName, (event) => {
                event.preventDefault();
                elements.dropzone.classList.add("is-dragover");
            });
        });
        ["dragleave", "drop"].forEach((eventName) => {
            elements.dropzone?.addEventListener(eventName, (event) => {
                event.preventDefault();
                elements.dropzone.classList.remove("is-dragover");
            });
        });
        elements.dropzone?.addEventListener("drop", async (event) => {
            const files = event.dataTransfer?.files;
            if (!files?.length) return;
            try {
                await uploadFiles(files);
            } catch (error) {
                setStatus(error.message || "Upload thất bại", "error");
            }
        });

        document.querySelectorAll(".prompt-chip").forEach((button) => {
            button.addEventListener("click", () => {
                elements.promptInput.value = button.dataset.prompt || "";
                elements.promptInput.focus();
            });
        });

        elements.copyLastBtn?.addEventListener("click", async () => {
            if (!state.lastAssistantText) {
                setStatus("Chưa có phản hồi để copy", "error");
                return;
            }
            try {
                await navigator.clipboard.writeText(state.lastAssistantText);
                setStatus("Đã copy phản hồi cuối", "success");
            } catch (error) {
                setStatus("Không thể copy tự động", "error");
            }
        });

        elements.exportConversationBtn?.addEventListener("click", exportActiveConversation);
        elements.deleteConversationBtn?.addEventListener("click", deleteActiveConversation);

        refreshChatView();
        setStatus("Ready", "success");
    }

    state.store = loadStore();
    applyTheme(state.store.settings.theme || "dark");
    initSharedSidebar();

    if (page === "settings") initSettingsPage();
    if (page === "chat") initChatPage();
});
