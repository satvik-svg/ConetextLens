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

  if (message.type === MESSAGE_TYPES.GET_CACHE_STATS) {
    getCacheStats()
      .then((stats) => sendResponse({ ok: true, stats }))
      .catch((error) => sendResponse({ ok: false, error: normalizeError(error) }));
    return true;
  }

  return false;
});

async function handleExplainTerm(payload) {
  const term = normalizeTerm(payload.term);
  if (!term) {
    throw new Error("No valid term selected.");
  }

  const context = normalizeContext(payload.context);
  const language = (payload.language || "en-US").slice(0, 16);

  const settings = await getMergedSettings();
  const provider = settings.provider;
  const model = settings.models[provider];
  const apiKey = settings.apiKeys[provider];

  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    throw new Error("Unsupported provider configured.");
  }

  if (!provider || !model) {
    throw new Error("Provider or model is not configured.");
  }

  if (!apiKey) {
    throw new Error(`Missing API key for ${provider}. Configure it in the extension popup.`);
  }

  const cacheKey = buildCacheKey(provider, model, term, context, language);
  const cached = await getCachedExplanation(cacheKey);
  if (cached) {
    return {
      explanation: cached.explanation,
      meta: {
        provider,
        model,
        cached: true
      }
    };
  }

  if (inFlightRequests.has(cacheKey)) {
    return inFlightRequests.get(cacheKey);
  }

  const requestPromise = (async () => {
    consumeRateLimitToken(provider);

    const explanation = await requestWithRetry(
      () =>
        requestExplanationFromProvider({
          provider,
          model,
          apiKey,
          term,
          context,
          language
        }),
      2
    );

    const cleanExplanation = sanitizeExplanation(explanation);

    await setCachedExplanation(cacheKey, {
      explanation: cleanExplanation,
      provider,
      model,
      createdAt: Date.now(),
      lastAccess: Date.now()
    });

    return {
      explanation: cleanExplanation,
      meta: {
        provider,
        model,
        cached: false
      }
    };
  })().finally(() => {
    inFlightRequests.delete(cacheKey);
  });

  inFlightRequests.set(cacheKey, requestPromise);
  return requestPromise;
}

async function requestExplanationFromProvider({ provider, model, apiKey, term, context, language }) {
  const systemPrompt = [
    "You explain unfamiliar technical or domain terms for users reading AI chatbot responses.",
    "Reply in plain text only (no Markdown headings, no code blocks).",
    "Keep it concise: 2-4 sentences plus one short real-world example when useful.",
    `Prefer the user's language when possible (${language}).`
  ].join(" ");

  const userPrompt = [
    `Term: ${term}`,
    context ? `Nearby context: ${context}` : "Nearby context: (none)",
    "Explain the term in this context."
  ].join("\n");

  if (provider === "openai") {
    return requestOpenAI({ model, apiKey, systemPrompt, userPrompt });
  }

  if (provider === "anthropic") {
    return requestAnthropic({ model, apiKey, systemPrompt, userPrompt });
  }

  if (provider === "groq") {
    return requestGroq({ model, apiKey, systemPrompt, userPrompt });
  }

  if (provider === "gemini") {
    return requestGemini({ model, apiKey, systemPrompt, userPrompt });
  }

  throw new Error(`Unsupported provider: ${provider}`);
}

async function requestOpenAI({ model, apiKey, systemPrompt, userPrompt }) {
  const response = await fetchWithTimeout("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 220,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    })
  });

  const data = await parseJsonResponse(response, "OpenAI");
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) {
    throw new Error("OpenAI returned an empty response.");
  }

  return text;
}

async function requestAnthropic({ model, apiKey, systemPrompt, userPrompt }) {
  const response = await fetchWithTimeout("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model,
      max_tokens: 220,
      temperature: 0.2,
      system: systemPrompt,
      messages: [
        {
          role: "user",
          content: userPrompt
        }
      ]
    })
  });

  const data = await parseJsonResponse(response, "Anthropic");
  const blocks = data && data.content;
  if (!Array.isArray(blocks) || !blocks.length || !blocks[0].text) {
    throw new Error("Anthropic returned an empty response.");
  }

  return blocks.map((entry) => entry.text || "").join("\n");
}

async function requestGroq({ model, apiKey, systemPrompt, userPrompt }) {
  const response = await fetchWithTimeout("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 220,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    })
  });

  const data = await parseJsonResponse(response, "Groq");
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!text) {
    throw new Error("Groq returned an empty response.");
  }

  return text;
}

async function requestGemini({ model, apiKey, systemPrompt, userPrompt }) {
  const modelCandidates = buildGeminiModelCandidates(model);
  const encodedApiKey = encodeURIComponent(apiKey);
  const requestPayloads = buildGeminiRequestPayloads(systemPrompt, userPrompt);
  const attempted = [];
  let lastModelLookupError = "";
  let lastRateLimitError = "";

  for (const version of ["v1", "v1beta"]) {
    for (const candidateModel of modelCandidates) {
      const encodedModel = encodeURIComponent(candidateModel);
      const endpoint = `https://generativelanguage.googleapis.com/${version}/models/${encodedModel}:generateContent?key=${encodedApiKey}`;
      for (const payload of requestPayloads) {
        attempted.push(`${version}:${candidateModel}:${payload.label}`);
        try {
          const response = await fetchWithTimeout(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json"
            },
            body: payload.body
          });

          const data = await parseJsonResponse(response, `Gemini ${version}/${candidateModel}`);
          const text = extractGeminiText(data);
          if (!text) {
            throw new Error("Gemini returned an empty response.");
          }
          return text;
        } catch (error) {
          const message = normalizeError(error);
          if (isGeminiRateLimitError(message)) {
            lastRateLimitError = message;
            break;
          }
          if (isGeminiModelLookupError(message)) {
            lastModelLookupError = message;
            break;
          }
          if (isGeminiPayloadCompatibilityError(message) && payload.allowFallback) {
            continue;
          }
          throw error;
        }
      }
    }
  }

  if (lastRateLimitError) {
    throw new Error(`${lastRateLimitError} Try again later, or switch provider in ContextLens settings.`);
  }

  const tried = attempted.join(", ");
  const details = lastModelLookupError ? ` Last error: ${lastModelLookupError}` : "";
  throw new Error(`Gemini model not available for generateContent. Tried ${tried}.${details}`);
}

function buildGeminiModelCandidates(configuredModel) {
  const configured = normalizeGeminiModelName(configuredModel);
  const fallbacks = ["gemini-2.0-flash", "gemini-1.5-flash", "gemini-1.5-flash-latest"];
  const unique = [];

  for (const candidate of [configured, ...fallbacks]) {
    const normalized = normalizeGeminiModelName(candidate);
    if (!normalized || unique.includes(normalized)) {
      continue;
    }
    unique.push(normalized);
  }

  return unique;
}

function normalizeGeminiModelName(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }
  return raw.replace(/^models\//i, "");
}

function buildGeminiRequestPayloads(systemPrompt, userPrompt) {
  const sharedConfig = {
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 220
    }
  };

  return [
    {
      label: "with-systemInstruction",
      allowFallback: true,
      body: JSON.stringify({
        ...sharedConfig,
        systemInstruction: {
          parts: [{ text: systemPrompt }]
        },
        contents: [
          {
            role: "user",
            parts: [{ text: userPrompt }]
          }
        ]
      })
    },
    {
      label: "inline-system",
      allowFallback: false,
      body: JSON.stringify({
        ...sharedConfig,
        contents: [
          {
            role: "user",
            parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }]
          }
        ]
      })
    }
  ];
}

function extractGeminiText(data) {
  const parts =
    data &&
    data.candidates &&
    data.candidates[0] &&
    data.candidates[0].content &&
    data.candidates[0].content.parts;

  if (!Array.isArray(parts) || !parts.length) {
    return "";
  }

  return parts
    .map((part) => (part && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function isGeminiPayloadCompatibilityError(message) {
  const lower = String(message || "").toLowerCase();
  return (
    lower.includes("invalid json payload") ||
    lower.includes("unknown name \"systeminstruction\"") ||
    lower.includes("cannot find field")
  );
}

function isGeminiModelLookupError(message) {
  const lower = String(message || "").toLowerCase();
  return (
    lower.includes("not found") ||
    lower.includes("not supported for generatecontent") ||
    lower.includes("does not have a supported method") ||
    lower.includes("unknown model")
  );
}

function isGeminiRateLimitError(message) {
  const lower = String(message || "").toLowerCase();
  return lower.includes("rate limit reached");
}

async function parseJsonResponse(response, providerName) {
  const textBody = await response.text();
  let data = null;

  try {
    data = textBody ? JSON.parse(textBody) : null;
  } catch (_error) {
    if (!response.ok) {
      throw new Error(`${providerName} request failed (${response.status}).`);
    }
    throw new Error(`${providerName} returned invalid JSON.`);
  }

  if (!response.ok) {
    const rawProviderMessage =
      (data && data.error && (data.error.message || data.error.type)) ||
      (data && data.message) ||
      `${providerName} request failed`;
    const providerMessage = stringifyErrorDetail(rawProviderMessage);
    const requestId = response.headers.get("x-request-id") || response.headers.get("request-id") || "";
    const requestIdHint = requestId ? ` Request ID: ${requestId}.` : "";
    const baseContext = `${providerName} ${response.status}: ${providerMessage}`;

    if (response.status === 401) {
      throw new Error(`${providerName} authentication failed (401). ${providerMessage}.${requestIdHint}`);
    }

    if (response.status === 403) {
      throw new Error(`${providerName} request forbidden (403). ${providerMessage}.${requestIdHint}`);
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after");
      const retryHint = retryAfter ? ` Retry after about ${retryAfter} seconds.` : "";
      throw new Error(`${providerName} rate limit reached. Please wait and try again.${retryHint}`);
    }

    if (response.status >= 500) {
      throw new Error(`${providerName} is temporarily unavailable (${response.status}).`);
    }

    throw new Error(`${baseContext}.${requestIdHint}`);
  }

  return data;
}

async function fetchWithTimeout(url, options, timeoutMs = 25000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("Request timed out.");
    }
    throw new Error("Network request failed.");
  } finally {
    clearTimeout(timer);
  }
}

function consumeRateLimitToken(provider) {
  const config = RATE_LIMITS[provider] || RATE_LIMITS.openai;
  const now = Date.now();

  const state = limiterState.get(provider) || {
    tokens: config.capacity,
    lastRefill: now
  };

  const elapsed = now - state.lastRefill;
  state.tokens = Math.min(config.capacity, state.tokens + elapsed * config.refillPerMs);
  state.lastRefill = now;

  if (state.tokens < 1) {
    limiterState.set(provider, state);
    throw new Error("Too many requests. Slow down and try again in a few seconds.");
  }

  state.tokens -= 1;
  limiterState.set(provider, state);
}

async function getCachedExplanation(cacheKey) {
  const cache = await loadPrunedCache();
  const entry = cache[cacheKey];
  if (!entry) {
    return null;
  }

  entry.lastAccess = Date.now();
  await storageSet({ [STORAGE_KEYS.CACHE]: cache });
  return entry;
}

async function setCachedExplanation(cacheKey, value) {
  const cache = await loadPrunedCache();
  cache[cacheKey] = value;

  const pruned = pruneCache(cache);
  await storageSet({ [STORAGE_KEYS.CACHE]: pruned });
}

async function clearCache() {
  await storageSet({ [STORAGE_KEYS.CACHE]: {} });
}

async function getCacheStats() {
  const raw = await storageGet(STORAGE_KEYS.CACHE);
  const cache = raw[STORAGE_KEYS.CACHE] || {};
  const pruned = pruneCache(cache);
  const entries = Object.keys(pruned).length;

  if (entries !== Object.keys(cache).length) {
    await storageSet({ [STORAGE_KEYS.CACHE]: pruned });
  }

  return {
    entries,
    ttlDays: Math.round(CACHE_TTL_MS / (24 * 60 * 60 * 1000)),
    maxEntries: CACHE_MAX_ENTRIES
  };
}

async function loadPrunedCache() {
  const raw = await storageGet(STORAGE_KEYS.CACHE);
  const cache = raw[STORAGE_KEYS.CACHE] || {};
  const pruned = pruneCache(cache);

  if (Object.keys(pruned).length !== Object.keys(cache).length) {
    await storageSet({ [STORAGE_KEYS.CACHE]: pruned });
  }

  return pruned;
}

function pruneCache(cacheObject) {
  const now = Date.now();
  const entries = Object.entries(cacheObject || {}).filter(([, value]) => {
    if (!value || typeof value !== "object") {
      return false;
    }
    return now - (value.createdAt || 0) <= CACHE_TTL_MS;
  });

  entries.sort((a, b) => (b[1].lastAccess || 0) - (a[1].lastAccess || 0));
  const kept = entries.slice(0, CACHE_MAX_ENTRIES);

  const result = {};
  for (const [key, value] of kept) {
    result[key] = value;
  }

  return result;
}

function buildCacheKey(provider, model, term, context, language) {
  const contextHash = hashString(context || "");
  const termHash = normalizeTerm(term);
  const lang = (language || "en-US").toLowerCase();
  return `${provider}|${model}|${termHash}|${contextHash}|${lang}`;
}

function hashString(value) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash +=
      (hash << 1) +
      (hash << 4) +
      (hash << 7) +
      (hash << 8) +
      (hash << 24);
  }
  return (hash >>> 0).toString(16);
}

function sanitizeExplanation(value) {
  return String(value || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeTerm(value) {
  return String(value || "")
    .trim()
    .replace(/^[^\p{L}\p{N}_-]+|[^\p{L}\p{N}_-]+$/gu, "")
    .slice(0, 64)
    .toLowerCase();
}

function normalizeContext(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1200);
}

function normalizeError(error) {
  if (!error) {
    return "Unexpected error";
  }

  if (typeof error === "string") {
    return error;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return "Unexpected error";
}

async function requestWithRetry(task, retries) {
  let attempt = 0;
  let delayMs = 500;

  while (attempt <= retries) {
    try {
      return await task();
    } catch (error) {
      const message = normalizeError(error).toLowerCase();
      const retryable =
        message.includes("timed out") ||
        message.includes("temporarily unavailable") ||
        message.includes("network request failed");

      if (!retryable || attempt === retries) {
        throw error;
      }

      await sleep(delayMs);
      delayMs *= 2;
      attempt += 1;
    }
  }

  throw new Error("Request failed.");
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function getMergedSettings() {
  const raw = await storageGet(STORAGE_KEYS.SETTINGS);
  const merged = structuredClone(DEFAULT_SETTINGS);
  const candidate = raw[STORAGE_KEYS.SETTINGS] || {};

  const normalizedProvider = normalizeProvider(candidate.provider);
  if (normalizedProvider) {
    merged.provider = normalizedProvider;
  }

  for (const key of Object.keys(merged.models)) {
    const model = readModel(candidate, key);
    if (model) {
      merged.models[key] = model;
    }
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

  const legacyField = readString(candidate[`${provider}Model`]);
  if (legacyField) {
    return legacyField;
  }

  return "";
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

function stringifyErrorDetail(value) {
  if (typeof value === "string") {
    return value;
  }

  if (value == null) {
    return "";
  }

  try {
    const text = JSON.stringify(value);
    if (text && text !== "{}") {
      return text;
    }
  } catch (_error) {}

  return String(value);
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
