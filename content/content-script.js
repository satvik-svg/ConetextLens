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
    window.addEventListener("scroll", onViewportChange, { passive: true });
    window.addEventListener("contextlens:urlchange", onPotentialUrlChange);
    window.addEventListener("popstate", onPotentialUrlChange);

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") {
        return;
      }
      if (changes[STORAGE_KEYS.SETTINGS]) {
        settings = mergeSettings(changes[STORAGE_KEYS.SETTINGS].newValue);
      }
      if (changes[STORAGE_KEYS.HIGHLIGHTS]) {
        loadHighlightsForCurrentPage().then(scheduleHighlightReapply).catch(() => {});
      }
    });
  }

  function setupPopup() {
    let host = document.getElementById(POPUP_HOST_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = POPUP_HOST_ID;
      host.style.position = "fixed";
      host.style.left = "0";
      host.style.top = "0";
      host.style.width = "0";
      host.style.height = "0";
      host.style.zIndex = "2147483647";
      host.style.pointerEvents = "none";
      document.documentElement.appendChild(host);
    }

    const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
        }
        .panel {
          all: initial;
          font-family: "SF Pro Text", "Segoe UI", sans-serif;
          position: absolute;
          width: ${POPUP_MAX_WIDTH}px;
          max-width: min(${POPUP_MAX_WIDTH}px, calc(100vw - 16px));
          background: #0f172a;
          color: #e2e8f0;
          border: 1px solid #334155;
          border-radius: 10px;
          box-shadow: 0 10px 28px rgba(2, 6, 23, 0.45);
          overflow: hidden;
          pointer-events: auto;
          display: none;
        }
        .header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 10px 12px;
          border-bottom: 1px solid #334155;
          background: #111827;
          gap: 10px;
        }
        .title {
          font-size: 13px;
          line-height: 1.2;
          color: #cbd5e1;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          max-width: 250px;
        }
        .close {
          all: unset;
          color: #94a3b8;
          cursor: pointer;
          font-size: 16px;
          line-height: 1;
          padding: 2px 4px;
          border-radius: 6px;
        }
        .close:hover,
        .close:focus-visible {
          background: #1e293b;
          color: #f8fafc;
          outline: none;
        }
        .body {
          display: block;
          padding: 12px;
          font-size: 13px;
          line-height: 1.5;
          color: #f1f5f9;
          max-height: 260px;
          overflow: auto;
          white-space: pre-wrap;
          word-break: break-word;
