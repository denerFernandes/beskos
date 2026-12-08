import { apiBase, getSessionToken } from "../apiBase";

export interface ChatSocketEvent { type: string; channel_id: string; payload: Record<string, unknown> }

// "connecting": no connection has been open yet. "reconnecting": a connection was open and dropped.
export type ChatSocketStatus = "connecting" | "open" | "reconnecting";

// Chat WebSocket URL. On the web it uses the same origin (same-origin proxy). In the native app
// (Tauri) the origin is tauri://localhost — no backend there — so it derives the host/protocol
// from API_BASE instead. A WebSocket cannot send an Authorization header, so the session token
// travels in the query string (?access_token=); the backend only accepts it on this route (see
// requireWebmailSession).
function chatWsUrl(): string {
  const base = apiBase() || location.origin; // apiBase() empty on the web
  const u = new URL(base);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = "/api/chat/ws";
  const t = getSessionToken();
  if (t) u.searchParams.set("access_token", t);
  return u.toString();
}

const MIN_RETRY = 1000;
const MAX_RETRY = 15000;
// Grace period before closing the connection once the last subscriber leaves: a view switch
// unmounts one subscriber and mounts the next, and the socket should survive that.
const IDLE_CLOSE_MS = 3000;

const listeners = new Set<(ev: ChatSocketEvent) => void>();
const statusListeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();

let sock: WebSocket | null = null;
let status: ChatSocketStatus = "connecting";
let everOpen = false;
let running = false;
let retry = MIN_RETRY;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function setStatus(next: ChatSocketStatus) {
  if (next === status) return;
  status = next;
  statusListeners.forEach((fn) => fn());
}

function scheduleRetry() {
  if (!running || retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = undefined; connect(); }, retry);
  retry = Math.min(retry * 2, MAX_RETRY);
}

function connect() {
  if (!running || sock) return;
  // new WebSocket can throw synchronously (invalid URL or CSP block). Isolating it keeps an error
  // here from taking down the whole app (blank screen in Tauri).
  let s: WebSocket;
  try { s = new WebSocket(chatWsUrl()); } catch { scheduleRetry(); return; }
  sock = s;
  s.onopen = () => {
    retry = MIN_RETRY;
    const wasDown = everOpen;
    everOpen = true;
    setStatus("open");
    // Events published while the connection was down are lost: subscribers refetch instead.
    if (wasDown) reconnectListeners.forEach((fn) => fn());
  };
  s.onmessage = (e) => {
    let ev: ChatSocketEvent;
    try { ev = JSON.parse(String(e.data)); } catch { return; } // invalid frame
    listeners.forEach((fn) => { try { fn(ev); } catch { /* one subscriber must not break the others */ } });
  };
  s.onerror = () => s.close();
  s.onclose = () => {
    if (sock !== s) return;
    sock = null;
    if (!running) return;
    setStatus(everOpen ? "reconnecting" : "connecting");
    scheduleRetry();
  };
}

// The browser reports the network back: try at once instead of waiting for the backoff.
function onOnline() {
  if (!running || sock) return;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = undefined; }
  retry = MIN_RETRY;
  connect();
}

function start() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
  if (running) return;
  running = true;
  if (typeof window !== "undefined") window.addEventListener("online", onOnline);
  connect();
}

function stop() {
  running = false;
  if (typeof window !== "undefined") window.removeEventListener("online", onOnline);
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = undefined; }
  const s = sock;
  sock = null;
  s?.close();
  everOpen = false;
  retry = MIN_RETRY;
  setStatus("connecting");
}

// Adds a listener to the one shared connection, opening it on the first subscriber.
export function subscribeChatSocket(fn: (ev: ChatSocketEvent) => void): () => void {
  listeners.add(fn);
  start();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && !idleTimer) {
      idleTimer = setTimeout(() => { idleTimer = undefined; if (listeners.size === 0) stop(); }, IDLE_CLOSE_MS);
    }
  };
}

export function subscribeChatSocketStatus(fn: () => void): () => void {
  statusListeners.add(fn);
  return () => { statusListeners.delete(fn); };
}

export function chatSocketStatus(): ChatSocketStatus { return status; }

// Called after a dropped connection is open again (not on the first connection).
export function onChatSocketReconnect(fn: () => void): () => void {
  reconnectListeners.add(fn);
  return () => { reconnectListeners.delete(fn); };
}

export function sendChatTyping(channelId: string): void {
  const s = sock;
  if (s && s.readyState === WebSocket.OPEN) s.send(JSON.stringify({ type: "typing", channel_id: channelId }));
}
