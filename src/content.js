(() => {
  "use strict";

  if (window.__PROMPTMAP_LOADED__) return;
  window.__PROMPTMAP_LOADED__ = true;

  const adapterApi = window.__PROMPTMAP_ADAPTERS__;
  const adapter = adapterApi && adapterApi.detectAdapter();
  if (!adapter) return;

  const HOST_ID = "promptmap-root-host";
  const STORAGE_KEYS = {
    SETTINGS: "promptmap_settings",
    PINS: "promptmap_pins"
  };

  const state = {
    isOpen: true,
    theme: "auto", // auto | dark | light
    searchQuery: "",
    onlyPinned: false,
    turns: [],
    activeIndex: -1,
    pinsByChat: {},
    currentUrlKey: getChatKey(),
    nextTurnId: 0,
    observer: null,
    refreshTimer: null,
    urlCheckTimer: null,
    booting: true,
    renderedIds: new Set(),
    lastRenderSignature: "",
    lastCount: 0,
    poppedPin: null,
    extensionContextInvalidated: false
  };

  function getChatKey() {
    return `${window.location.origin}${window.location.pathname}`;
  }

  function getChatScrollContainer() {
    const thread = document.querySelector('[class*="thread-scroll-container"]');
    if (thread && thread.scrollHeight > thread.clientHeight) return thread;
    return document.scrollingElement || document.documentElement;
  }

  function getScrollOffset(element) {
    if (!element || !element.isConnected) return undefined;
    const scroller = getChatScrollContainer();
    const elementTop = element.getBoundingClientRect().top;
    const scrollerTop =
      scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
    const scrollTop =
      scroller === document.scrollingElement ? window.scrollY : scroller.scrollTop;
    return Math.max(0, scrollTop + elementTop - scrollerTop);
  }

  function normalizeText(text) {
    return (text || "").replace(/\s+/g, " ").trim().toLowerCase();
  }

  function hashPrompt(text) {
    const sample = normalizeText(text).slice(0, 120);
    let h = 5381;
    for (let i = 0; i < sample.length; i++) {
      h = ((h << 5) + h) ^ sample.charCodeAt(i);
    }
    return `p_${(h >>> 0).toString(36)}`;
  }

  function mergeDiscoveredTurns(existingTurns, discoveredTurns) {
    const merged = existingTurns.map((turn) => ({
      ...turn,
      id: turn.id || `turn_${++state.nextTurnId}`
    }));
    const usedIds = new Set();
    const resolved = [];

    for (const turn of discoveredTurns) {
      const promptKey = normalizeText(turn.prompt);
      const candidates = merged.filter(
        (known) => !usedIds.has(known.id) && normalizeText(known.prompt) === promptKey
      );
      const responseKey = normalizeText(turn.responseText);
      const match =
        candidates.find(
          (known) => responseKey && normalizeText(known.responseText) === responseKey
        ) || candidates[0];

      if (match) {
        usedIds.add(match.id);
        const index = merged.findIndex((known) => known.id === match.id);
        const scrollOffset = getScrollOffset(turn.element);
        merged[index] = {
          ...match,
          ...turn,
          id: match.id,
          element: turn.element?.isConnected ? turn.element : match.element,
          responseEl: turn.responseEl?.isConnected ? turn.responseEl : match.responseEl,
          scrollOffset: scrollOffset ?? match.scrollOffset,
          prompt: turn.prompt || match.prompt,
          promptFull: turn.promptFull || match.promptFull,
          responseText: turn.responseText || match.responseText,
          responseFull: turn.responseFull || match.responseFull
        };
        resolved.push({ id: match.id, isNew: false, turn: merged[index] });
      } else {
        const nextId = `turn_${++state.nextTurnId}`;
        const newTurn = {
          ...turn,
          id: nextId,
          scrollOffset: getScrollOffset(turn.element)
        };
        usedIds.add(nextId);
        resolved.push({ id: nextId, isNew: true, turn: newTurn });
      }
    }

    resolved.forEach((entry, index) => {
      if (!entry.isNew) return;

      const nextKnown = resolved
        .slice(index + 1)
        .find((candidate) => merged.some((turn) => turn.id === candidate.id));
      const previousKnown = resolved
        .slice(0, index)
        .reverse()
        .find((candidate) => merged.some((turn) => turn.id === candidate.id));
      const nextIndex = nextKnown
        ? merged.findIndex((turn) => turn.id === nextKnown.id)
        : -1;
      const previousIndex = previousKnown
        ? merged.findIndex((turn) => turn.id === previousKnown.id)
        : -1;

      const insertAt =
        nextIndex >= 0
          ? nextIndex
          : previousIndex >= 0
            ? previousIndex + 1
            : merged.length;
      merged.splice(insertAt, 0, entry.turn);
    });

    return merged;
  }

  function detectPageDark() {
    const html = document.documentElement;
    const body = document.body;
    if (html.classList.contains("dark") || html.getAttribute("data-theme") === "dark") {
      return true;
    }
    const bg = window.getComputedStyle(body || html).backgroundColor;
    const match = bg && bg.match(/\d+/g);
    if (match && match.length >= 3) {
      const [r, g, b] = match.map(Number);
      const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      return luminance < 128;
    }
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function resolveTheme() {
    if (state.theme === "dark") return "dark";
    if (state.theme === "light") return "light";
    return detectPageDark() ? "dark" : "light";
  }

  function reportStorageError(operation, error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/extension context invalidated/i.test(message)) {
      state.extensionContextInvalidated = true;
      if (!state.contextInvalidatedNoticeShown) {
        state.contextInvalidatedNoticeShown = true;
        console.warn("PromptMap was reloaded. Refresh this chat tab to reconnect it.");
        showToast("PromptMap updated — reload this chat tab");
      }
      return;
    }

    console.error(`PromptMap could not ${operation}:`, error);
    showToast("Could not save PromptMap settings");
  }

  async function loadStorage() {
    if (state.extensionContextInvalidated) return;
    try {
      const data = await chrome.storage.local.get([STORAGE_KEYS.SETTINGS, STORAGE_KEYS.PINS]);
      if (data[STORAGE_KEYS.SETTINGS]) {
        const s = data[STORAGE_KEYS.SETTINGS];
        if (typeof s.isOpen === "boolean") state.isOpen = s.isOpen;
        if (s.theme) state.theme = s.theme;
      }
      if (data[STORAGE_KEYS.PINS] && typeof data[STORAGE_KEYS.PINS] === "object") {
        state.pinsByChat = data[STORAGE_KEYS.PINS];
      }
    } catch (error) {
      reportStorageError("load local settings", error);
    }
  }

  async function saveSettings() {
    if (state.extensionContextInvalidated) return;
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.SETTINGS]: {
          isOpen: state.isOpen,
          theme: state.theme
        }
      });
    } catch (error) {
      reportStorageError("save local settings", error);
    }
  }

  async function savePins() {
    if (state.extensionContextInvalidated) return;
    try {
      await chrome.storage.local.set({
        [STORAGE_KEYS.PINS]: state.pinsByChat
      });
    } catch (error) {
      reportStorageError("save pinned prompts", error);
    }
  }

  function getCurrentPins() {
    const arr = state.pinsByChat[state.currentUrlKey];
    return Array.isArray(arr) ? arr : [];
  }

  function togglePin(pinId) {
    const current = new Set(getCurrentPins());
    if (current.has(pinId)) {
      current.delete(pinId);
    } else {
      current.add(pinId);
    }
    const next = Array.from(current);
    if (next.length === 0) {
      delete state.pinsByChat[state.currentUrlKey];
    } else {
      state.pinsByChat[state.currentUrlKey] = next;
    }
    state.poppedPin = current.has(pinId) ? pinId : null;
    savePins();
    renderList();
  }

  // Create Shadow DOM container
  const host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText = "position:fixed;top:0;right:0;z-index:2147483640;pointer-events:none;";
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });

  const ICONS = {
    logo: `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="3.6" cy="4" r="1.7" fill="#a5f3fc"/><circle cx="3.6" cy="8" r="1.7" fill="#fff"/><circle cx="3.6" cy="12" r="1.7" fill="#fff"/><rect x="6.6" y="3" width="7.4" height="2" rx="1" fill="#fff"/><rect x="6.6" y="7" width="5.6" height="2" rx="1" fill="#fff" fill-opacity=".85"/><rect x="6.6" y="11" width="6.6" height="2" rx="1" fill="#fff" fill-opacity=".85"/></svg>`,
    up: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
    down: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>`,
    close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>`,
    search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>`,
    star: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.6l2.6 5.2 5.8.9-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.9z"/></svg>`,
    copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/></svg>`,
    download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>`,
    check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
    chat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>`
  };

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
      }

      .pm-wrap {
        --bg: rgba(255, 255, 255, 0.84);
        --bg-solid: #ffffff;
        --bg-soft: rgba(15, 23, 42, 0.045);
        --bg-hover: rgba(99, 102, 241, 0.075);
        --border: rgba(15, 23, 42, 0.09);
        --border-strong: rgba(15, 23, 42, 0.14);
        --text: #0f172a;
        --text-muted: #64748b;
        --accent: #6366f1;
        --accent-2: #8b5cf6;
        --accent-3: #22d3ee;
        --accent-soft: rgba(99, 102, 241, 0.13);
        --accent-glow: rgba(99, 102, 241, 0.38);
        --pin: #f59e0b;
        --shadow: 0 1px 0 rgba(255, 255, 255, 0.7) inset, 0 24px 48px -12px rgba(15, 23, 42, 0.28), 0 8px 18px -8px rgba(15, 23, 42, 0.14);
        --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
        --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
        position: fixed;
        top: 68px;
        right: 16px;
        width: 304px;
        pointer-events: none;
        color: var(--text);
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
        -webkit-font-smoothing: antialiased;
      }

      .pm-wrap.dark {
        --bg: rgba(21, 23, 32, 0.8);
        --bg-solid: #161821;
        --bg-soft: rgba(255, 255, 255, 0.055);
        --bg-hover: rgba(129, 140, 248, 0.11);
        --border: rgba(255, 255, 255, 0.08);
        --border-strong: rgba(255, 255, 255, 0.14);
        --text: #f1f5f9;
        --text-muted: #94a3b8;
        --accent: #818cf8;
        --accent-2: #a78bfa;
        --accent-soft: rgba(129, 140, 248, 0.17);
        --accent-glow: rgba(129, 140, 248, 0.5);
        --pin: #fbbf24;
        --shadow: 0 1px 0 rgba(255, 255, 255, 0.06) inset, 0 28px 56px -12px rgba(0, 0, 0, 0.65), 0 8px 20px -8px rgba(0, 0, 0, 0.5);
      }

      button {
        font: inherit;
      }

      /* Floating launcher */
      .pm-fab {
        position: absolute;
        top: 0;
        right: 0;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px 6px 6px;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--bg);
        backdrop-filter: blur(18px) saturate(170%);
        -webkit-backdrop-filter: blur(18px) saturate(170%);
        color: var(--text);
        font-size: 12.5px;
        font-weight: 650;
        cursor: pointer;
        box-shadow: var(--shadow);
        transform-origin: top right;
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
        transform: translateY(-6px) scale(0.8);
        transition: opacity 0.18s var(--ease-out), transform 0.22s var(--ease-out), visibility 0s linear 0.22s, box-shadow 0.25s ease, border-color 0.25s ease;
      }

      .pm-wrap.collapsed .pm-fab {
        opacity: 1;
        visibility: visible;
        pointer-events: auto;
        transform: none;
        transition: opacity 0.3s var(--ease-out) 0.12s, transform 0.5s var(--ease-spring) 0.12s, visibility 0s, box-shadow 0.25s ease, border-color 0.25s ease;
      }

      .pm-wrap.collapsed .pm-fab:hover {
        transform: translateY(-2px);
        border-color: color-mix(in srgb, var(--accent) 45%, transparent);
        box-shadow: var(--shadow), 0 0 0 4px var(--accent-soft);
      }

      .pm-wrap.collapsed .pm-fab:active {
        transform: scale(0.95);
      }

      .pm-wrap.pm-booting .pm-fab {
        opacity: 0 !important;
        visibility: hidden !important;
        transition: none !important;
      }

      .pm-fab-logo {
        width: 24px;
        height: 24px;
        border-radius: 999px;
        display: grid;
        place-items: center;
        background: linear-gradient(135deg, #6366f1, #8b5cf6);
        box-shadow: 0 4px 10px -3px var(--accent-glow);
      }

      .pm-fab-logo svg {
        width: 13px;
        height: 13px;
      }

      .pm-fab-count {
        min-width: 18px;
        padding: 1px 7px;
        border-radius: 999px;
        background: var(--accent-soft);
        color: var(--accent);
        font-size: 11px;
        font-weight: 750;
        text-align: center;
        font-variant-numeric: tabular-nums;
      }

      /* Panel */
      .pm-panel {
        position: relative;
        width: 304px;
        max-height: calc(100vh - 110px);
        display: flex;
        flex-direction: column;
        background: var(--bg);
        backdrop-filter: blur(22px) saturate(170%);
        -webkit-backdrop-filter: blur(22px) saturate(170%);
        border: 1px solid var(--border);
        border-radius: 18px;
        box-shadow: var(--shadow);
        overflow: hidden;
        pointer-events: auto;
        transform-origin: top right;
        opacity: 1;
        visibility: visible;
        transform: none;
        transition: opacity 0.34s var(--ease-out), transform 0.55s var(--ease-spring), visibility 0s linear 0s;
      }

      .pm-wrap.collapsed .pm-panel {
        opacity: 0;
        visibility: hidden;
        pointer-events: none;
        transform: translateY(-12px) scale(0.9);
        transition: opacity 0.2s var(--ease-out), transform 0.26s var(--ease-out), visibility 0s linear 0.26s;
      }

      .pm-panel::before {
        content: "";
        position: absolute;
        inset: 0 0 auto 0;
        height: 2px;
        background: linear-gradient(90deg, var(--accent), var(--accent-2), var(--accent-3), var(--accent));
        background-size: 300% 100%;
        animation: pm-flow 7s linear infinite;
        z-index: 2;
      }

      .pm-panel::after {
        content: "";
        position: absolute;
        top: -70px;
        left: -50px;
        width: 210px;
        height: 150px;
        background: radial-gradient(closest-side, var(--accent-glow), transparent);
        opacity: 0.32;
        pointer-events: none;
        animation: pm-glow 9s ease-in-out infinite;
      }

      .pm-header,
      .pm-controls,
      .pm-list,
      .pm-footer {
        position: relative;
        z-index: 1;
      }

      .pm-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 13px 10px 10px 14px;
      }

      .pm-brand {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }

      .pm-logo {
        position: relative;
        width: 30px;
        height: 30px;
        border-radius: 9px;
        display: grid;
        place-items: center;
        flex-shrink: 0;
        overflow: hidden;
        background: linear-gradient(135deg, #6366f1, #8b5cf6);
        box-shadow: 0 6px 14px -4px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.35);
      }

      .pm-logo svg {
        width: 17px;
        height: 17px;
      }

      .pm-logo::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(120deg, transparent 30%, rgba(255, 255, 255, 0.55) 50%, transparent 70%);
        transform: translateX(-130%);
        animation: pm-shine 6s var(--ease-out) infinite 1.2s;
      }

      .pm-title-wrap {
        display: flex;
        flex-direction: column;
        min-width: 0;
        line-height: 1.15;
      }

      .pm-title {
        font-size: 13.5px;
        font-weight: 750;
        letter-spacing: -0.015em;
      }

      .pm-badge {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        margin-top: 3px;
        font-size: 10.5px;
        font-weight: 600;
        color: var(--text-muted);
      }

      .pm-badge-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--platform, #10a37f);
        animation: pm-pulse 2.4s ease-out infinite;
      }

      .pm-actions {
        display: flex;
        gap: 2px;
      }

      .pm-icon-btn {
        width: 28px;
        height: 28px;
        border: none;
        border-radius: 9px;
        background: transparent;
        color: var(--text-muted);
        display: grid;
        place-items: center;
        cursor: pointer;
        transition: background 0.2s var(--ease-out), color 0.2s ease, transform 0.3s var(--ease-spring);
      }

      .pm-icon-btn svg {
        width: 15px;
        height: 15px;
        transition: transform 0.4s var(--ease-spring);
      }

      .pm-icon-btn:hover {
        background: var(--bg-soft);
        color: var(--text);
        transform: translateY(-1px);
      }

      .pm-icon-btn:active {
        transform: scale(0.88);
      }

      #pmTopBtn:hover svg {
        transform: translateY(-2px);
      }

      #pmBottomBtn:hover svg {
        transform: translateY(2px);
      }

      #pmCloseBtn:hover svg {
        transform: rotate(90deg);
      }

      /* Search + filters */
      .pm-controls {
        display: flex;
        flex-direction: column;
        gap: 9px;
        padding: 2px 12px 10px;
      }

      .pm-search-box {
        position: relative;
        display: flex;
        align-items: center;
      }

      .pm-search-icon {
        position: absolute;
        left: 10px;
        width: 14px;
        height: 14px;
        color: var(--text-muted);
        pointer-events: none;
        transition: color 0.2s ease, transform 0.35s var(--ease-spring);
      }

      .pm-search-icon svg {
        width: 14px;
        height: 14px;
        display: block;
      }

      .pm-search {
        width: 100%;
        box-sizing: border-box;
        padding: 8px 32px 8px 32px;
        border: 1px solid transparent;
        border-radius: 11px;
        outline: none;
        background: var(--bg-soft);
        color: var(--text);
        font: inherit;
        font-size: 12.5px;
        transition: border-color 0.2s ease, background 0.2s ease, box-shadow 0.3s var(--ease-out);
      }

      .pm-search::placeholder {
        color: var(--text-muted);
      }

      .pm-search:focus {
        border-color: color-mix(in srgb, var(--accent) 60%, transparent);
        background: var(--bg-solid);
        box-shadow: 0 0 0 4px var(--accent-soft);
      }

      .pm-search-box:focus-within .pm-search-icon {
        color: var(--accent);
        transform: scale(1.1);
      }

      .pm-clear {
        position: absolute;
        right: 6px;
        width: 20px;
        height: 20px;
        padding: 0;
        border: none;
        border-radius: 6px;
        display: grid;
        place-items: center;
        background: var(--bg-soft);
        color: var(--text-muted);
        cursor: pointer;
        opacity: 0;
        pointer-events: none;
        transform: scale(0.6) rotate(-45deg);
        transition: opacity 0.2s ease, transform 0.35s var(--ease-spring), background 0.2s ease, color 0.2s ease;
      }

      .pm-clear svg {
        width: 11px;
        height: 11px;
      }

      .pm-clear.visible {
        opacity: 1;
        pointer-events: auto;
        transform: none;
      }

      .pm-clear:hover {
        background: var(--accent-soft);
        color: var(--accent);
      }

      .pm-filter-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        font-weight: 500;
        color: var(--text-muted);
      }

      .pm-stats {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
      }

      .pm-stats-num {
        display: inline-block;
        color: var(--text);
        font-weight: 750;
        font-variant-numeric: tabular-nums;
      }

      .pm-bump {
        animation: pm-bump 0.5s var(--ease-spring);
      }

      .pm-pill-btn {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 3px 9px;
        border: 1px solid var(--border);
        border-radius: 999px;
        background: var(--bg-soft);
        color: var(--text-muted);
        font-size: 11px;
        font-weight: 650;
        cursor: pointer;
        transition: background 0.25s var(--ease-out), color 0.2s ease, border-color 0.2s ease, box-shadow 0.25s ease, transform 0.3s var(--ease-spring);
      }

      .pm-pill-btn svg {
        width: 11px;
        height: 11px;
        color: var(--pin);
        transition: transform 0.5s var(--ease-spring), color 0.2s ease;
      }

      .pm-pill-btn:hover {
        color: var(--text);
        transform: translateY(-1px);
      }

      .pm-pill-btn.active {
        border-color: transparent;
        background: linear-gradient(135deg, var(--accent), var(--accent-2));
        color: #fff;
        box-shadow: 0 6px 14px -5px var(--accent-glow);
      }

      .pm-pill-btn.active svg {
        color: #fff;
        fill: currentColor;
        transform: rotate(72deg) scale(1.1);
      }

      .pm-divider {
        height: 1px;
        margin: 0 12px;
        background: linear-gradient(90deg, transparent, var(--border-strong), transparent);
      }

      /* Prompt list */
      .pm-list {
        flex: 1;
        min-height: 96px;
        overflow-y: auto;
        padding: 8px;
        -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 10px, #000 calc(100% - 14px), transparent 100%);
        mask-image: linear-gradient(to bottom, transparent 0, #000 10px, #000 calc(100% - 14px), transparent 100%);
      }

      .pm-list::-webkit-scrollbar {
        width: 6px;
      }

      .pm-list::-webkit-scrollbar-thumb {
        border-radius: 999px;
        background: transparent;
      }

      .pm-list:hover::-webkit-scrollbar-thumb {
        background: var(--border-strong);
      }

      .pm-item {
        position: relative;
        display: flex;
        align-items: flex-start;
        gap: 9px;
        margin-bottom: 2px;
        padding: 8px 8px 8px 10px;
        border-radius: 11px;
        cursor: pointer;
        outline: none;
        transition: background 0.25s var(--ease-out), box-shadow 0.25s ease, transform 0.35s var(--ease-spring);
      }

      .pm-item::before {
        content: "";
        position: absolute;
        left: 0;
        top: 9px;
        bottom: 9px;
        width: 3px;
        border-radius: 0 3px 3px 0;
        background: linear-gradient(180deg, var(--accent), var(--accent-2));
        transform: scaleY(0);
        transition: transform 0.4s var(--ease-spring);
      }

      .pm-item:hover,
      .pm-item:focus-visible {
        background: var(--bg-hover);
        transform: translateX(2px);
      }

      .pm-item:hover::before,
      .pm-item:focus-visible::before {
        transform: scaleY(0.5);
      }

      .pm-item:active {
        transform: scale(0.985);
      }

      .pm-item.active {
        background: linear-gradient(135deg, color-mix(in srgb, var(--accent) 15%, transparent), color-mix(in srgb, var(--accent-2) 8%, transparent));
        box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 28%, transparent);
      }

      .pm-item.active::before {
        transform: scaleY(1);
      }

      .pm-item.pm-enter {
        animation: pm-item-in 0.5s var(--ease-out) backwards;
        animation-delay: var(--d, 0ms);
      }

      .pm-num {
        flex-shrink: 0;
        min-width: 20px;
        height: 20px;
        margin-top: 1px;
        padding: 0 4px;
        box-sizing: border-box;
        border-radius: 7px;
        display: grid;
        place-items: center;
        background: var(--bg-soft);
        color: var(--text-muted);
        font-size: 10.5px;
        font-weight: 750;
        font-variant-numeric: tabular-nums;
        transition: background 0.3s ease, color 0.3s ease, box-shadow 0.3s ease, transform 0.4s var(--ease-spring);
      }

      .pm-item:hover .pm-num {
        transform: scale(1.08);
      }

      .pm-item.active .pm-num {
        background: linear-gradient(135deg, var(--accent), var(--accent-2));
        color: #fff;
        box-shadow: 0 4px 10px -3px var(--accent-glow);
      }

      .pm-text-wrap {
        flex: 1;
        min-width: 0;
      }

      .pm-text {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        color: var(--text);
        font-size: 12.3px;
        line-height: 1.42;
        word-break: break-word;
      }

      .pm-match-tag {
        display: inline-flex;
        margin-top: 4px;
        padding: 1px 6px;
        border-radius: 5px;
        background: var(--accent-soft);
        color: var(--accent);
        font-size: 10px;
        font-weight: 650;
        animation: pm-fade-up 0.35s var(--ease-out) backwards;
      }

      .pm-pin {
        flex-shrink: 0;
        width: 22px;
        height: 22px;
        padding: 0;
        border: none;
        border-radius: 7px;
        display: grid;
        place-items: center;
        background: none;
        color: var(--text-muted);
        cursor: pointer;
        opacity: 0;
        transform: scale(0.7);
        transition: opacity 0.2s ease, transform 0.35s var(--ease-spring), color 0.2s ease, background 0.2s ease;
      }

      .pm-pin svg {
        width: 13px;
        height: 13px;
      }

      .pm-item:hover .pm-pin,
      .pm-item:focus-visible .pm-pin,
      .pm-pin:focus-visible {
        opacity: 0.75;
        transform: none;
      }

      .pm-pin:hover {
        opacity: 1 !important;
        background: color-mix(in srgb, var(--pin) 16%, transparent);
        color: var(--pin);
      }

      .pm-pin.pinned {
        opacity: 1;
        transform: none;
        color: var(--pin);
      }

      .pm-pin.pinned svg {
        fill: currentColor;
        filter: drop-shadow(0 2px 4px color-mix(in srgb, var(--pin) 45%, transparent));
      }

      .pm-pin.pm-pop {
        animation: pm-star-pop 0.65s var(--ease-spring);
      }

      .pm-empty {
        padding: 22px 16px 18px;
        text-align: center;
        color: var(--text-muted);
        font-size: 12px;
        line-height: 1.55;
        animation: pm-fade-up 0.45s var(--ease-out) backwards;
      }

      .pm-empty-icon {
        width: 40px;
        height: 40px;
        margin: 0 auto 10px;
        border-radius: 12px;
        display: grid;
        place-items: center;
        background: var(--accent-soft);
        color: var(--accent);
        animation: pm-float 3.2s ease-in-out infinite;
      }

      .pm-empty-icon svg {
        width: 19px;
        height: 19px;
      }

      /* Footer */
      .pm-footer {
        display: flex;
        gap: 8px;
        padding: 10px 12px 12px;
        border-top: 1px solid var(--border);
      }

      .pm-footer-btn {
        position: relative;
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        overflow: hidden;
        padding: 8px 10px;
        border: 1px solid var(--border-strong);
        border-radius: 10px;
        background: var(--bg-soft);
        color: var(--text);
        font-size: 11.5px;
        font-weight: 650;
        cursor: pointer;
        transition: transform 0.3s var(--ease-spring), box-shadow 0.25s ease, background 0.25s ease, border-color 0.2s ease, color 0.2s ease;
      }

      .pm-footer-btn svg {
        width: 13px;
        height: 13px;
        flex-shrink: 0;
      }

      .pm-footer-btn:hover {
        transform: translateY(-1px);
        border-color: color-mix(in srgb, var(--accent) 45%, transparent);
      }

      .pm-footer-btn:active {
        transform: scale(0.96);
      }

      .pm-footer-btn.primary {
        border-color: transparent;
        background: linear-gradient(135deg, var(--accent), var(--accent-2));
        color: #fff;
        box-shadow: 0 8px 18px -8px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.25);
      }

      .pm-footer-btn.primary:hover {
        box-shadow: 0 12px 24px -8px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.25);
      }

      .pm-footer-btn.primary::after {
        content: "";
        position: absolute;
        inset: 0;
        background: linear-gradient(120deg, transparent 30%, rgba(255, 255, 255, 0.38) 50%, transparent 70%);
        transform: translateX(-130%);
        transition: transform 0.75s var(--ease-out);
      }

      .pm-footer-btn.primary:hover::after {
        transform: translateX(130%);
      }

      .pm-footer-btn.done {
        border-color: transparent;
        background: linear-gradient(135deg, #10b981, #059669);
        color: #fff;
        box-shadow: 0 8px 18px -8px rgba(16, 185, 129, 0.55);
      }

      .pm-footer-btn.done svg path {
        stroke-dasharray: 24;
        stroke-dashoffset: 24;
        animation: pm-draw 0.45s var(--ease-out) forwards;
      }

      /* Toast */
      .pm-toast {
        position: fixed;
        right: 24px;
        bottom: 24px;
        display: flex;
        align-items: center;
        gap: 9px;
        padding: 9px 14px 9px 9px;
        border-radius: 13px;
        background: rgba(15, 23, 42, 0.92);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        color: #f8fafc;
        font-size: 12px;
        font-weight: 600;
        box-shadow: 0 18px 36px -12px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
        opacity: 0;
        pointer-events: none;
        transform: translateY(16px) scale(0.95);
        transition: opacity 0.25s var(--ease-out), transform 0.5s var(--ease-spring);
      }

      .pm-toast.show {
        opacity: 1;
        transform: none;
      }

      .pm-toast-icon {
        width: 22px;
        height: 22px;
        border-radius: 999px;
        display: grid;
        place-items: center;
        background: linear-gradient(135deg, #6366f1, #8b5cf6);
        box-shadow: 0 4px 10px -3px rgba(99, 102, 241, 0.6);
      }

      .pm-toast-icon svg {
        width: 12px;
        height: 12px;
      }

      .pm-toast.show .pm-toast-icon svg path {
        stroke-dasharray: 24;
        stroke-dashoffset: 24;
        animation: pm-draw 0.45s var(--ease-out) 0.15s forwards;
      }

      /* Keyframes */
      @keyframes pm-flow {
        to { background-position: 300% 0; }
      }

      @keyframes pm-glow {
        0%, 100% { transform: translate(0, 0); opacity: 0.32; }
        50% { transform: translate(40px, 10px); opacity: 0.45; }
      }

      @keyframes pm-shine {
        0%, 75% { transform: translateX(-130%); }
        100% { transform: translateX(130%); }
      }

      @keyframes pm-pulse {
        0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--platform, #10a37f) 60%, transparent); }
        70%, 100% { box-shadow: 0 0 0 6px transparent; }
      }

      @keyframes pm-bump {
        0% { transform: scale(1); }
        40% { transform: scale(1.35); color: var(--accent); }
        100% { transform: scale(1); }
      }

      @keyframes pm-item-in {
        from { opacity: 0; transform: translateY(10px) scale(0.97); }
        to { opacity: 1; transform: none; }
      }

      @keyframes pm-fade-up {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: none; }
      }

      @keyframes pm-star-pop {
        0% { transform: scale(1) rotate(0); }
        35% { transform: scale(1.5) rotate(-20deg); }
        65% { transform: scale(0.9) rotate(10deg); }
        100% { transform: scale(1) rotate(0); }
      }

      @keyframes pm-float {
        0%, 100% { transform: translateY(0); }
        50% { transform: translateY(-4px); }
      }

      @keyframes pm-draw {
        to { stroke-dashoffset: 0; }
      }

      @media (prefers-reduced-motion: reduce) {
        .pm-wrap *,
        .pm-wrap *::before,
        .pm-wrap *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
          transition-delay: 0s !important;
        }
      }
    </style>

    <div class="pm-wrap collapsed pm-booting" id="pmWrap">
      <button class="pm-fab" id="pmFab" title="Open PromptMap (Alt+M)">
        <span class="pm-fab-logo">${ICONS.logo}</span>
        <span>PromptMap</span>
        <span class="pm-fab-count" id="pmFabCount">0</span>
      </button>

      <aside class="pm-panel" id="pmPanel" aria-label="PromptMap Navigator">
        <header class="pm-header">
          <div class="pm-brand">
            <div class="pm-logo">${ICONS.logo}</div>
            <div class="pm-title-wrap">
              <span class="pm-title">PromptMap</span>
              <span class="pm-badge"><span class="pm-badge-dot"></span><span id="pmPlatform"></span></span>
            </div>
          </div>
          <div class="pm-actions">
            <button class="pm-icon-btn" id="pmTopBtn" title="Jump to first prompt">${ICONS.up}</button>
            <button class="pm-icon-btn" id="pmBottomBtn" title="Jump to latest prompt">${ICONS.down}</button>
            <button class="pm-icon-btn" id="pmCloseBtn" title="Collapse (Alt+M)">${ICONS.close}</button>
          </div>
        </header>

        <div class="pm-controls">
          <div class="pm-search-box">
            <span class="pm-search-icon">${ICONS.search}</span>
            <input class="pm-search" id="pmSearch" type="text" placeholder="Search prompts & answers..." autocomplete="off" />
            <button class="pm-clear" id="pmClear" title="Clear search">${ICONS.close}</button>
          </div>
          <div class="pm-filter-row">
            <span class="pm-stats"><span class="pm-stats-num" id="pmStatsNum">0</span><span id="pmStatsLabel">prompts</span></span>
            <button class="pm-pill-btn" id="pmPinnedFilter" title="Show only pinned prompts">
              ${ICONS.star}
              <span id="pmPinCount">0</span>
            </button>
          </div>
        </div>

        <div class="pm-divider"></div>

        <div class="pm-list" id="pmList"></div>

        <footer class="pm-footer">
          <button class="pm-footer-btn" id="pmCopyMd" title="Copy chat as Markdown">${ICONS.copy}<span>Copy MD</span></button>
          <button class="pm-footer-btn primary" id="pmDownloadMd" title="Download chat as .md">${ICONS.download}<span>Export .md</span></button>
        </footer>
      </aside>

      <div class="pm-toast" id="pmToast" role="status" aria-live="polite">
        <span class="pm-toast-icon">${ICONS.check}</span>
        <span id="pmToastText"></span>
      </div>
    </div>
  `;

  const els = {
    wrap: shadow.getElementById("pmWrap"),
    fab: shadow.getElementById("pmFab"),
    fabCount: shadow.getElementById("pmFabCount"),
    platform: shadow.getElementById("pmPlatform"),
    topBtn: shadow.getElementById("pmTopBtn"),
    bottomBtn: shadow.getElementById("pmBottomBtn"),
    closeBtn: shadow.getElementById("pmCloseBtn"),
    search: shadow.getElementById("pmSearch"),
    clear: shadow.getElementById("pmClear"),
    statsNum: shadow.getElementById("pmStatsNum"),
    statsLabel: shadow.getElementById("pmStatsLabel"),
    pinnedFilter: shadow.getElementById("pmPinnedFilter"),
    pinCount: shadow.getElementById("pmPinCount"),
    list: shadow.getElementById("pmList"),
    copyMd: shadow.getElementById("pmCopyMd"),
    downloadMd: shadow.getElementById("pmDownloadMd"),
    toast: shadow.getElementById("pmToast"),
    toastText: shadow.getElementById("pmToastText")
  };

  els.platform.textContent = adapter.name;
  els.wrap.style.setProperty("--platform", adapter.badgeColor || "#10a37f");

  let toastTimer = null;
  function showToast(msg) {
    els.toastText.textContent = msg;
    els.toast.classList.remove("show");
    void els.toast.offsetWidth;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2200);
  }

  function restartAnimation(el, className) {
    if (!el) return;
    el.classList.remove(className);
    void el.offsetWidth;
    el.classList.add(className);
  }

  function flashButton(button, label) {
    if (!button || button.dataset.busy === "1") return;
    const original = button.innerHTML;
    button.dataset.busy = "1";
    button.innerHTML = `${ICONS.check}<span>${label}</span>`;
    button.classList.add("done");
    setTimeout(() => {
      button.innerHTML = original;
      button.classList.remove("done");
      delete button.dataset.busy;
    }, 1600);
  }

  function applyThemeAndVisibility() {
    const resolved = resolveTheme();
    els.wrap.classList.toggle("dark", resolved === "dark");
    els.wrap.classList.toggle("collapsed", !state.isOpen || state.booting);
  }

  function setOpen(isOpen) {
    const wasOpen = state.isOpen;
    state.isOpen = isOpen;
    applyThemeAndVisibility();
    saveSettings();
    if (isOpen && !wasOpen) {
      renderList({ force: true, animateAll: true });
    }
  }

  function flashElement(el) {
    if (!el) return;
    const prev = {
      outline: el.style.outline,
      outlineOffset: el.style.outlineOffset,
      transition: el.style.transition
    };
    el.style.transition = "none";
    el.style.outline = "2px solid rgba(99, 102, 241, 0)";
    el.style.outlineOffset = "14px";
    void el.offsetWidth;
    el.style.transition =
      "outline-color 0.45s ease, outline-offset 0.6s cubic-bezier(0.34, 1.56, 0.64, 1)";
    el.style.outlineColor = "rgba(99, 102, 241, 0.9)";
    el.style.outlineOffset = "5px";
    setTimeout(() => {
      el.style.transition = "outline-color 0.7s ease";
      el.style.outlineColor = "rgba(99, 102, 241, 0)";
    }, 1100);
    setTimeout(() => {
      el.style.outline = prev.outline;
      el.style.outlineOffset = prev.outlineOffset;
      el.style.transition = prev.transition;
    }, 1900);
  }

  async function jumpToTurn(index) {
    const turn = state.turns[index];
    if (!turn || !turn.element) return;
    if (!turn.element.isConnected) {
      if (!Number.isFinite(turn.scrollOffset)) {
        showToast("Scroll to this part of the chat once, then try again");
        return;
      }

      const scroller = getChatScrollContainer();
      const viewportHeight = scroller.clientHeight || window.innerHeight;
      const targetTop = Math.max(0, turn.scrollOffset - viewportHeight * 0.35);
      const scanSteps = [0, -1, 1, -2, 2, -3, 3];
      const targetPrompt = normalizeText(turn.prompt);
      const targetResponse = normalizeText(turn.responseText);
      for (const step of scanSteps) {
        const scanTop = Math.max(0, targetTop + step * viewportHeight * 0.7);
        if (scroller === document.scrollingElement) {
          window.scrollTo({ top: scanTop, behavior: "auto" });
        } else {
          scroller.scrollTop = scanTop;
        }

        await new Promise((resolve) => setTimeout(resolve, 160));
        const loadedTurn = adapter.getTurns().find((candidate) => {
          if (normalizeText(candidate.prompt) !== targetPrompt) return false;
          return (
            !targetResponse ||
            !candidate.responseText ||
            normalizeText(candidate.responseText) === targetResponse
          );
        });

        if (loadedTurn?.element?.isConnected) {
          const currentTurn = state.turns.find((candidate) => candidate.id === turn.id);
          if (!currentTurn) return;
          currentTurn.element = loadedTurn.element;
          currentTurn.responseEl = loadedTurn.responseEl;
          currentTurn.responseText = loadedTurn.responseText || currentTurn.responseText;
          currentTurn.responseFull = loadedTurn.responseFull || currentTurn.responseFull;
          currentTurn.scrollOffset = getScrollOffset(loadedTurn.element);
          state.activeIndex = state.turns.indexOf(currentTurn);
          currentTurn.element.scrollIntoView({ behavior: "smooth", block: "center" });
          flashElement(currentTurn.element);
          updateActiveHighlight();
          return;
        }
      }

      showToast("Could not locate that message; scroll the chat and retry");
      return;
    }
    state.activeIndex = index;
    turn.element.scrollIntoView({ behavior: "smooth", block: "center" });
    flashElement(turn.element);
    updateActiveHighlight();
  }

  function updateActiveHighlight() {
    let activeNode = null;
    els.list.querySelectorAll(".pm-item").forEach((node) => {
      const isActive = Number(node.dataset.index) === state.activeIndex;
      node.classList.toggle("active", isActive);
      if (isActive) activeNode = node;
    });

    if (!activeNode || !state.isOpen) return;
    const list = els.list;
    const top = activeNode.offsetTop;
    const bottom = top + activeNode.offsetHeight;
    if (top < list.scrollTop + 8) {
      list.scrollTo({ top: Math.max(0, top - 12), behavior: "smooth" });
    } else if (bottom > list.scrollTop + list.clientHeight - 8) {
      list.scrollTo({ top: bottom - list.clientHeight + 16, behavior: "smooth" });
    }
  }

  function buildMarkdown() {
    if (state.turns.length === 0) return "";
    const title = document.title || `${adapter.name} Chat`;
    const lines = [
      `# ${title}`,
      ``,
      `> Exported with **PromptMap** from ${adapter.name} — ${window.location.href}`,
      ``
    ];

    state.turns.forEach((turn, idx) => {
      lines.push(`## ${idx + 1}. Prompt`);
      lines.push(``);
      lines.push(turn.promptFull || turn.prompt);
      lines.push(``);
      if (turn.responseFull || turn.responseText) {
        lines.push(`### ${adapter.name}`);
        lines.push(``);
        lines.push(turn.responseFull || turn.responseText);
        lines.push(``);
      }
      lines.push(`---`);
      lines.push(``);
    });

    return lines.join("\n");
  }

  function createEmptyState(message) {
    const empty = document.createElement("div");
    empty.className = "pm-empty";
    const icon = document.createElement("div");
    icon.className = "pm-empty-icon";
    icon.innerHTML = ICONS.chat;
    const text = document.createElement("div");
    text.textContent = message;
    empty.append(icon, text);
    return empty;
  }

  function renderList({ force = false, animateAll = false } = {}) {
    const pins = new Set(getCurrentPins());
    const q = state.searchQuery.trim().toLowerCase();
    const total = state.turns.length;

    if (total !== state.lastCount) {
      els.fabCount.textContent = String(total);
      if (state.lastCount !== null) {
        restartAnimation(els.statsNum, "pm-bump");
        restartAnimation(els.fabCount, "pm-bump");
      }
      state.lastCount = total;
    }
    els.pinCount.textContent = String(pins.size);
    els.pinnedFilter.classList.toggle("active", state.onlyPinned);
    els.clear.classList.toggle("visible", q.length > 0);

    const filtered = [];
    state.turns.forEach((turn, index) => {
      const pinId = hashPrompt(turn.prompt);
      const isPinned = pins.has(pinId);
      if (state.onlyPinned && !isPinned) return;

      let matchedInResponse = false;
      if (q) {
        const inPrompt = turn.prompt.toLowerCase().includes(q);
        const inResp = (turn.responseText || "").toLowerCase().includes(q);
        if (!inPrompt && !inResp) return;
        matchedInResponse = !inPrompt && inResp;
      }

      filtered.push({ turn, index, pinId, isPinned, matchedInResponse });
    });

    els.statsNum.textContent = q || state.onlyPinned ? `${filtered.length} / ${total}` : String(total);
    els.statsLabel.textContent = total === 1 ? "prompt" : "prompts";

    // Skip DOM rebuilds when nothing visible changed so hover states and animations stay smooth.
    const signature = JSON.stringify([
      q,
      state.onlyPinned,
      total,
      filtered.map((f) => [f.turn.id, f.index, f.turn.prompt, f.isPinned, f.matchedInResponse])
    ]);
    if (!force && !state.poppedPin && signature === state.lastRenderSignature) {
      updateActiveHighlight();
      return;
    }
    state.lastRenderSignature = signature;

    els.list.innerHTML = "";

    if (total === 0) {
      els.list.appendChild(
        createEmptyState("Start a conversation or open a chat to see your PromptMap outline.")
      );
      return;
    }

    if (filtered.length === 0) {
      els.list.appendChild(
        createEmptyState(
          state.onlyPinned
            ? "No pinned prompts in this chat yet. Tap the star on any prompt to pin it."
            : "No matching prompts or answers found."
        )
      );
      return;
    }

    const frag = document.createDocumentFragment();
    let enterOrder = 0;
    filtered.forEach(({ turn, index, pinId, isPinned, matchedInResponse }) => {
      const item = document.createElement("div");
      item.className = "pm-item" + (index === state.activeIndex ? " active" : "");
      item.dataset.index = String(index);
      item.tabIndex = 0;

      if (animateAll || !state.renderedIds.has(turn.id)) {
        item.classList.add("pm-enter");
        item.style.setProperty("--d", `${Math.min(enterOrder, 10) * 35}ms`);
        item.addEventListener("animationend", () => item.classList.remove("pm-enter"), { once: true });
        enterOrder++;
      }
      state.renderedIds.add(turn.id);

      const num = document.createElement("span");
      num.className = "pm-num";
      num.textContent = String(index + 1);

      const textWrap = document.createElement("div");
      textWrap.className = "pm-text-wrap";

      const text = document.createElement("div");
      text.className = "pm-text";
      text.textContent = turn.prompt;
      text.title = turn.prompt;
      textWrap.appendChild(text);

      if (matchedInResponse) {
        const tag = document.createElement("span");
        tag.className = "pm-match-tag";
        tag.textContent = "Matched in answer";
        textWrap.appendChild(tag);
      }

      const pinBtn = document.createElement("button");
      pinBtn.className = "pm-pin" + (isPinned ? " pinned" : "");
      pinBtn.innerHTML = ICONS.star;
      pinBtn.title = isPinned ? "Unpin" : "Pin important prompt";
      pinBtn.setAttribute("aria-label", pinBtn.title);
      if (state.poppedPin === pinId) pinBtn.classList.add("pm-pop");
      pinBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        togglePin(pinId);
      });

      item.addEventListener("click", () => jumpToTurn(index));
      item.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          jumpToTurn(index);
        }
      });

      item.append(num, textWrap, pinBtn);
      frag.appendChild(item);
    });

    state.poppedPin = null;
    els.list.appendChild(frag);
  }

  function refreshTurns() {
    const newKey = getChatKey();
    if (newKey !== state.currentUrlKey) {
      state.currentUrlKey = newKey;
      state.turns = [];
      state.activeIndex = -1;
      state.searchQuery = "";
      state.onlyPinned = false;
      state.renderedIds = new Set();
      state.lastRenderSignature = "";
      els.search.value = "";
    }

    const activeTurnId = state.turns[state.activeIndex]?.id;
    const turns = adapter.getTurns();
    state.turns = mergeDiscoveredTurns(state.turns, turns);
    if (activeTurnId) {
      state.activeIndex = state.turns.findIndex((turn) => turn.id === activeTurnId);
    }
    applyThemeAndVisibility();
    renderList();
  }

  function scheduleRefresh(delay = 350) {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(refreshTurns, delay);
  }

  function handleScrollSpy() {
    if (state.turns.length === 0) return;
    const mid = window.innerHeight * 0.35;
    let bestIdx = -1;
    let bestDist = Infinity;

    state.turns.forEach((turn, idx) => {
      if (!turn.element || !turn.element.isConnected) return;
      const rect = turn.element.getBoundingClientRect();
      const dist = Math.abs(rect.top - mid);
      if (rect.top <= window.innerHeight && dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });

    if (bestIdx !== -1 && bestIdx !== state.activeIndex) {
      state.activeIndex = bestIdx;
      updateActiveHighlight();
    }
  }

  // Event bindings
  els.fab.addEventListener("click", () => setOpen(true));

  els.closeBtn.addEventListener("click", () => setOpen(false));

  els.topBtn.addEventListener("click", () => {
    if (state.turns.length > 0) jumpToTurn(0);
  });

  els.bottomBtn.addEventListener("click", () => {
    if (state.turns.length > 0) jumpToTurn(state.turns.length - 1);
  });

  els.search.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderList({ animateAll: true });
  });

  els.clear.addEventListener("click", () => {
    state.searchQuery = "";
    els.search.value = "";
    els.search.focus();
    renderList({ animateAll: true });
  });

  els.pinnedFilter.addEventListener("click", () => {
    state.onlyPinned = !state.onlyPinned;
    renderList({ animateAll: true });
  });

  els.copyMd.addEventListener("click", async () => {
    const md = buildMarkdown();
    if (!md) {
      showToast("Nothing to copy yet");
      return;
    }
    try {
      await navigator.clipboard.writeText(md);
      flashButton(els.copyMd, "Copied!");
      showToast("Copied chat as Markdown!");
    } catch (_) {
      showToast("Clipboard permission denied");
    }
  });

  els.downloadMd.addEventListener("click", () => {
    const md = buildMarkdown();
    if (!md) {
      showToast("Nothing to export yet");
      return;
    }
    const slug = (document.title || adapter.id)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 50) || "ai-chat";
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${slug}-promptmap.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    flashButton(els.downloadMd, "Saved!");
    showToast("Downloaded .md file!");
  });

  // Keyboard shortcut: Alt + M
  window.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "m") {
      e.preventDefault();
      setOpen(!state.isOpen);
    }
  });

  // Listen for popup messages
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === "PROMPTMAP_TOGGLE") {
      setOpen(typeof msg.isOpen === "boolean" ? msg.isOpen : !state.isOpen);
      sendResponse({ ok: true, isOpen: state.isOpen });
    } else if (msg.type === "PROMPTMAP_SET_THEME") {
      state.theme = msg.theme || "auto";
      applyThemeAndVisibility();
      saveSettings();
      sendResponse({ ok: true });
    } else if (msg.type === "PROMPTMAP_STATUS") {
      sendResponse({
        ok: true,
        platform: adapter.name,
        isOpen: state.isOpen,
        theme: state.theme,
        promptCount: state.turns.length
      });
    }
  });

  // Observe DOM changes + SPA navigation
  function startObservers() {
    state.observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.target && (m.target.id === HOST_ID || host.contains(m.target))) continue;
        scheduleRefresh(300);
        return;
      }
    });

    state.observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true
    });

    // SPA URL watcher
    state.urlCheckTimer = setInterval(() => {
      if (getChatKey() !== state.currentUrlKey) {
        scheduleRefresh(250);
      }
    }, 800);

    // Scroll spy (capture phase catches nested scrollable containers in SPAs)
    let scrollTick = false;
    window.addEventListener(
      "scroll",
      () => {
        if (scrollTick) return;
        scrollTick = true;
        requestAnimationFrame(() => {
          handleScrollSpy();
          scrollTick = false;
        });
      },
      true
    );
  }

  async function init() {
    await loadStorage();
    applyThemeAndVisibility();
    refreshTurns();
    startObservers();
    // Wait two frames so the hidden initial state is painted before animating in.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        state.booting = false;
        els.wrap.classList.remove("pm-booting");
        applyThemeAndVisibility();
        if (state.isOpen) renderList({ force: true, animateAll: true });
      })
    );
    // Second pass after lazy hydration on SPAs
    setTimeout(refreshTurns, 1200);
  }

  init();
})();
