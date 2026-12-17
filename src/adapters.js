(() => {
  "use strict";

  function cleanText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll("button, svg, script, style, .sr-only, [aria-hidden='true']").forEach((n) => n.remove());
    return (clone.innerText || clone.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function cleanMarkdownText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll("button, svg, script, style, .sr-only").forEach((n) => n.remove());
    return (clone.innerText || clone.textContent || "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function queryFirstNonEmpty(selectors, root = document) {
    for (const sel of selectors) {
      try {
        const nodes = Array.from(root.querySelectorAll(sel));
        const visible = nodes.filter((el) => {
          const rect = el.getBoundingClientRect();
          return (rect.width > 0 || rect.height > 0) && cleanText(el).length > 0;
        });
        if (visible.length > 0) return visible;
      } catch (_) {
        // Ignore unsupported selectors in older engines
      }
    }
    return [];
  }

  function pairTurnsFromMessages(userEls, assistantEls) {
    const turns = [];
    const all = [
      ...userEls.map((el) => ({ role: "user", el })),
      ...assistantEls.map((el) => ({ role: "assistant", el }))
    ];

    all.sort((a, b) => {
      if (a.el === b.el) return 0;
      const pos = a.el.compareDocumentPosition(b.el);
      return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
    });

    for (const item of all) {
      if (item.role === "user") {
        const prompt = cleanText(item.el);
        if (!prompt) continue;
        turns.push({
          element: item.el,
          prompt,
          promptFull: cleanMarkdownText(item.el),
          responseEl: null,
          responseText: "",
          responseFull: ""
        });
      } else if (item.role === "assistant" && turns.length > 0) {
        const current = turns[turns.length - 1];
        const text = cleanText(item.el);
        const full = cleanMarkdownText(item.el);
        if (!current.responseEl) {
          current.responseEl = item.el;
          current.responseText = text;
          current.responseFull = full;
        } else if (text) {
          current.responseText += " " + text;
          current.responseFull += "\n\n" + full;
        }
      }
    }

    return turns;
  }

  const ADAPTERS = [
    {
      id: "chatgpt",
      name: "ChatGPT",
      badgeColor: "#10a37f",
      match: (host) => host.includes("chatgpt.com") || host.includes("chat.openai.com"),
      getTurns() {
        const userEls = queryFirstNonEmpty([
          '[data-message-author-role="user"]',
          'article[data-testid^="conversation-turn-"] [data-message-author-role="user"]',
          'div[data-testid="user-message"]',
          '[data-testid^="conversation-turn-"] .whitespace-pre-wrap'
        ]);
        const assistantEls = queryFirstNonEmpty([
          '[data-message-author-role="assistant"]',
          'article[data-testid^="conversation-turn-"] [data-message-author-role="assistant"]',
          '[data-testid^="conversation-turn-"] .markdown'
        ]);
        const standardTurns = pairTurnsFromMessages(userEls, assistantEls);
        if (standardTurns.length > 0) return standardTurns;

        const thread = document.querySelector('[class*="thread-scroll-container"]');
        if (!thread) return [];

        const messages = Array.from(thread.querySelectorAll(".group.flex.flex-col")).filter(
          (message) => {
            const parentGroup = message.parentElement?.closest(".group.flex.flex-col");
            const rect = message.getBoundingClientRect();
            return (
              !parentGroup &&
              (rect.width > 0 || rect.height > 0) &&
              cleanText(message).length > 0
            );
          }
        );
        if (messages.length === 0) return [];

        const threadUsers = [];
        const threadAssistants = [];
        for (const message of messages) {
          const isUserMessage = Array.from(message.children).some((child) =>
            child.classList.contains("turn-action-controls")
          );
          (isUserMessage ? threadUsers : threadAssistants).push(message);
        }

        return pairTurnsFromMessages(threadUsers, threadAssistants);
      }
    },
    {
      id: "claude",
      name: "Claude",
      badgeColor: "#d97757",
      match: (host) => host.includes("claude.ai"),
      getTurns() {
        const userEls = queryFirstNonEmpty([
          '[data-testid="user-message"]',
          '.font-user-message',
          'div[data-is-streaming] [data-testid="user-message"]'
        ]);
        const assistantEls = queryFirstNonEmpty([
          '.font-claude-message',
          '.font-claude-response',
          '[data-testid="assistant-message"]',
          'div[data-is-streaming="false"] .standard-markdown'
        ]);
        return pairTurnsFromMessages(userEls, assistantEls);
      }
    },
    {
      id: "gemini",
      name: "Gemini",
      badgeColor: "#4285f4",
      match: (host) => host.includes("gemini.google.com"),
      getTurns() {
        const userEls = queryFirstNonEmpty([
          'user-query',
          '.user-query-container',
          '[data-test-id="user-query"]',
          '.query-text'
        ]);
        const assistantEls = queryFirstNonEmpty([
          'model-response',
          '.model-response-text',
          '[data-test-id="model-response"]',
          'message-content'
        ]);
        return pairTurnsFromMessages(userEls, assistantEls);
      }
    },
    {
      id: "deepseek",
      name: "DeepSeek",
      badgeColor: "#4d6bfe",
      match: (host) => host.includes("deepseek.com"),
      getTurns() {
        const userEls = queryFirstNonEmpty([
          '.fbb737a4',
          '[data-testid="user-message"]',
          '.ds-message--user',
          'div[class*="user-message"]'
        ]);
        const assistantEls = queryFirstNonEmpty([
          '.ds-markdown',
          '[data-testid="assistant-message"]',
          '.ds-message--assistant',
          'div[class*="assistant-message"]'
        ]);
        return pairTurnsFromMessages(userEls, assistantEls);
      }
    },
    {
      id: "perplexity",
      name: "Perplexity",
      badgeColor: "#20b8cd",
      match: (host) => host.includes("perplexity.ai"),
      getTurns() {
        const userEls = queryFirstNonEmpty([
          'h1.group\\/query',
          'h1[class*="query"]',
          '[data-testid="query-text"]',
          'main h1'
        ]);
        const assistantEls = queryFirstNonEmpty([
          '.prose',
          '[data-testid="answer"]',
          'div[class*="markdown"]'
        ]);
        return pairTurnsFromMessages(userEls, assistantEls);
      }
    }
  ];

  function detectAdapter() {
    const host = window.location.hostname.toLowerCase();
    return ADAPTERS.find((a) => a.match(host)) || null;
  }

  window.__PROMPTMAP_ADAPTERS__ = {
    detectAdapter,
    cleanText
  };
})();
