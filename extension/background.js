// Keeps one connection to the local helper and relays requests from note tabs
// and the popup. File changes reported by the helper are broadcast to every
// extension page so open notes can reload.
//
// Runs as Firefox's background page and as Chromium's (Cra's) service worker.

if (typeof importScripts === "function") importScripts("compat.js");
const CHROMIUM = !!globalThis.__zenNotesChromium;

const HOST = "zen_notes";
const NOTE_PAGE = browser.runtime.getURL("note.html");

let port = null;
let nextId = 1;
const pending = new Map();

function connect() {
  port = browser.runtime.connectNative(HOST);
  port.onMessage.addListener((msg) => {
    if (msg.event) {
      browser.runtime.sendMessage({ type: "event", ...msg }).catch(() => {});
      return;
    }
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    msg.ok ? waiter.resolve(msg.result) : waiter.reject(new Error(msg.error));
  });
  port.onDisconnect.addListener((p) => {
    const reason = p.error?.message || "Helper stopped";
    for (const waiter of pending.values()) {
      waiter.reject(new Error(`${reason}. Is the Zen Notes helper installed?`));
    }
    pending.clear();
    port = null;
  });
}

function call(cmd, args = {}) {
  if (!port) connect();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    port.postMessage({ id, cmd, ...args });
  });
}

async function openNote(noteId, { newTab = true } = {}) {
  const url = `${NOTE_PAGE}?id=${encodeURIComponent(noteId)}`;
  const tabs = await browser.tabs.query({});
  const existing = tabs.find(
    (t) => t.url?.startsWith(NOTE_PAGE) && new URL(t.url).searchParams.get("id") === noteId
  );
  if (existing) {
    await browser.tabs.update(existing.id, { active: true });
    await browser.windows.update(existing.windowId, { focused: true });
    return existing;
  }
  if (!newTab) {
    const [active] = await browser.tabs.query({ active: true, currentWindow: true });
    return browser.tabs.update(active.id, { url });
  }
  return browser.tabs.create({ url });
}

async function openLibrary() {
  const url = browser.runtime.getURL("library.html");
  const tabs = await browser.tabs.query({});
  const existing = tabs.find((t) => t.url?.startsWith(url));
  if (existing) {
    await browser.tabs.update(existing.id, { active: true });
    return browser.windows.update(existing.windowId, { focused: true });
  }
  return browser.tabs.create({ url });
}

async function newNote(source) {
  const note = await call("create", { title: "Untitled", source });
  return openNote(note.id);
}

// --- Link previews: title, description, image and icon for a pasted link.

const previews = new Map();

function fetchPreview(url) {
  if (!previews.has(url)) {
    const loading = loadPreview(url);
    loading.catch(() => previews.delete(url));
    previews.set(url, loading);
  }
  return previews.get(url);
}

async function loadPreview(url) {
  const key = `preview:${url}`;
  const stored = (await browser.storage.local.get(key))[key];
  if (stored && Date.now() - stored.at < 7 * 86400e3) return stored;

  let preview;
  if (/^https?:\/\/((www|m)\.)?(youtube\.com|youtu\.be)\//.test(url)) {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    const data = await res.json();
    preview = { title: data.title, site: data.author_name ? `YouTube · ${data.author_name}` : "YouTube", image: data.thumbnail_url };
  } else {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 8000);
    const res = await fetch(url, { signal: controller.signal, credentials: "omit" });
    if (!(res.headers.get("content-type") || "").includes("html")) throw new Error("Not a web page");
    const doc = parseHead(await res.text());
    const meta = (...names) => {
      for (const name of names) {
        const value = doc.meta(name);
        if (value) return value.trim();
      }
      return "";
    };
    const abs = (href) => { try { return href ? new URL(href, res.url).href : ""; } catch { return ""; } };
    const icon = doc.icon();
    preview = {
      title: meta("og:title", "twitter:title") || doc.title() || new URL(url).hostname,
      description: meta("og:description", "twitter:description", "description").slice(0, 300),
      image: abs(meta("og:image", "twitter:image")),
      icon: abs(icon) || new URL("/favicon.ico", res.url).href,
      site: meta("og:site_name") || new URL(res.url).hostname.replace(/^www\./, ""),
    };
  }
  preview.at = Date.now();
  await browser.storage.local.set({ [key]: preview });
  return preview;
}

// The <head> bits a preview needs. A service worker has no DOMParser, so
// Chromium reads the tags with patterns instead.
function parseHead(html) {
  if (typeof DOMParser === "function") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return {
      meta: (name) => doc.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.content || "",
      title: () => doc.title.trim(),
      icon: () => doc.querySelector('link[rel~="icon"]')?.getAttribute("href"),
    };
  }
  const head = html.slice(0, 200000);
  const decode = (s) =>
    s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|#39);/gi, (m, e) => {
      const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
      if (named) return named;
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    });
  const attrs = (tag) => {
    const out = {};
    for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
      out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? "");
    }
    return out;
  };
  const tags = (name) => [...head.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => attrs(m[0]));
  const metas = tags("meta");
  const links = tags("link");
  return {
    meta: (name) => metas.find((a) => a.property === name || a.name === name)?.content || "",
    title: () => decode(head.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || "").trim(),
    icon: () => links.find((a) => (a.rel || "").toLowerCase().split(/\s+/).includes("icon"))?.href,
  };
}

browser.runtime.onMessage.addListener((msg) => {
  switch (msg.type) {
    case "preview":
      return fetchPreview(msg.url);
    case "call":
      return call(msg.cmd, msg.args);
    case "open":
      return openNote(msg.noteId, msg.options).then(() => true);
    case "new":
      return newNote(msg.source).then(() => true);
    case "library":
      return openLibrary().then(() => true);
  }
});

browser.commands.onCommand.addListener((command) => {
  if (command === "new-note") newNote();
  if (command === "open-library") openLibrary();
});

function createMenus() {
  browser.menus.create({
    id: "new-note-from-page",
    title: "New note about this page",
    contexts: CHROMIUM ? ["page"] : ["page", "tab"],
  });
}

browser.menus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "new-note-from-page") newNote(tab?.url || info.pageUrl);
});

// Content scripts only load into tabs opened after the extension starts, so
// after an install or reload ⌘/ would do nothing in tabs that were already open.
function injectShortcut() {
  browser.tabs.query({}).then((tabs) => {
    for (const tab of tabs) {
      if (!/^(https?|file):/.test(tab.url || "")) continue;
      const done = CHROMIUM
        ? browser.scripting.executeScript({ target: { tabId: tab.id }, files: ["compat.js", "shortcut.js"] })
        : browser.tabs.executeScript(tab.id, { file: "shortcut.js" });
      done.catch(() => {});
    }
  });
}

// A service worker starts many times a session, but its menus and scripts
// outlive it, so Chromium sets them up once per install or update.
if (CHROMIUM) {
  browser.runtime.onInstalled.addListener(() => {
    browser.menus.removeAll(() => createMenus());
    injectShortcut();
  });
} else {
  createMenus();
  injectShortcut();
}
