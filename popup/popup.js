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

  refs.openaiModel.value = settings.models.openai || "";
  refs.anthropicModel.value = settings.models.anthropic || "";
  refs.groqModel.value = settings.models.groq || "";
  refs.geminiModel.value = settings.models.gemini || "";
}

async function onSave() {
  const payload = {
    provider: refs.provider.value,
    apiKeys: {
      openai: readSecret(refs.openaiKey.value),
      anthropic: readSecret(refs.anthropicKey.value),
      groq: readSecret(refs.groqKey.value),
      gemini: readSecret(refs.geminiKey.value)
    },
    models: {
      openai: refs.openaiModel.value.trim() || DEFAULT_SETTINGS.models.openai,
      anthropic: refs.anthropicModel.value.trim() || DEFAULT_SETTINGS.models.anthropic,
      groq: refs.groqModel.value.trim() || DEFAULT_SETTINGS.models.groq,
      gemini: refs.geminiModel.value.trim() || DEFAULT_SETTINGS.models.gemini
    }
  };

  if (!SUPPORTED_PROVIDERS.includes(payload.provider)) {
    setStatus("Invalid provider selected", true);
    return;
  }

  try {
    await storageSet({ [STORAGE_KEYS.SETTINGS]: payload });
    setStatus("Settings saved");
  } catch (error) {
    setStatus(error.message || "Failed to save settings", true);
  }
}

async function onClearCache() {
  try {
    const response = await sendMessage({ type: MESSAGE_TYPES.CLEAR_CACHE });
    if (!response || !response.ok) {
      throw new Error(response && response.error ? response.error : "Failed to clear cache");
    }
    await refreshCacheStats();
    setStatus("Cache cleared");
  } catch (error) {
    setStatus(error.message || "Failed to clear cache", true);
  }
}

async function refreshCacheStats() {
  try {
    const response = await sendMessage({ type: MESSAGE_TYPES.GET_CACHE_STATS });
    if (!response || !response.ok) {
      throw new Error(response && response.error ? response.error : "Could not load cache stats");
    }

    const stats = response.stats;
    refs.cacheStats.textContent = `${stats.entries} entries cached · ${stats.ttlDays}-day TTL · max ${stats.maxEntries}`;
  } catch (error) {
    refs.cacheStats.textContent = "Cache stats unavailable";
    setStatus(error.message || "Failed to fetch cache stats", true);
  }
}

function setStatus(message, isError = false) {
  refs.status.textContent = message;
  refs.status.classList.toggle("error", Boolean(isError));
}

function mergeSettings(candidate) {
  const merged = structuredClone(DEFAULT_SETTINGS);
  if (!candidate || typeof candidate !== "object") {
    return merged;
  }

  const normalizedProvider = normalizeProvider(candidate.provider);
  if (normalizedProvider) {
    merged.provider = normalizedProvider;
  }

  for (const key of Object.keys(merged.apiKeys)) {
    const apiKey = readApiKey(candidate, key);
    if (apiKey) {
      merged.apiKeys[key] = apiKey;
    } else if (candidate.apiKeys && typeof candidate.apiKeys === "object" && hasOwnKey(candidate.apiKeys, key)) {
      const value = candidate.apiKeys[key];
      if (typeof value === "string") {
        merged.apiKeys[key] = readSecret(value);
      }
    }
  }

  for (const key of Object.keys(merged.models)) {
    const model = readModel(candidate, key);
    if (model) {
      merged.models[key] = model;
    }
  }

  return merged;
}

function normalizeProvider(value) {
  if (typeof value !== "string") {
    return "";
  }
  const normalized = value.trim().toLowerCase();
  return SUPPORTED_PROVIDERS.includes(normalized) ? normalized : "";
}

function readModel(candidate, provider) {
  const byProviderMap = readStringFromMap(candidate.models, provider);
  if (byProviderMap) {
    return byProviderMap;
  }

  return readString(candidate[`${provider}Model`]);
}

function readApiKey(candidate, provider) {
  const byProviderMap = readSecretFromMap(candidate.apiKeys, provider);
  if (byProviderMap) {
    return byProviderMap;
  }

  const legacyCandidates = [
    `${provider}ApiKey`,
    `${provider}_api_key`,
    `${provider}Key`,
    `${provider}_key`
  ];

  if (provider === "openai") {
    legacyCandidates.push("apiKey");
    legacyCandidates.push("openAIKey");
    legacyCandidates.push("openAiKey");
    legacyCandidates.push("openAIApiKey");
    legacyCandidates.push("openAiApiKey");
  }

  for (const fieldName of legacyCandidates) {
    const value = readSecret(candidate[fieldName]);
    if (value) {
      return value;
    }
  }

  return "";
}

function readStringFromMap(mapValue, provider) {
  if (!mapValue || typeof mapValue !== "object") {
    return "";
  }

  for (const [key, value] of Object.entries(mapValue)) {
    if (String(key).trim().toLowerCase() !== provider) {
      continue;
    }
    const normalized = readString(value);
    if (normalized) {
      return normalized;
    }
  }

  return "";
}

function readSecretFromMap(mapValue, provider) {
  if (!mapValue || typeof mapValue !== "object") {
    return "";
  }

  for (const [key, value] of Object.entries(mapValue)) {
    if (String(key).trim().toLowerCase() !== provider) {
      continue;
    }
    const normalized = readSecret(value);
    if (normalized) {
      return normalized;
    }
  }

  return "";
}

function readString(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim();
}

function readSecret(value) {
  let normalized = readString(value);
  if (!normalized) {
    return "";
  }

  normalized = stripWrappingQuotes(normalized);
  const assignmentMatch = normalized.match(/^(?:[A-Z0-9_]*API[_-]?KEY|[A-Z0-9_]*KEY)\s*=\s*(.+)$/i);
  if (assignmentMatch && assignmentMatch[1]) {
    normalized = assignmentMatch[1].trim();
    normalized = stripWrappingQuotes(normalized);
  }

  normalized = normalized.replace(/^Bearer\s+/i, "").trim();
  return normalized;
}

function stripWrappingQuotes(value) {
  if (!value || value.length < 2) {
    return value || "";
  }

  const first = value[0];
  const last = value[value.length - 1];
  if ((first === '"' || first === "'") && first === last) {
    return value.slice(1, -1).trim();
  }

  return value;
}

function hasOwnKey(target, key) {
  return Boolean(target && Object.prototype.hasOwnProperty.call(target, key));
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

function sendMessage(payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(payload, (response) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        reject(new Error(runtimeError.message));
        return;
      }
      resolve(response);
    });
  });
}
