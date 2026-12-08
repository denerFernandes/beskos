import type { TFunction } from "i18next";

// The service worker has no i18next. The page hands it the few notification titles it needs, in
// the user's language; the worker keeps them in Cache Storage (it can be stopped and restarted at
// any time, so a global variable would not last) and falls back to the server's title without them.
// Placeholders: {sender}, {channel}. `general` is not a title: it translates the default channel name.

export const SW_STRINGS_MESSAGE = "chat-i18n";

export function serviceWorkerStrings(t: TFunction): Record<string, string> {
  const v = { sender: "{sender}", channel: "{channel}", interpolation: { escapeValue: false } };
  return {
    dm: t("chat.live.pushDM", v),
    mention: t("chat.live.pushMention", v),
    channel_mention: t("chat.live.pushChannelMention", v),
    message: t("chat.live.pushMessage", v),
    reminder: t("chat.live.pushReminder", v),
    general: t("chat.generalName"), // the default channel, stored as "General"
  };
}

export function syncServiceWorkerStrings(t: TFunction, lang: string): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const strings = serviceWorkerStrings(t);
  // `ready` only resolves once a worker is active; without one there is no push to translate.
  void navigator.serviceWorker.ready
    .then((reg) => reg.active?.postMessage({ type: SW_STRINGS_MESSAGE, lang, strings }))
    .catch(() => { /* no worker: the server's title is used */ });
}
