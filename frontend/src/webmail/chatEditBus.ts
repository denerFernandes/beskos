// Tiny pub/sub that asks a message row to open its edit box (ArrowUp in an empty composer).
type Listener = (messageId: string) => void;
const listeners = new Set<Listener>();

export function emitEditRequest(messageId: string): void {
  listeners.forEach((l) => l(messageId));
}

export function onEditRequest(cb: Listener): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}
