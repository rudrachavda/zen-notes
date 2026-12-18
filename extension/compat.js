// Lets the same code run in Firefox/Zen (promise-based `browser.*`) and in
// Chromium browsers such as Cra (`chrome.*`). Loaded before everything else:
// first <script> on each page, first content script, and imported by the
// service worker. In Firefox it does nothing.
(() => {
  if (globalThis.browser?.runtime?.getBrowserInfo) return; // Firefox
  const chrome = globalThis.chrome;
  if (!chrome?.runtime) return;

  // Chrome's onMessage can't answer with a promise, and sendResponse can't
  // carry an error, so answers travel wrapped and are unwrapped by sendMessage.
  const TAG = "__zenNotes";
  const sendMessage = (msg) =>
    chrome.runtime.sendMessage(msg).then((res) => {
      if (res && res[TAG]) {
        if (res.ok) return res.value;
        throw new Error(res.error);
      }
      return res;
    });
  const wrapped = new WeakMap();
  const onMessage = {
    addListener(fn) {
      const listener = (msg, sender, sendResponse) => {
        const result = fn(msg, sender);
        if (!result || typeof result.then !== "function") return;
        result.then(
          (value) => sendResponse({ [TAG]: 1, ok: true, value }),
          (e) => sendResponse({ [TAG]: 1, ok: false, error: String(e?.message || e) })
        );
        return true;
      };
      wrapped.set(fn, listener);
      chrome.runtime.onMessage.addListener(listener);
    },
    removeListener(fn) {
      const listener = wrapped.get(fn);
      if (listener) chrome.runtime.onMessage.removeListener(listener);
    },
  };
  const bind = (target, overrides) =>
    new Proxy(target, {
      get(t, key) {
        if (key in overrides) return overrides[key];
        const value = t[key];
        return typeof value === "function" ? value.bind(t) : value;
      },
    });
  const runtime = bind(chrome.runtime, { sendMessage, onMessage });
  const api = bind(chrome, { runtime, menus: chrome.contextMenus });
  Object.defineProperty(globalThis, "browser", { value: api, configurable: true, writable: true });
  globalThis.__zenNotesChromium = true;
})();
