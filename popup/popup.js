"use strict";

const STORAGE_KEYS = {
  SETTINGS: "contextLensSettings"
};

const MESSAGE_TYPES = {
  CLEAR_CACHE: "CONTEXTLENS_CLEAR_CACHE",
  GET_CACHE_STATS: "CONTEXTLENS_GET_CACHE_STATS"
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

const refs = {
  provider: document.getElementById("provider"),
  openaiKey: document.getElementById("openaiKey"),
  anthropicKey: document.getElementById("anthropicKey"),
  groqKey: document.getElementById("groqKey"),
  geminiKey: document.getElementById("geminiKey"),
  openaiModel: document.getElementById("openaiModel"),
  anthropicModel: document.getElementById("anthropicModel"),
  groqModel: document.getElementById("groqModel"),
  geminiModel: document.getElementById("geminiModel"),
  saveBtn: document.getElementById("saveBtn"),
  clearCacheBtn: document.getElementById("clearCacheBtn"),
  cacheStats: document.getElementById("cacheStats"),
  status: document.getElementById("status")
};

init().catch((error) => {
  setStatus(error.message || "Failed to initialize popup", true);
});

async function init() {
  const stored = await storageGet(STORAGE_KEYS.SETTINGS);
  const settings = mergeSettings(stored[STORAGE_KEYS.SETTINGS]);
  populateForm(settings);

  refs.saveBtn.addEventListener("click", onSave);
  refs.clearCacheBtn.addEventListener("click", onClearCache);

  await refreshCacheStats();
}

function populateForm(settings) {
  refs.provider.value = settings.provider;
  refs.openaiKey.value = settings.apiKeys.openai || "";
  refs.anthropicKey.value = settings.apiKeys.anthropic || "";
  refs.groqKey.value = settings.apiKeys.groq || "";
  refs.geminiKey.value = settings.apiKeys.gemini || "";
