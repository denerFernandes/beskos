/* Beskos service worker: receives Web Push and shows the notification even with every tab
   closed. Kept minimal on purpose — push, click, and the translated chat titles. */

// Activates immediately (without waiting for old tabs to close) and takes control — so
// registration.showNotification() is usable right after the first registration.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

// Translated titles handed over by the page (see src/webmail/swStrings.ts). Kept in Cache Storage
// because the worker can be stopped between pushes and would lose a global variable.
const I18N_CACHE = "beskos-sw-i18n";
const I18N_URL = "/__sw-i18n.json";

self.addEventListener("message", (event) => {
  const d = event.data;
  if (!d || d.type !== "chat-i18n" || !d.strings) return;
  event.waitUntil(caches.open(I18N_CACHE).then((c) =>
    c.put(I18N_URL, new Response(JSON.stringify(d.strings), { headers: { "Content-Type": "application/json" } }))));
});

async function strings() {
  try {
    const c = await caches.open(I18N_CACHE);
    const r = await c.match(I18N_URL);
    return r ? await r.json() : null;
  } catch { return null; }
}

// The default channel's stored name; the page hands over its translation as `general`.
const GENERAL_CHANNEL = "General";

// Title in the user's language from the payload's structured fields; the server's title otherwise.
// A payload without a channel name (a DM) uses the DM title; a reminder has no sender.
async function chatTitle(data) {
  const s = await strings();
  if (!s || !data.kind) return data.title || "Beskos";
  const channel = data.channel_name === GENERAL_CHANNEL && s.general ? s.general : (data.channel_name || "");
  let tpl = s[data.kind];
  if (tpl && tpl.includes("{channel}") && !channel) tpl = s.dm;
  if (!tpl || (tpl.includes("{sender}") && !data.sender_name)) return data.title || "Beskos";
  return tpl.split("{sender}").join(data.sender_name || "").split("{channel}").join(channel);
}

function chatLink(data) {
  if (!data.channel_id) return data.link || "/mail";
  const base = "/mail/chat/" + encodeURIComponent(data.channel_id);
  return data.message_id ? base + "?m=" + encodeURIComponent(data.message_id) : base;
}

// A focused window already showing that conversation: the user sees the message arrive there.
async function conversationInFocus(channelId) {
  if (!channelId) return false;
  const path = "/mail/chat/" + channelId;
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return all.some((c) => {
    if (!c.focused) return false;
    try { return new URL(c.url).pathname === path; } catch { return false; }
  });
}

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  event.waitUntil((async () => {
    if (await conversationInFocus(data.channel_id)) return;
    const link = chatLink(data);
    const title = data.channel_id ? await chatTitle(data) : (data.title || "Beskos");
    await self.registration.showNotification(title, {
      body: data.body || "",
      icon: "/favicon.svg",
      badge: "/favicon.svg",
      // One notification per conversation (the open page uses the same tag), else per link.
      tag: data.channel_id ? "chat:" + data.channel_id : (data.kind || "mailin") + ":" + (data.link || ""),
      data: { link },
    });
  })());
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || "/mail";
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Is a Beskos tab already open? Focus it and tell it to navigate, instead of opening another.
    for (const c of all) {
      if (c.url.includes(self.location.origin)) {
        await c.focus();
        c.postMessage({ type: "notif-click", link });
        return;
      }
    }
    await self.clients.openWindow(link);
  })());
});
