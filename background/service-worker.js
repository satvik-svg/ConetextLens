"use strict";

const MESSAGE_TYPES = {
  EXPLAIN_TERM: "CONTEXTLENS_EXPLAIN_TERM",
  CLEAR_CACHE: "CONTEXTLENS_CLEAR_CACHE",
  GET_CACHE_STATS: "CONTEXTLENS_GET_CACHE_STATS"
};

const STORAGE_KEYS = {
  SETTINGS: "contextLensSettings",
  CACHE: "contextLensCacheV1"
};

const SUPPORTED_PROVIDERS = ["openai", "anthropic", "groq", "gemini"];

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

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2000;

const RATE_LIMITS = {
  openai: { capacity: 30, refillPerMs: 30 / 60000 },
  anthropic: { capacity: 20, refillPerMs: 20 / 60000 },
  groq: { capacity: 40, refillPerMs: 40 / 60000 },
  gemini: { capacity: 30, refillPerMs: 30 / 60000 }
};

const inFlightRequests = new Map();
const limiterState = new Map();

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await storageGet(STORAGE_KEYS.SETTINGS);
  if (!stored[STORAGE_KEYS.SETTINGS]) {
    await storageSet({ [STORAGE_KEYS.SETTINGS]: structuredClone(DEFAULT_SETTINGS) });
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return false;
  }

  if (message.type === MESSAGE_TYPES.EXPLAIN_TERM) {
    handleExplainTerm(message)
      .then((data) => sendResponse({ ok: true, ...data }))
      .catch((error) => sendResponse({ ok: false, error: normalizeError(error) }));
    return true;
  }

  if (message.type === MESSAGE_TYPES.CLEAR_CACHE) {
    clearCache()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: normalizeError(error) }));
    return true;
  }
