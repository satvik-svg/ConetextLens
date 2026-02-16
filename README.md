# ContextLens Chrome Extension

ContextLens removes context-switching in AI chats. Double-click a word in ChatGPT or Claude responses to get a floating explanation popup inline, without adding chat messages.

## Features

- Double-click term lookup on `chatgpt.com`, `chat.openai.com`, and `claude.ai`
- Floating Shadow DOM popup with viewport-safe positioning
- Local caching in `chrome.storage.local` (TTL + LRU)
- Persistent underlined highlights that reopen cached explanations on click
- Background service worker for provider API calls (OpenAI, Anthropic, Groq, Gemini)
- Rate limiting, retry with backoff, and provider-specific error handling
- SPA navigation support using History API hooks + `MutationObserver`
- Settings popup for API keys, provider selection, model selection, and cache management

## Load the extension

1. Open Chrome and go to `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this folder: `/Users/satviiikkk/ContextLens`.

## Configure

1. Click the ContextLens extension icon.
2. Choose an active provider.
3. Add the API key for at least one provider.
4. Optionally set custom model names.
5. Save settings.

## File structure

- `/Users/satviiikkk/ContextLens/manifest.json`
- `/Users/satviiikkk/ContextLens/background/service-worker.js`
- `/Users/satviiikkk/ContextLens/content/content-script.js`
- `/Users/satviiikkk/ContextLens/popup/popup.html`
- `/Users/satviiikkk/ContextLens/popup/popup.css`
- `/Users/satviiikkk/ContextLens/popup/popup.js`
- `/Users/satviiikkk/ContextLens/vendor/mark.js`

## Notes

- API keys are stored in `chrome.storage.local` in the current browser profile.
- Highlights and explanation cache are page-scoped by host + pathname.
- The bundled `vendor/mark.js` is a lightweight subset used by ContextLens for range-based highlighting.
