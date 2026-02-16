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
        }
        .meta {
          display: block;
          padding: 8px 12px 10px;
          border-top: 1px solid #334155;
          font-size: 11px;
          color: #94a3b8;
        }
        .error {
          color: #fda4af;
        }
      </style>
      <section class="panel" role="dialog" aria-live="polite" aria-label="ContextLens explanation popup">
        <header class="header">
          <span class="title"></span>
          <button class="close" type="button" aria-label="Close explanation">×</button>
        </header>
        <div class="body"></div>
        <div class="meta"></div>
      </section>
    `;

    popupRefs = {
      host,
      panel: shadow.querySelector(".panel"),
      title: shadow.querySelector(".title"),
      body: shadow.querySelector(".body"),
      meta: shadow.querySelector(".meta"),
      close: shadow.querySelector(".close")
    };

    popupRefs.close.addEventListener("click", closePopup);
  }

  function injectHighlightStyles() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${HIGHLIGHT_CLASS} {
        text-decoration: underline 2px rgba(245, 158, 11, 0.9) !important;
        text-underline-offset: 2px !important;
        background: rgba(251, 191, 36, 0.12) !important;
        border-radius: 3px !important;
        cursor: pointer !important;
      }

      .${HIGHLIGHT_CLASS}:focus-visible {
        outline: 2px solid rgba(59, 130, 246, 0.9) !important;
        outline-offset: 2px !important;
      }
    `;

    document.head.appendChild(style);
  }

  async function onDoubleClick(event) {
    if (isInsidePopup(event.target)) {
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      return;
    }

    const rawSelectedText = selection.toString();
    const term = normalizeSelectedTerm(rawSelectedText);
    if (!term) {
      return;
    }

    const sourceRange = selection.getRangeAt(0).cloneRange();
    const responseContainer = findClosestResponseContainer(sourceRange.startContainer);
    if (!responseContainer) {
      return;
    }

    const anchorRect = getSelectionRect(sourceRange);
    if (!anchorRect) {
      return;
    }

    const contextInfo = buildContextInfo(responseContainer, sourceRange, term);
    const existing = findExistingHighlight(term, contextInfo.contextBefore, contextInfo.contextAfter);

    if (existing) {
      const existingElement = document.querySelector(`[${HIGHLIGHT_ATTR}="${cssEscape(existing.id)}"]`);
      openPopup({
        term: existing.term,
        explanation: existing.explanation,
        meta: formatMeta(existing.meta),
        anchorElement: existingElement,
        fallbackRect: anchorRect
      });
      return;
    }

    openPopup({
      term,
      explanation: "Loading explanation...",
      meta: "",
      anchorRange: sourceRange,
      fallbackRect: anchorRect,
      isLoading: true
    });

    try {
      const response = await sendRuntimeMessage({
        type: MESSAGE_TYPES.EXPLAIN_TERM,
        term,
        context: contextInfo.contextSnippet,
        language: navigator.language || "en-US",
        pageKey: currentPageKey
      });

      if (!response || !response.ok) {
        throw new Error(response && response.error ? response.error : "Unable to generate explanation");
      }

      const record = {
        id: generateId(),
        term,
        explanation: response.explanation,
        contextBefore: contextInfo.contextBefore,
        contextAfter: contextInfo.contextAfter,
        contextSnippet: contextInfo.contextSnippet,
        containerHint: contextInfo.containerHint,
        startOffset: contextInfo.startOffset,
        createdAt: Date.now(),
        meta: response.meta || {}
      };

      const highlightedElement = applyHighlightRecord(record, responseContainer);
      highlightMap.set(record.id, record);
      await persistHighlightsForCurrentPage();

      openPopup({
        term,
        explanation: response.explanation,
        meta: formatMeta(response.meta),
        anchorElement: highlightedElement,
        anchorRange: sourceRange,
        fallbackRect: anchorRect
      });
    } catch (error) {
      const userFacingError = normalizeUserFacingError(error);
      openPopup({
        term,
        explanation: `ContextLens error: ${userFacingError}`,
        meta: "",
        anchorRange: sourceRange,
        fallbackRect: anchorRect,
        isError: true
      });
    }
  }

  function onDocumentClick(event) {
    if (isInsidePopup(event.target)) {
      return;
    }

    const highlightElement = event.target.closest(`[${HIGHLIGHT_ATTR}]`);
    if (!highlightElement) {
      return;
    }

    const highlightId = highlightElement.getAttribute(HIGHLIGHT_ATTR);
    const record = highlightMap.get(highlightId);
    if (!record) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    openPopup({
      term: record.term,
      explanation: record.explanation,
      meta: formatMeta(record.meta),
      anchorElement: highlightElement
    });
  }

  function onDocumentKeyDown(event) {
    if (event.key === "Escape") {
      closePopup();
      return;
    }

    const triggerKeys = event.key === "Enter" || event.key === " ";
    if (!triggerKeys) {
      return;
    }

    const target = event.target;
    if (!target || !(target instanceof Element)) {
      return;
    }

    const highlightElement = target.closest(`[${HIGHLIGHT_ATTR}]`);
    if (!highlightElement) {
      return;
    }

    const highlightId = highlightElement.getAttribute(HIGHLIGHT_ATTR);
    const record = highlightMap.get(highlightId);
    if (!record) {
      return;
    }

    event.preventDefault();
    openPopup({
      term: record.term,
      explanation: record.explanation,
      meta: formatMeta(record.meta),
      anchorElement: highlightElement
    });
  }

  function onViewportChange() {
    if (!popupState || !popupState.isOpen) {
      return;
    }
    positionPopup();
  }

  function onPotentialUrlChange() {
    if (location.href === currentUrl) {
      return;
    }

    currentUrl = location.href;
    currentPageKey = buildPageKey();
    closePopup();

    loadHighlightsForCurrentPage()
      .then(() => scheduleHighlightReapply())
      .catch((error) => console.error("ContextLens URL change reload failed", error));
  }

  async function loadSettings() {
    const stored = await storageGet(STORAGE_KEYS.SETTINGS);
    settings = mergeSettings(stored[STORAGE_KEYS.SETTINGS]);
  }

  async function loadHighlightsForCurrentPage() {
    const stored = await storageGet(STORAGE_KEYS.HIGHLIGHTS);
    const all = stored[STORAGE_KEYS.HIGHLIGHTS] || {};
    const pageList = Array.isArray(all[currentPageKey]) ? all[currentPageKey] : [];

    highlightMap = new Map();
    for (const item of pageList) {
      if (!item || !item.id || !item.term || !item.explanation) {
        continue;
      }
      highlightMap.set(item.id, item);
    }
  }

  async function persistHighlightsForCurrentPage() {
    const stored = await storageGet(STORAGE_KEYS.HIGHLIGHTS);
    const all = stored[STORAGE_KEYS.HIGHLIGHTS] || {};

    const sorted = Array.from(highlightMap.values()).sort((a, b) => a.createdAt - b.createdAt);
    all[currentPageKey] = sorted.slice(-MAX_HIGHLIGHTS_PER_PAGE);

    await storageSet({ [STORAGE_KEYS.HIGHLIGHTS]: all });
  }

  function scheduleHighlightReapply() {
    if (reapplyTimer) {
      clearTimeout(reapplyTimer);
    }

    reapplyTimer = setTimeout(() => {
      reapplyTimer = null;
      reapplyAllHighlights();
    }, 220);
  }

  function reapplyAllHighlights() {
    for (const record of highlightMap.values()) {
      const existing = document.querySelector(`[${HIGHLIGHT_ATTR}="${cssEscape(record.id)}"]`);
      if (existing) {
        continue;
      }

      const container = findBestContainerForRecord(record);
      if (!container) {
        continue;
      }

      applyHighlightRecord(record, container);
    }
  }

  function applyHighlightRecord(record, container) {
    if (!record || !container) {
      return null;
    }

    const alreadyPresent = container.querySelector(`[${HIGHLIGHT_ATTR}="${cssEscape(record.id)}"]`);
    if (alreadyPresent) {
      return alreadyPresent;
    }

    const rangeInfo = resolveRangeInContainer(container, record);
    if (!rangeInfo) {
      return null;
    }

    let createdHighlight = null;
    const marker = new Mark(container);
    marker.markRanges([
      {
        start: rangeInfo.start,
        length: rangeInfo.length
      }
    ], {
      element: "span",
      className: HIGHLIGHT_CLASS,
      each(node) {
        node.setAttribute(HIGHLIGHT_ATTR, record.id);
        node.setAttribute("tabindex", "0");
        node.setAttribute("role", "button");
        node.setAttribute("aria-label", `Show explanation for ${record.term}`);
        createdHighlight = node;
      }
    });

    return createdHighlight;
  }

  function resolveRangeInContainer(container, record) {
    const text = getContainerText(container);
    const term = record.term;
    if (!text || !term) {
      return null;
    }

    const lowerText = text.toLowerCase();
    const lowerTerm = term.toLowerCase();

    if (Number.isFinite(record.startOffset)) {
      const offset = Number(record.startOffset);
      const slice = lowerText.slice(offset, offset + term.length);
      if (slice === lowerTerm) {
        return { start: offset, length: term.length };
      }
    }

    const candidates = findAllIndices(lowerText, lowerTerm);
    if (!candidates.length) {
      return null;
    }

    let best = candidates[0];
    let bestScore = -Infinity;

    for (const idx of candidates) {
      const score = computeAnchorScore(text, idx, term.length, record.contextBefore, record.contextAfter);
      if (score > bestScore) {
        bestScore = score;
        best = idx;
      }
    }

    return { start: best, length: term.length };
  }

  function computeAnchorScore(text, termStart, termLength, before, after) {
    let score = 0;

    const localBefore = normalizeWhitespace(text.slice(Math.max(0, termStart - 48), termStart));
    const localAfter = normalizeWhitespace(text.slice(termStart + termLength, termStart + termLength + 48));

    if (before) {
      const normalizedBefore = normalizeWhitespace(before);
      if (localBefore.endsWith(normalizedBefore)) {
        score += 3;
      }
      if (localBefore.includes(normalizedBefore.slice(-12))) {
        score += 2;
      }
    }

    if (after) {
      const normalizedAfter = normalizeWhitespace(after);
      if (localAfter.startsWith(normalizedAfter)) {
        score += 3;
      }
      if (localAfter.includes(normalizedAfter.slice(0, 12))) {
        score += 2;
      }
    }

    return score;
  }

  function findBestContainerForRecord(record) {
    const containers = getResponseContainers();
    if (!containers.length) {
      return null;
    }

    let best = null;
    let bestScore = -Infinity;

    for (const container of containers) {
      const text = getContainerText(container);
      const normalizedText = normalizeWhitespace(text);
      if (!normalizedText || !normalizedText.toLowerCase().includes(record.term.toLowerCase())) {
        continue;
      }

      let score = 0;
      if (record.containerHint) {
        const normalizedHint = normalizeWhitespace(record.containerHint).toLowerCase();
        if (normalizedText.toLowerCase().includes(normalizedHint)) {
          score += 4;
        }
      }
      if (record.contextBefore && normalizedText.includes(normalizeWhitespace(record.contextBefore))) {
        score += 2;
      }
      if (record.contextAfter && normalizedText.includes(normalizeWhitespace(record.contextAfter))) {
        score += 2;
      }

      if (score > bestScore) {
        bestScore = score;
        best = container;
      }
    }

    return best || containers[0];
  }

  function buildContextInfo(container, sourceRange, term) {
    const text = getContainerText(container);
    const offsets = getRangeOffsetsInContainer(container, sourceRange);
    const safeStart = offsets && Number.isFinite(offsets.start) ? offsets.start : Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()));
    const safeEnd = Math.min(text.length, safeStart + term.length);

    const before = normalizeWhitespace(text.slice(Math.max(0, safeStart - 36), safeStart));
    const after = normalizeWhitespace(text.slice(safeEnd, Math.min(text.length, safeEnd + 36)));
    const snippetStart = Math.max(0, safeStart - 200);
    const snippetEnd = Math.min(text.length, safeEnd + 200);

    return {
      startOffset: safeStart,
      contextBefore: before,
      contextAfter: after,
      contextSnippet: normalizeWhitespace(text.slice(snippetStart, snippetEnd)),
      containerHint: normalizeWhitespace(text.slice(0, 120))
    };
  }

  function getRangeOffsetsInContainer(container, sourceRange) {
    const range = sourceRange.cloneRange();
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
      return null;
    }

    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
    let start = 0;
    let end = 0;
    let foundStart = false;
    let foundEnd = false;

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const len = node.nodeValue.length;

      if (!foundStart) {
        if (node === range.startContainer) {
          start += range.startOffset;
          foundStart = true;
        } else {
          start += len;
        }
      }

      if (!foundEnd) {
        if (node === range.endContainer) {
          end += range.endOffset;
          foundEnd = true;
        } else {
          end += len;
        }
      }

      if (foundStart && foundEnd) {
        break;
      }
    }

    if (!foundStart || !foundEnd || end <= start) {
      return null;
    }

    return {
      start,
      end,
      length: end - start
    };
  }

  function getContainerText(container) {
    return container && container.textContent ? container.textContent : "";
  }

  function normalizeWhitespace(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function findExistingHighlight(term, before, after) {
    const normalizedTerm = term.toLowerCase();
    const normalizedBefore = normalizeWhitespace(before);
    const normalizedAfter = normalizeWhitespace(after);

    for (const record of highlightMap.values()) {
      if (record.term.toLowerCase() !== normalizedTerm) {
        continue;
      }

      const storedBefore = normalizeWhitespace(record.contextBefore);
      const storedAfter = normalizeWhitespace(record.contextAfter);
      const beforeMatch = !normalizedBefore || !storedBefore || storedBefore.endsWith(normalizedBefore.slice(-12));
      const afterMatch = !normalizedAfter || !storedAfter || storedAfter.startsWith(normalizedAfter.slice(0, 12));

      if (beforeMatch && afterMatch) {
        return record;
      }
    }

    return null;
  }

  function openPopup({ term, explanation, meta, anchorElement, anchorRange, fallbackRect, isLoading, isError }) {
    if (!popupRefs) {
      return;
    }

    popupState = {
      isOpen: true,
      term,
      explanation,
      meta,
      anchorElement: anchorElement || null,
      anchorRange: anchorRange ? anchorRange.cloneRange() : null,
      fallbackRect: fallbackRect || null
    };

    popupRefs.title.textContent = `ContextLens: ${term}`;
    popupRefs.body.textContent = explanation;
    popupRefs.body.classList.toggle("error", Boolean(isError));
    popupRefs.meta.textContent = meta || (isLoading ? "" : "Cached locally");
    popupRefs.panel.style.display = "block";

    positionPopup();
  }

  function closePopup() {
    if (!popupRefs) {
      return;
    }

    popupState = null;
    popupRefs.panel.style.display = "none";
  }

  function positionPopup() {
    if (!popupRefs || !popupState || !popupState.isOpen) {
      return;
    }

    const rect = getPopupAnchorRect();
    if (!rect) {
      return;
    }

    const panel = popupRefs.panel;
    const viewport = window.visualViewport || {
      width: window.innerWidth,
      height: window.innerHeight,
      offsetLeft: 0,
      offsetTop: 0
    };

    const panelRect = panel.getBoundingClientRect();

    let x = rect.left + viewport.offsetLeft;
    let y = rect.bottom + viewport.offsetTop + POPUP_GAP;

    const rightLimit = viewport.offsetLeft + viewport.width - POPUP_VIEWPORT_PADDING;
    const bottomLimit = viewport.offsetTop + viewport.height - POPUP_VIEWPORT_PADDING;

    if (y + panelRect.height > bottomLimit) {
      y = rect.top + viewport.offsetTop - panelRect.height - POPUP_GAP;
    }

    if (x + panelRect.width > rightLimit) {
      x = rightLimit - panelRect.width;
    }

    const leftLimit = viewport.offsetLeft + POPUP_VIEWPORT_PADDING;
    if (x < leftLimit) {
      x = leftLimit;
    }

    const topLimit = viewport.offsetTop + POPUP_VIEWPORT_PADDING;
    if (y < topLimit) {
      y = topLimit;
    }

    panel.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function getPopupAnchorRect() {
    if (!popupState) {
      return null;
    }

    if (popupState.anchorElement && popupState.anchorElement.isConnected) {
      const elementRect = popupState.anchorElement.getBoundingClientRect();
      if (elementRect.width || elementRect.height) {
        return elementRect;
      }
    }

    if (popupState.anchorRange) {
      const rect = getSelectionRect(popupState.anchorRange);
      if (rect) {
        return rect;
      }
    }

    if (popupState.fallbackRect) {
      return popupState.fallbackRect;
    }

    return null;
  }

  function getSelectionRect(range) {
    if (!range) {
      return null;
    }

    const rects = range.getClientRects();
    if (rects && rects.length > 0) {
      for (const rect of rects) {
        if (rect.width > 0 || rect.height > 0) {
          return rect;
        }
      }
    }

    const rect = range.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) {
      return null;
    }

    return rect;
  }

  function isInsidePopup(target) {
    if (!target || !(target instanceof Node) || !popupRefs) {
      return false;
    }

    const root = target.getRootNode && target.getRootNode();
    return root === popupRefs.host.shadowRoot;
  }

  function normalizeSelectedTerm(value) {
    const cleaned = (value || "")
      .trim()
      .replace(/^[^\p{L}\p{N}_-]+|[^\p{L}\p{N}_-]+$/gu, "");

    if (!cleaned || cleaned.length > 64 || /\s/.test(cleaned)) {
      return "";
    }

    return cleaned;
  }

  function findClosestResponseContainer(node) {
    if (!(node instanceof Node)) {
      return null;
    }

    const asElement = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!asElement) {
      return null;
    }

    const selectors = getSiteSelectors();
    for (const selector of selectors) {
      const hit = asElement.closest(selector);
      if (hit && hit.textContent && hit.textContent.trim().length > 15) {
        return hit;
      }
    }

    const fallback = asElement.closest("main");
    return fallback || null;
  }

  function getResponseContainers() {
    const selectors = getSiteSelectors();
    const unique = new Set();
    const containers = [];

    for (const selector of selectors) {
      const matches = document.querySelectorAll(selector);
      for (const node of matches) {
        if (!(node instanceof Element)) {
          continue;
        }
        if (!node.textContent || node.textContent.trim().length < 15) {
          continue;
        }
        if (unique.has(node)) {
          continue;
        }
        unique.add(node);
        containers.push(node);
      }
    }

    if (!containers.length) {
      const fallback = document.querySelector("main");
      if (fallback) {
        containers.push(fallback);
      }
    }

    return containers;
  }

  function getSiteSelectors() {
    const host = location.hostname;
    const config = SITE_CONFIGS[host];
    if (!config) {
      return ["main article", "main"];
    }
    return config.selectors;
  }

  function startMutationObserver() {
    if (mutationObserver || !document.body) {
      return;
    }

    mutationObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.type === "childList" && (mutation.addedNodes.length || mutation.removedNodes.length)) {
          scheduleHighlightReapply();
          return;
        }
      }
    });

    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  function installHistoryHooks() {
    if (window.__contextlensHistoryPatched) {
      return;
    }

    window.__contextlensHistoryPatched = true;

    const pushState = history.pushState;
    const replaceState = history.replaceState;

    history.pushState = function patchedPushState(...args) {
      const result = pushState.apply(this, args);
      window.dispatchEvent(new Event("contextlens:urlchange"));
      return result;
    };

    history.replaceState = function patchedReplaceState(...args) {
      const result = replaceState.apply(this, args);
      window.dispatchEvent(new Event("contextlens:urlchange"));
      return result;
    };
  }

  function formatMeta(meta) {
    if (!meta || typeof meta !== "object") {
      return "";
    }

    const parts = [];
    if (meta.provider) {
      parts.push(meta.provider);
    }
    if (meta.model) {
      parts.push(meta.model);
    }
    if (meta.cached) {
      parts.push("cache hit");
    }

    return parts.join(" • ");
  }

  function generateId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    return `ctx-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  }

  function buildPageKey() {
    const parsed = new URL(location.href);
    return `${parsed.hostname}${parsed.pathname}`;
  }

  function mergeSettings(candidate) {
    if (!candidate || typeof candidate !== "object") {
      return structuredClone(DEFAULT_SETTINGS);
    }

    const merged = structuredClone(DEFAULT_SETTINGS);

    if (candidate.provider && typeof candidate.provider === "string" && SUPPORTED_PROVIDERS.includes(candidate.provider)) {
      merged.provider = candidate.provider;
    }

    if (candidate.models && typeof candidate.models === "object") {
      for (const key of Object.keys(merged.models)) {
        if (candidate.models[key] && typeof candidate.models[key] === "string") {
          merged.models[key] = candidate.models[key];
        }
      }
    }

    if (candidate.apiKeys && typeof candidate.apiKeys === "object") {
      for (const key of Object.keys(merged.apiKeys)) {
        if (typeof candidate.apiKeys[key] === "string") {
          merged.apiKeys[key] = candidate.apiKeys[key];
        }
      }
    }

    return merged;
  }

  function findAllIndices(haystack, needle) {
    const indices = [];
    if (!needle || !haystack) {
      return indices;
    }

    let from = 0;
    while (from < haystack.length) {
      const idx = haystack.indexOf(needle, from);
      if (idx === -1) {
        break;
      }
      indices.push(idx);
      from = idx + Math.max(1, needle.length);
    }

    return indices;
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(payload, (response) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(normalizeRuntimeErrorMessage(runtimeError.message)));
          return;
        }
        resolve(response);
      });
    });
  }

  function normalizeUserFacingError(error) {
    if (!error) {
      return "Unknown error";
    }

    if (error instanceof Error && typeof error.message === "string" && error.message.trim()) {
      return error.message.trim();
    }

    if (typeof error === "string" && error.trim()) {
      return error.trim();
    }

    return "Unknown error";
  }

  function normalizeRuntimeErrorMessage(message) {
    const text = String(message || "").trim();
    const lower = text.toLowerCase();

    if (
      lower.includes("extension context invalidated") ||
      lower.includes("receiving end does not exist") ||
      lower.includes("message port closed before a response was received")
    ) {
      return EXTENSION_RELOAD_ERROR;
    }

    return text || "Unexpected runtime error";
  }

  function storageGet(key) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.get([key], (result) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        resolve(result || {});
      });
    });
  }

  function storageSet(value) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set(value, () => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        resolve();
      });
    });
  }

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === "function") {
      return window.CSS.escape(value);
    }
    return String(value).replace(/"/g, '\\"');
  }
})();
