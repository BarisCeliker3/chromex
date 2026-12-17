(() => {
  "use strict";

  const status = document.getElementById("status");
  const statusTitle = document.getElementById("statusTitle");
  const statusText = document.getElementById("statusText");
  const count = document.getElementById("count");
  const toggleButton = document.getElementById("toggle");
  const toggleText = document.getElementById("toggleText");
  const themeSelect = document.getElementById("theme");

  let activeTabId = null;
  let pageStatus = null;

  function showStatus(title, text, { error = false, connected = false } = {}) {
    statusTitle.textContent = title;
    statusText.textContent = text;
    status.classList.toggle("error", error);
    status.classList.toggle("connected", connected);
  }

  function sendToActiveTab(message) {
    return new Promise((resolve, reject) => {
      if (activeTabId === null) {
        reject(new Error("No active browser tab."));
        return;
      }

      chrome.tabs.sendMessage(activeTabId, message, (response) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message));
          return;
        }
        resolve(response);
      });
    });
  }

  function updateToggle(isOpen) {
    toggleText.textContent = isOpen ? "Hide navigator" : "Show navigator";
    toggleButton.setAttribute("aria-pressed", String(isOpen));
    toggleButton.querySelector("svg").innerHTML = isOpen
      ? '<path d="M6 6h12v12H6z"/>'
      : '<path d="M8 5v14l11-7z"/>';
  }

  async function initialize() {
    try {
      const settings = await chrome.storage.local.get("promptmap_settings");
      const savedTheme = settings.promptmap_settings?.theme;
      if (["auto", "light", "dark"].includes(savedTheme)) {
        themeSelect.value = savedTheme;
      }

      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || typeof tab.id !== "number") {
        showStatus("No active tab", "Open a supported AI chat page to use PromptMap.", { error: true });
        return;
      }
      activeTabId = tab.id;

      try {
        pageStatus = await sendToActiveTab({ type: "PROMPTMAP_STATUS" });
      } catch (_) {
        showStatus(
          "Not a supported chat page",
          "Open a conversation on ChatGPT, Claude, Gemini, DeepSeek or Perplexity."
        );
        return;
      }

      if (!pageStatus?.ok) {
        showStatus("PromptMap is not ready", "Reload the AI chat page and try again.", { error: true });
        return;
      }

      showStatus(
        `${pageStatus.platform} detected`,
        "Navigator is ready on this conversation.",
        { connected: true }
      );
      count.textContent = `${pageStatus.promptCount} ${pageStatus.promptCount === 1 ? "prompt" : "prompts"} found`;
      count.hidden = false;
      toggleButton.disabled = false;
      updateToggle(pageStatus.isOpen);
    } catch (error) {
      console.error("PromptMap popup failed to initialize:", error);
      showStatus("Could not load PromptMap", "Close and reopen the popup, then try again.", { error: true });
    }
  }

  toggleButton.addEventListener("click", async () => {
    if (!pageStatus) return;
    toggleButton.disabled = true;
    try {
      const response = await sendToActiveTab({
        type: "PROMPTMAP_TOGGLE",
        isOpen: !pageStatus.isOpen
      });
      if (!response?.ok) throw new Error("The page did not confirm the change.");
      pageStatus.isOpen = response.isOpen;
      updateToggle(pageStatus.isOpen);
    } catch (error) {
      console.error("PromptMap could not toggle the navigator:", error);
      showStatus("Could not update the page", "Reload the AI chat page and try again.", { error: true });
    } finally {
      toggleButton.disabled = false;
    }
  });

  themeSelect.addEventListener("change", async () => {
    const theme = themeSelect.value;
    try {
      const settings = await chrome.storage.local.get("promptmap_settings");
      await chrome.storage.local.set({
        promptmap_settings: {
          ...(settings.promptmap_settings || {}),
          theme
        }
      });

      if (activeTabId !== null && pageStatus) {
        await sendToActiveTab({ type: "PROMPTMAP_SET_THEME", theme });
      }
    } catch (error) {
      console.error("PromptMap could not save appearance settings:", error);
      showStatus("Could not save appearance", "Try changing the setting again.", { error: true });
    }
  });

  initialize();
})();
