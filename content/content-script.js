(() => {
  "use strict";

  const MESSAGE_TYPES = {
    EXPLAIN_TERM: "CONTEXTLENS_EXPLAIN_TERM"
  };

  const SUPPORTED_PROVIDERS = ["openai", "anthropic", "groq", "gemini"];

  const STORAGE_KEYS = {
    SETTINGS: "contextLensSettings",
    HIGHLIGHTS: "contextLensHighlightsV1"
  };

  const DEFAULT_SETTINGS = {
    provider: "openai",
    models: {
      openai: "gpt-4o-mini",
      anthropic: "claude-3-5-haiku-latest",
      groq: "llama-3.1-8b-instant",
      gemini: "gemini-2.0-flash"
    },
    apiKeys: {
      openai: "",
      anthropic: "",
      groq: "",
      gemini: ""
    }
  };

  const SITE_CONFIGS = {
    "chatgpt.com": {
      selectors: [
        '[data-message-author-role="assistant"]',
        'article [data-message-author-role="assistant"]',
        "main article"
      ]
    },
    "chat.openai.com": {
      selectors: [
        '[data-message-author-role="assistant"]',
        'article [data-message-author-role="assistant"]',
        "main article"
      ]
    },
    "claude.ai": {
      selectors: [
        '[data-testid="assistant-turn"]',
        '[data-testid="chat-message-content"]',
        "main [class*='prose']",
        "main article"
      ]
    }
  };

  const POPUP_MAX_WIDTH = 340;
  const POPUP_GAP = 10;
  const POPUP_VIEWPORT_PADDING = 8;
  const HIGHLIGHT_CLASS = "contextlens-highlight";
  const HIGHLIGHT_ATTR = "data-contextlens-highlight-id";
  const POPUP_HOST_ID = "contextlens-popup-host";
  const STYLE_ID = "contextlens-highlight-style";
  const MAX_HIGHLIGHTS_PER_PAGE = 250;
  const EXTENSION_RELOAD_ERROR = "Extension was updated. Refresh this tab and try again.";

  let settings = structuredClone(DEFAULT_SETTINGS);
  let currentUrl = location.href;
  let currentPageKey = buildPageKey();
  let highlightMap = new Map();
  let popupState = null;
  let popupRefs = null;
  let mutationObserver = null;
  let reapplyTimer = null;

  bootstrap().catch((error) => {
    console.error("ContextLens bootstrap failed", error);
  });

  async function bootstrap() {
    injectHighlightStyles();
    setupPopup();
    installHistoryHooks();
    bindEventListeners();
    await loadSettings();
    await loadHighlightsForCurrentPage();
    scheduleHighlightReapply();
    startMutationObserver();
  }

  function bindEventListeners() {
    document.addEventListener("dblclick", onDoubleClick, true);
    document.addEventListener("click", onDocumentClick, true);
    document.addEventListener("keydown", onDocumentKeyDown, true);

    window.addEventListener("resize", onViewportChange, { passive: true });
