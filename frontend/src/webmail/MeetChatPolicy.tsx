import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { RoomEvent, type Participant } from "livekit-client";

// The host's "allow chat" switch reaches each participant as metadata only the server sets (in the
// token, then live when the host changes it). The data channel itself stays open, since the
// presentation travels on it too, so the chat UI is hidden on the client.

/** chatAllowed reads the chat flag from participant metadata; null when the metadata has none. */
export function chatAllowed(metadata?: string): boolean | null {
  if (!metadata) return null;
  try {
    const v = JSON.parse(metadata) as { chat?: unknown };
    return typeof v.chat === "boolean" ? v.chat : null;
  } catch {
    return null;
  }
}

/** ChatPolicy reports the local participant's chat flag on connect and whenever the host changes it. */
export function ChatPolicy({ onChange }: { onChange: (allowed: boolean) => void }) {
  const room = useRoomContext();
  useEffect(() => {
    const read = () => {
      const v = chatAllowed(room.localParticipant.metadata);
      if (v !== null) onChange(v);
    };
    const onMeta = (_prev: string | undefined, p: Participant) => { if (p.isLocal) read(); };
    read();
    room.on(RoomEvent.Connected, read);
    room.on(RoomEvent.ParticipantMetadataChanged, onMeta);
    return () => { room.off(RoomEvent.Connected, read); room.off(RoomEvent.ParticipantMetadataChanged, onMeta); };
  }, [room, onChange]);
  return null;
}
