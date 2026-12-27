// Bilingual+ dictionaries (zh / en / ko), zero external dependencies.
const I18N = {
  zh: {
    "tab.chat": "对话", "tab.monitor": "监控", "tab.requests": "请求", "tab.models": "模型", "tab.about": "关于",
    "chat.new": "新对话", "chat.import": "导入会话 (.md / .json)", "chat.hideList": "收起侧栏", "chat.search": "搜索会话…",
    "chat.export": "导出", "chat.delete": "删除当前会话", "chat.emptyTitle": "今天想跑点什么？",
    "chat.subtitleReady": "VoltaXceed 推理引擎已就绪 · {model} · 上下文 {ctx} tok",
    "chat.subtitleLoading": "模型加载中或尚未加载，发送消息前请确认服务状态",
    "composer.placeholder": "输入消息…（Enter 发送，Shift+Enter 换行，可粘贴图片）",
    "composer.attach": "附加图片", "composer.stop": "停止", "composer.send": "发送",
    "drawer.title": "生成参数", "drawer.system": "System Prompt（每轮会话默认）", "drawer.thinking": "推理强度 reasoning_effort",
    "drawer.stream": "流式输出 (SSE)", "drawer.keepReason": "历史中携带 reasoning_content", "drawer.reset": "恢复服务端默认",
    "edit.banner": "正在编辑历史消息，发送后将从这里重新生成（原分支保留在本地历史中）。", "edit.cancel": "取消编辑",
    "mon.refresh": "刷新", "mon.share": "导出快照", "mon.trend": "实时速率与负载趋势", "mon.tier": "MoE 专家驻留与硬件状态",
    "mon.cache": "前缀缓存与调度统计",
    "req.title": "API 请求监控", "req.clear": "清除已完成", "req.model": "模型状态", "req.count": "请求总数",
    "req.avgSpeed": "平均解码速度", "req.lastWall": "最近耗时", "req.filterAll": "全部状态", "req.filterActive": "进行中",
    "req.filterDone": "已完成", "req.filterErr": "错误", "req.filterDisc": "中断/取消", "req.search": "搜索 ID / 路径 / 模型…",
    "req.fWall": "总耗时", "req.fFirst": "首字延迟 TTFT", "req.noSel": "选择左侧一条请求查看详情",
    "req.noSelSub": "显示输入、输出、推理过程与原始响应，以及 TTFT / tok/s 指标",
    "models.active": "当前已加载模型", "models.sleep": "休眠 (Sleep)", "models.wake": "唤醒 (Wake)", "models.unload": "卸载模型",
    "models.catalog": "模型目录（Router Mode / 热切换）",
    "about.server": "服务信息", "about.template": "查看 Chat Template", "about.prefs": "偏好与连接", "about.clear": "清除",
    "about.theme": "主题", "about.lang": "界面语言", "about.showReason": "默认展开推理过程", "about.enterSend": "Enter 发送消息",
    "about.api": "兼容 API 与调用示例", "theme.dark": "深色", "theme.light": "浅色", "theme.system": "跟随系统",
    "common.copy": "复制", "common.copied": "已复制", "common.ok": "完成", "common.copyCurl": "复制 curl 示例",
    "auth.title": "需要 API Key", "auth.hint": "服务器开启了鉴权，请输入 API Key：", "auth.save": "保存",
    "warn.storageFull": "Browser storage is full — 部分聊天历史未能写入浏览器，建议导出重要会话。",
    "pill.connecting": "连接中…", "pill.ready": "就绪", "pill.idle": "空闲", "pill.generating": "生成中", "pill.reading": "预填充中",
    "pill.queued": "排队中", "pill.loading": "加载模型中", "pill.sleeping": "休眠中", "pill.unloaded": "未加载模型",
    "pill.keyNeeded": "需要 API Key", "pill.unreachable": "无法连接服务器", "pill.stale": "数据更新中…",
    "state.idle": "等待请求", "state.generating": "正在解码生成", "state.reading": "正在预填充 Prompt", "state.queued": "请求排队中",
    "state.loading": "模型加载中", "state.sleeping": "引擎休眠中（可唤醒）", "state.unloaded": "模型未加载（可加载或发送消息触发加载）",
    "model.load": "加载", "model.swap": "切换到此模型", "model.loaded": "已加载", "model.unload": "卸载", "model.notLoaded": "未加载",
    "toast.storageFullTitle": "存储空间不足", "toast.storageFullText": "Browser storage is full. 旧聊天保存失败，请先导出备份。",
    "toast.sendEmpty": "请先输入内容", "toast.stopped": "已停止生成", "toast.loadOk": "模型加载完成", "toast.loadFail": "模型加载失败",
    "toast.unloadOk": "模型已卸载", "toast.keySaved": "API Key 已保存", "toast.contextExceeded": "上下文超限：请缩短输入或开启新对话",
    "suggest.1.title": "介绍一下你自己", "suggest.1.prompt": "请用三点简要介绍你自己和你擅长的事情。",
    "suggest.2.title": "写一段 Python 代码", "suggest.2.prompt": "用 Python 写一个快速排序实现，并解释时间复杂度。",
    "suggest.3.title": "解释 V100 推理优化", "suggest.3.prompt": "简要说明在 Tesla V100 上做 LLM 推理时，为什么专家缓存命中率对 decode 速度影响很大。",
    "suggest.4.title": "翻译一句话", "suggest.4.prompt": "把「台上一分钟，台下十年功」翻译成英文，给出三个不同风格的译法。",
  },
  en: {
    "tab.chat": "Chat", "tab.monitor": "Monitor", "tab.requests": "Requests", "tab.models": "Models", "tab.about": "About",
    "chat.new": "New chat", "chat.import": "Import chats (.md / .json)", "chat.hideList": "Hide sidebar", "chat.search": "Search chats…",
    "chat.export": "Export", "chat.delete": "Delete current chat", "chat.emptyTitle": "What are we working on?",
    "chat.subtitleReady": "VoltaXceed engine ready · {model} · Context {ctx} tok",
    "chat.subtitleLoading": "Model is loading or unloaded — check server state before sending",
    "composer.placeholder": "Ask anything… (Enter to send, Shift+Enter for newline, paste images)",
    "composer.attach": "Attach image", "composer.stop": "Stop", "composer.send": "Send",
    "drawer.title": "Chat settings", "drawer.system": "System prompt", "drawer.thinking": "Reasoning effort",
    "drawer.stream": "Stream response (SSE)", "drawer.keepReason": "Replay reasoning_content in history", "drawer.reset": "Reset to server defaults",
    "edit.banner": "Editing a past message. Sending regenerates from here (previous branch is kept in local history).", "edit.cancel": "Cancel edit",
    "mon.refresh": "Refresh", "mon.share": "Share snapshot", "mon.trend": "Live throughput & load", "mon.tier": "MoE residency & hardware",
    "mon.cache": "Prefix cache & scheduler",
    "req.title": "API Monitor", "req.clear": "Clear finished", "req.model": "Model state", "req.count": "Requests",
    "req.avgSpeed": "Avg decode speed", "req.lastWall": "Last wall time", "req.filterAll": "All states", "req.filterActive": "Active",
    "req.filterDone": "Completed", "req.filterErr": "Errors", "req.filterDisc": "Disconnected", "req.search": "Search ID / path / model…",
    "req.fWall": "Wall time", "req.fFirst": "Time to first token", "req.noSel": "Select a request on the left to inspect",
    "req.noSelSub": "Shows input, output, reasoning and raw response with TTFT and tok/s timings",
    "models.active": "Loaded model", "models.sleep": "Sleep", "models.wake": "Wake", "models.unload": "Unload model",
    "models.catalog": "Model catalog (Router mode / hot-swap)",
    "about.server": "Server information", "about.template": "View chat template", "about.prefs": "Preferences & connection", "about.clear": "Clear",
    "about.theme": "Theme", "about.lang": "Language", "about.showReason": "Expand reasoning by default", "about.enterSend": "Enter sends message",
    "about.api": "Compatible APIs & example", "theme.dark": "Dark", "theme.light": "Light", "theme.system": "System",
    "common.copy": "Copy", "common.copied": "Copied", "common.ok": "Done", "common.copyCurl": "Copy curl example",
    "auth.title": "API key required", "auth.hint": "This server requires authentication:", "auth.save": "Save",
    "warn.storageFull": "Browser storage is full — some chats could not be saved locally. Export important chats.",
    "pill.connecting": "Connecting…", "pill.ready": "Ready", "pill.idle": "Idle", "pill.generating": "Generating", "pill.reading": "Reading",
    "pill.queued": "Queued", "pill.loading": "Loading", "pill.sleeping": "Sleeping", "pill.unloaded": "Unloaded",
    "pill.keyNeeded": "API key needed", "pill.unreachable": "Server unreachable", "pill.stale": "Reconnecting…",
    "state.idle": "Waiting for a request", "state.generating": "Generating tokens", "state.reading": "Reading prompt", "state.queued": "Requests queued",
    "state.loading": "Loading model", "state.sleeping": "Engine sleeping (wake to resume)", "state.unloaded": "Model unloaded",
    "model.load": "Load", "model.swap": "Switch to model", "model.loaded": "Loaded", "model.unload": "Unload", "model.notLoaded": "Not loaded",
    "toast.storageFullTitle": "Storage full", "toast.storageFullText": "Browser storage is full. Saving old chats failed — export backups.",
    "toast.sendEmpty": "Type a message first", "toast.stopped": "Generation stopped", "toast.loadOk": "Model loaded", "toast.loadFail": "Model load failed",
    "toast.unloadOk": "Model unloaded", "toast.keySaved": "API key saved", "toast.contextExceeded": "Context length exceeded — shorten the prompt or start a new chat",
    "suggest.1.title": "Introduce yourself", "suggest.1.prompt": "Briefly introduce yourself and three things you are good at.",
    "suggest.2.title": "Write Python code", "suggest.2.prompt": "Write a quicksort in Python and explain its time complexity.",
    "suggest.3.title": "Explain V100 inference", "suggest.3.prompt": "Why does MoE expert cache hit rate strongly affect LLM decode speed on Tesla V100?",
    "suggest.4.title": "Translate a proverb", "suggest.4.prompt": "Translate “One minute on stage takes ten years off stage” into English in three different styles.",
  },
  ko: {
    "tab.chat": "채팅", "tab.monitor": "모니터", "tab.requests": "요청", "tab.models": "모델", "tab.about": "정보",
    "chat.new": "새 채팅", "chat.import": "채팅 가져오기", "chat.hideList": "사이드바 닫기", "chat.search": "채팅 검색…",
    "chat.export": "낳기", "chat.delete": "현재 채팅 삭제", "chat.emptyTitle": "무엇을 도와드릴까요?",
    "chat.subtitleReady": "VoltaXceed 엔진 준비됨 · {model} · 컨텍스트 {ctx} tok",
    "chat.subtitleLoading": "모델을 불러오는 중이거나 로드되지 않았습니다",
    "composer.placeholder": "메시지를 입력하세요… (Enter 전송, Shift+Enter 줄바꿈)",
    "composer.attach": "이미지 첨부", "composer.stop": "중지", "composer.send": "전송",
    "drawer.title": "생성 설정", "drawer.system": "시스템 프롬프트", "drawer.thinking": "추론 강도 reasoning_effort",
    "drawer.stream": "스트리밍 출력 (SSE)", "drawer.keepReason": "이전 reasoning_content 포함", "drawer.reset": "서버 기본값으로",
    "edit.banner": "이전 메시지를 편집 중입니다. 전송하면 해당 지점부터 다시 생성합니다.", "edit.cancel": "편집 취소",
    "mon.refresh": "새로고침", "mon.share": "스냅숏 낳기", "mon.trend": "실시간 속도 및 부하", "mon.tier": "MoE 상주 및 하드웨어",
    "mon.cache": "프리픽스 캐시 및 스케줄러",
    "req.title": "API 모니터", "req.clear": "완료 항목 지우기", "req.model": "모델 상태", "req.count": "요청 수",
    "req.avgSpeed": "평균 디코드 속도", "req.lastWall": "최근 소요 시간", "req.filterAll": "전체", "req.filterActive": "진행 중",
    "req.filterDone": "완료됨", "req.filterErr": "오류", "req.filterDisc": "끊김", "req.search": "ID / 경로 / 모델 검색…",
    "req.fWall": "전체 시간", "req.fFirst": "첫 토큰 지연", "req.noSel": "왼쪽에서 요청을 선택하세요",
    "req.noSelSub": "입력, 출력, 추론, 원본 응답과 TTFT / tok/s 지표를 표시합니다",
    "models.active": "로드된 모델", "models.sleep": "절전 (Sleep)", "models.wake": "깨우기 (Wake)", "models.unload": "모델 언로드",
    "models.catalog": "모델 카탈로그 (라우터 모드 / 핫스왑)",
    "about.server": "서버 정보", "about.template": "채팅 템플릿 보기", "about.prefs": "환경 설정 및 연결", "about.clear": "지우기",
    "about.theme": "테마", "about.lang": "언어", "about.showReason": "추론 과정 기본 펼침", "about.enterSend": "Enter로 전송",
    "about.api": "호환 API 및 예제", "theme.dark": "다크", "theme.light": "라이트", "theme.system": "시스템",
    "common.copy": "복사", "common.copied": "복사됨", "common.ok": "확인", "common.copyCurl": "curl 예제 복사",
    "auth.title": "API 키 필요", "auth.hint": "서버에 API 키를 입력하세요:", "auth.save": "저장",
    "warn.storageFull": "Browser storage is full — 일부 채팅을 저장하지 못했습니다.",
    "pill.connecting": "연결 중…", "pill.ready": "준비됨", "pill.idle": "유휴", "pill.generating": "생성 중", "pill.reading": "프롬프트 읽는 중",
    "pill.queued": "대기 중", "pill.loading": "로딩 중", "pill.sleeping": "절전 중", "pill.unloaded": "언로드됨",
    "pill.keyNeeded": "API 키 필요", "pill.unreachable": "서버 연결 끊김", "pill.stale": "재연결 중…",
    "state.idle": "요청 대기 중", "state.generating": "토큰 생성 중", "state.reading": "프롬프트 읽는 중", "state.queued": "요청 대기열",
    "state.loading": "모델 로딩 중", "state.sleeping": "엔진 절전 중", "state.unloaded": "모델 언로드됨",
    "model.load": "로드", "model.swap": "이 모델로 전환", "model.loaded": "로드됨", "model.unload": "언로드", "model.notLoaded": "로드 안 됨",
    "toast.storageFullTitle": "저장 공간 부족", "toast.storageFullText": "Browser storage is full.",
    "toast.sendEmpty": "메시지를 입력하세요", "toast.stopped": "생성이 중지됨", "toast.loadOk": "모델 로드됨", "toast.loadFail": "모델 로드 실패",
    "toast.unloadOk": "모델 언로드됨", "toast.keySaved": "API 키 저장됨", "toast.contextExceeded": "컨텍스트 길이 초과",
    "suggest.1.title": "자기소개", "suggest.1.prompt": "자신을 간단히 소개하고 잘하는 것 세 가지를 알려주세요.",
    "suggest.2.title": "Python 코드 작성", "suggest.2.prompt": "Python으로 퀵소트를 구현하고 시간 복잡도를 설명해주세요.",
    "suggest.3.title": "V100 추론 설명", "suggest.3.prompt": "Tesla V100에서 MoE 전문가 캐시 적중률이 디코드 속도에 미치는 영향을 설명해주세요.",
    "suggest.4.title": "속담 번역", "suggest.4.prompt": "Translate “One minute on stage takes ten years off stage” into English in three styles.",
  },
};

let currentLang = "zh";
function detectDefaultLang() {
  try {
    const saved = localStorage.getItem("vx_ui_lang") || localStorage.getItem("cx_lang");
    if (saved === "zh" || saved === "en" || saved === "ko") return saved;
  } catch (_) {}
  const nav = (navigator.language || "en").toLowerCase();
  if (nav.startsWith("zh")) return "zh";
  if (nav.startsWith("ko")) return "ko";
  return "en";
}
function t(key, vars) {
  const dict = I18N[currentLang] || I18N.zh;
  let s = dict[key] != null ? dict[key] : (I18N.en[key] != null ? I18N.en[key] : key);
  if (vars) for (const k of Object.keys(vars)) s = s.split("{" + k + "}").join(String(vars[k]));
  return s;
}
function applyI18n() {
  currentLang = ["zh", "en", "ko"].includes(currentLang) ? currentLang : detectDefaultLang();
  document.documentElement.lang = currentLang === "zh" ? "zh-CN" : currentLang;
  document.querySelectorAll("[data-i18n]").forEach(el => { el.textContent = t(el.getAttribute("data-i18n")); });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(el => { el.placeholder = t(el.getAttribute("data-i18n-placeholder")); });
  document.querySelectorAll("[data-i18n-title]").forEach(el => { el.title = t(el.getAttribute("data-i18n-title")); });
  const ls = document.getElementById("lang-select");
  if (ls) ls.value = currentLang;
  document.querySelectorAll("#lang-seg button").forEach(b => b.setAttribute("aria-checked", String(b.dataset.v === currentLang)));
}
