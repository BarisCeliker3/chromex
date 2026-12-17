# PromptMap

PromptMap is a free Chrome extension that adds a navigable outline to long AI chats. It can search prompts and answers, pin important prompts, jump to a conversation turn, and export a chat as Markdown.

## Supported sites

- ChatGPT
- Claude
- Gemini
- DeepSeek
- Perplexity

AI websites can change their page structure at any time. If a conversation is not detected, reload the page; a site update may require an adapter adjustment.

After reloading or updating PromptMap from `chrome://extensions`, refresh any already-open AI chat tabs so their content scripts reconnect.

## Install for development

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this project folder.
4. Open or reload a conversation on a supported site.

No build step, account, API key, or external service is required.

## Privacy

PromptMap does not send chat content or browsing data to a server. It reads visible conversation content on the supported sites to build the outline, search results, and Markdown export. Pins and appearance preferences are stored locally using Chrome storage. A chat is exported only when the user chooses **Copy MD** or **Export .md**.

The extension does not use analytics, advertising, remote code, or third-party APIs.

The public privacy policy is published at [PromptMap Privacy Policy](https://barisceliker3.github.io/PromptMap/privacy.html) after the GitHub Pages deployment completes.

## Permissions

- `storage`: save local appearance preferences and pinned prompts.
- Supported-site access: read the visible AI conversation and display the navigator on the listed chat sites.

## Chrome Web Store listing draft

Suggested SEO title, short description, keywords, and full listing copy are in [`STORE_LISTING.md`](STORE_LISTING.md). The name and listing text are recommendations, not a guarantee of search ranking or user growth.

## Project files

- `manifest.json`: Manifest V3 configuration.
- `src/adapters.js`: per-site conversation selectors.
- `src/content.js`: navigator UI and functionality.
- `src/popup.html` / `src/popup.js`: extension popup and settings.
- `icons/`: toolbar and store icons.
