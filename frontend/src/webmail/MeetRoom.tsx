import { useState, useRef, useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { LiveKitRoom, VideoConference, PreJoin, useRoomContext, type LocalUserChoices } from "@livekit/components-react";
import { RoomEvent } from "livekit-client";
import "@livekit/components-styles";
import { playSound } from "./sounds";
import { MeetEffects } from "./MeetEffects";
import { MeetReactions } from "./MeetReactions";
import { PresentationLayer } from "./MeetPresentation";
import { ControlBarSlot } from "./MeetBarSlot";
import { NotesPanel } from "./MeetNotes";
import { RecordButton } from "./MeetRecordButton";
import { HostPanel } from "./MeetHostPanel";
import { HostLobby } from "./MeetHostLobby";
import { BreakoutBar } from "./MeetBreakouts";
import { ChatPolicy } from "./MeetChatPolicy";
import { useUserSettings } from "./useSettings";
import { type MeetSession, type BreakoutSession } from "./backend";
import { toast } from "./toast";
import { openInWindow } from "./nativeWindow";
import { isTauri, onTauriEvent } from "./tauriNotify";
import { publicUrl } from "../apiBase";
import i18n from "../i18n";
import { IcLink, IcGear, IcX, IcPencilBox } from "../panel/icons";

// openRoom opens the room in a dedicated window (/room/:room). The name/label is per room, so clicking
// again focuses the existing window instead of opening another one. On the web it uses window.open; on the
// native app (Tauri) window.open doesn't create a window — the native WebviewWindow API is needed.
export function openRoom(room: string, audio = false) {
  const path = `/room/${encodeURIComponent(room)}${audio ? "?audio=1" : ""}`;
  if (openInWindow(`room-${room}`, path, i18n.t("meet.windowTitle"))) return; // native app: dedicated window
  const w = Math.min(1280, screen.availWidth), h = Math.min(800, screen.availHeight);
  const feats = `popup=yes,width=${w},height=${h},left=${Math.max(0, (screen.availWidth - w) / 2)},top=${Math.max(0, (screen.availHeight - h) / 2)}`;
  const win = window.open(path, `mailin-room-${room}`, feats);
  win?.focus();
}

type Panel = "notes" | "host" | null;

// The call (dedicated window /room/:room). Layout follows the Meet pattern: media controls stay
// in the LiveKit bar (bottom-center) and our buttons in a bottom-right bar; the panels
// open anchored to the right side, one at a time (so nothing else overlaps).
export function MeetRoom({ session, audioOnly, onLeave }: {
  session: MeetSession; audioOnly?: boolean; onLeave: () => void;
}) {
  const { t } = useTranslation();
  const settings = useUserSettings(); // mic/camera defaults (settings.meet)
  const [panel, setPanel] = useState<Panel>(null);
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const isHost = !!session.is_host && !!session.meeting_id;
  // Chat turned off by the host: hides the LiveKit chat UI for non-hosts (the data channel stays
  // open for presentation/laser — the permission is never cut). Starts from the join response and
  // follows the host's changes through the participant metadata (ChatPolicy).
  const [chatOn, setChatOn] = useState(session.controls?.allow_chat !== false);
  const chatOff = !chatOn && !isHost;

  // Pre-join: camera/microphone setup screen before connecting. The user picks the
  // devices, sees the preview and the mic level, and only joins upon confirming (Meet pattern). While
  // `choices` is null, we don't connect to the room — no media sent until "Join".
  const [choices, setChoices] = useState<LocalUserChoices | null>(null);

  // Breakout: when `bk` is set, we connect to the breakout room instead of the main one (same
  // meeting, different LiveKit room). Switching rooms remounts the LiveKitRoom (via key); the
  // `switching` guard prevents the remount's onDisconnected from closing the window.
  const [bk, setBk] = useState<BreakoutSession | null>(null);
  const switching = useRef(false);
  const enterBreakout = useCallback((b: BreakoutSession) => { switching.current = true; setBk(b); }, []);
  const returnToMain = useCallback(() => { switching.current = true; setBk(null); }, []);
  const active = bk ?? { url: session.url, token: session.token, room: session.room };

  if (!choices) {
    return (
      <div className="meet-prejoin" data-lk-theme="default">
        <PreJoin
          defaults={{
            username: session.name ?? "",
            // Respects "join with camera/mic off" from Settings (settings.meet).
            videoEnabled: !audioOnly && settings.meet?.camOff !== true,
            audioEnabled: settings.meet?.enterMuted !== true,
          }}
          camLabel={t("meet.prejoin.cam")}
          micLabel={t("meet.prejoin.mic")}
          userLabel={t("meet.prejoin.name")}
          joinLabel={t("meet.prejoin.join")}
          onSubmit={setChoices}
          persistUserChoices={false}
        />
      </div>
    );
  }

  return (
    <div className={"meet-call" + (chatOff ? " chat-off" : "")}>
      <LiveKitRoom key={active.room} serverUrl={active.url} token={active.token} connect
        video={choices.videoEnabled} audio={choices.audioEnabled}
        options={{
          videoCaptureDefaults: { deviceId: choices.videoDeviceId || undefined },
          audioCaptureDefaults: { deviceId: choices.audioDeviceId || undefined },
        }}
        onDisconnected={() => { if (switching.current) { switching.current = false; return; } onLeave(); }}
        data-lk-theme="default" style={{ height: "100%" }}>
        <VideoConference />
        <ChatPolicy onChange={setChatOn} />
        <LeaveOnWindowClose />
        <RoomSounds />

        {/* Breakout bar (top): join your room / return to main; disappears when there are no rooms. */}
        {session.meeting_id && session.identity && (
          <BreakoutBar meetingId={session.meeting_id} myId={session.identity} inBreakout={bk}
            onJoin={enterBreakout} onReturn={returnToMain} />
        )}

        {/* Entry requests: card in the top-left corner, away from the panels. */}
        {isHost && <HostLobby meetingId={session.meeting_id!} />}

        {/* Our buttons go INSIDE the LiveKit bar: one row, one style. */}
        <ControlBarSlot>
          <MeetEffects />
          {session.meeting_id && (
            <ActionBtn label={t("meet.notes")} on={panel === "notes"} onClick={() => toggle("notes")}>
              <IcPencilBox size={19} />
            </ActionBtn>
          )}
          {isHost && (
            <ActionBtn label={t("meet.hostControls")} on={panel === "host"} onClick={() => toggle("host")}>
              <IcGear size={19} />
            </ActionBtn>
          )}
          <MeetReactions />
          <PresentationLayer room={session.room} />
          <PipButton />
          {/* Recording is the owner's (the server refuses anyone else). */}
          {session.is_owner && <RecordButton room={session.room} recording={session.recording ?? false} />}
          <CopyLinkButton room={session.room} />
        </ControlBarSlot>

        {panel && (
          <aside className="meet-side">
            <header>
              <b>{panel === "notes" ? t("meet.notes") : t("meet.hostControls")}</b>
              <div className="grow" />
              <button className="ib" title={t("common.close")} onClick={() => setPanel(null)}><IcX size={15} /></button>
            </header>
            <div className="ms-body">
              {panel === "notes" && session.meeting_id && <NotesPanel meetingId={session.meeting_id} title={session.title || session.room} isHost={session.is_host} />}
              {panel === "host" && isHost && (
                <HostPanel meetingId={session.meeting_id!} myId={session.identity ?? ""} initial={session.controls} initialAccess={session.access ?? "public"} isOwner={!!session.is_owner} />
              )}
            </div>
          </aside>
        )}
      </LiveKitRoom>
    </div>
  );
}

// Closing the window = leaving the meeting. On the desktop app neither path ran React's cleanup,
// and the person stayed in the room with a frozen camera for everyone else:
//
//  (a) MAIN window: closing doesn't close the app — hides it in the tray and the webview stays alive. The
//      native side notifies ("window-hidden").
//  (b) The room's DEDICATED window (that's how Meet opens on desktop, see openRoom): closing it destroys
//      the webview abruptly, with no goodbye to the server. We hold the close, leave the room, and only then
//      destroy the window — with a time cap, so it never traps the user's window.
//
// In both cases onDisconnected handles the rest (closes the view and ends the presentation).
function LeaveOnWindowClose() {
  const room = useRoomContext();
  useEffect(() => {
    const offHidden = onTauriEvent("window-hidden", () => { void room.disconnect(); });
    let offClose: (() => void) | null = null;
    let gone = false;
    if (isTauri()) {
      void (async () => {
        try {
          const { getCurrentWindow } = await import("@tauri-apps/api/window");
          const win = getCurrentWindow();
          if (win.label === "main") return; // main is case (a)
          // Registering an onCloseRequested makes Tauri hold the native close and pass the decision to
          // JS: the API itself destroys the window when this handler finishes without preventDefault.
          // So, no preventDefault here — we only delay the close for the time it takes to leave the room (with a
          // cap, so it never traps the window) and let the API close it. This requires
          // `core:window:allow-destroy` in the capabilities; without it the close was denied and the window
          // stayed stuck (no click would close it).
          const un = await win.onCloseRequested(async () => {
            await Promise.race([room.disconnect().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
          });
          if (gone) un(); else offClose = un;
        } catch { /* API unavailable: only path (a) remains */ }
      })();
    }
    return () => { offHidden(); gone = true; offClose?.(); };
  }, [room]);
  return null;
}

// Room sounds: onJoined, and someone joined.
//
// WHY VIA ROOM EVENTS and not <LiveKitRoom>'s onConnected: switching to a breakout and back
// remounts the room, and onConnected would fire the join sound again on every hop. The room's
// Connected event is the same in both cases, but here we have somewhere to store that it already played.
//
// The one for others joining plays once PER PERSON. Does someone arriving at an ongoing meeting get the
// ParticipantConnected event for people already there? No — that event is only for whoever arrives AFTER us,
// which is exactly what we want to announce.
function RoomSounds() {
  const room = useRoomContext();
  // Entering plays ONCE. There are two ways to learn we are in -- being connected already when this
  // mounts, and the Connected event -- and both fire in the ordinary case, which chimed twice.
  const announced = useRef(false);
  useEffect(() => {
    const onJoined = () => {
      if (announced.current) return;
      announced.current = true;
      playSound("meetJoin");
    };
    const onPeerJoined = () => playSound("meetPeer");
    // Already connected when this mounts (the ordinary case: LiveKitRoom connects before its
    // children mount). Without this the join sound would never play, the event having passed.
    if (room.state === "connected") onJoined();
    room.on(RoomEvent.Connected, onJoined);
    room.on(RoomEvent.ParticipantConnected, onPeerJoined);
    return () => { room.off(RoomEvent.Connected, onJoined); room.off(RoomEvent.ParticipantConnected, onPeerJoined); };
  }, [room]);
  return null;
}

// Round button in the action bar (same visual language as LiveKit's controls).
function ActionBtn({ label, on, onClick, danger, children }: {
  label: string; on?: boolean; onClick: () => void; danger?: boolean; children: React.ReactNode;
}) {
  return (
    <button className={"meet-abtn" + (on ? " on" : "") + (danger ? " danger" : "")} title={label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

// Picture-in-Picture: pops the focused video (screen share or speaker) into a floating OS
// window, to follow the meeting while switching tabs/apps. Feature-detected: disappears where the browser doesn't support it
// (e.g. iOS's WKWebView). Picks the largest <video> playing inside the LiveKit stage.
function PipButton() {
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  const supported = typeof document !== "undefined" && (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled;
  if (!supported) return null;

  const pickVideo = (): HTMLVideoElement | null => {
    const vids = Array.from(document.querySelectorAll<HTMLVideoElement>(".lk-room-container video, .meet-room video"))
      .filter((v) => v.readyState >= 2 && v.videoWidth > 0 && !v.disablePictureInPicture);
    // Largest visible area ≈ stage/share; with no candidates, null (the click becomes a no-op).
    return vids.sort((a, b) => b.videoWidth * b.videoHeight - a.videoWidth * a.videoHeight)[0] ?? null;
  };

  const toggle = async () => {
    try {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); setOn(false); return; }
      const v = pickVideo();
      if (!v) { toast(t("meet.pipNoVideo")); return; }
      v.addEventListener("leavepictureinpicture", () => setOn(false), { once: true });
      await v.requestPictureInPicture();
      setOn(true);
    } catch { toast(t("meet.pipFailed")); }
  };

  return (
    <button className={"meet-abtn" + (on ? " on" : "")} title={on ? t("meet.pipExit") : t("meet.pip")}
      aria-label={on ? t("meet.pipExit") : t("meet.pip")} onClick={() => void toggle()}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="4" width="20" height="16" rx="2" />
        <rect x="12" y="12" width="8" height="6" rx="1" fill="currentColor" stroke="none" />
      </svg>
    </button>
  );
}

// Copy the room's public link (for external guests).
function CopyLinkButton({ room }: { room: string }) {
  const { t } = useTranslation();
  const link = publicUrl(`/j/${room}`);
  return (
    <button className="meet-abtn" title={link} aria-label={t("meet.copyLink")}
      onClick={() => { navigator.clipboard?.writeText(link); toast(t("meet.linkCopied")); }}>
      <IcLink size={18} />
    </button>
  );
}

