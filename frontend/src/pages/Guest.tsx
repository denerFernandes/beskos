import "../webmail/webmail.css";
import { LanguageSelect } from "../webmail/LanguageSelect";
import "./guest.css";
import { useState, useEffect, useRef } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { LiveKitRoom, VideoConference } from "@livekit/components-react";
import { DisconnectReason } from "livekit-client";
import "@livekit/components-styles";
import { backend, type GuestBlock, type GuestJoin } from "../webmail/backend";
import { MeetEffects } from "../webmail/MeetEffects";
import { PresentationLayer } from "../webmail/MeetPresentation";
import { ChatPolicy } from "../webmail/MeetChatPolicy";
import { applyBrandColor } from "../webmail/branding";
import { ToastHost, toast } from "../webmail/toast";
import { IcVideo } from "../panel/icons";
import { useBrandingCapability } from "../useEdition";

// Public meeting entry page (external guest, no login). A public room joins right away; an
// approval room waits for the host to admit them. Wears the organization's branding, detects the
// browser's language (i18next LanguageDetector) and lets it be switched; signs with "Powered by
// Beskos" unless the instance has the Pro branding capability.
// Reasons to wait that clear on their own, so the page keeps retrying the join.
type RetryBlock = "waiting_host" | "full";

export function GuestPage() {
  const { t, i18n } = useTranslation();
  const { room } = useParams<{ room: string }>();
  const [name, setName] = useState("");
  const [session, setSession] = useState<GuestJoin | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null); // lobby_id
  const [denied, setDenied] = useState(false);
  // The lobby request waited too long without an answer: the guest may ask again.
  const [expired, setExpired] = useState(false);
  // Kept out for good: the meeting was canceled, the host locked the room to new entries, or a
  // host removed this guest.
  const [blocked, setBlocked] = useState<Exclude<GuestBlock, RetryBlock> | null>(null);
  // "Host joins first" with no host yet, or the room is full: retries the join, as members do.
  const [retry, setRetry] = useState<RetryBlock | null>(null);
  const [limit, setLimit] = useState(0);
  const [busy, setBusy] = useState(false);
  // The identity this page was last given. Sent back on the next join, so a guest a host removed
  // stays out while this page is open (a reload starts over: a guest has nothing else to recognize).
  const identity = useRef("");
  const [chatOn, setChatOn] = useState(true);
  // Arrived from a meeting sheet link (/mail/meet/m/<id>): a member who signs in goes back to it.
  const meetingID = useSearchParams()[0].get("m");
  const signInHref = meetingID ? `/mail/meet/m/${encodeURIComponent(meetingID)}?signin=1` : "/mail";

  const info = useQuery({ queryKey: ["public-meet", room], queryFn: () => backend.publicMeetInfo(room!), retry: false, enabled: !!room });
  const branded = useBrandingCapability(); // Pro: no "Powered by" signature
  // Organization brand (color) applied to the page; reverts to the default on exit.
  useEffect(() => { if (info.data?.brand?.color) applyBrandColor(info.data.brand.color); return () => applyBrandColor(""); }, [info.data?.brand?.color]);

  function enter(r: GuestJoin) {
    if (r.identity) identity.current = r.identity;
    setChatOn(r.controls?.allow_chat !== false);
    setSession(r);
  }

  function applyJoin(r: GuestJoin) {
    setRetry(r.mode === "waiting_host" || r.mode === "full" ? r.mode : null);
    if (r.mode === "full") setLimit(r.limit ?? 0);
    if (r.mode === "joined") enter(r);
    else if (r.mode === "lobby" && r.lobby_id) { setExpired(false); setWaiting(r.lobby_id); }
    else if (r.mode === "locked" || r.mode === "canceled" || r.mode === "removed") setBlocked(r.mode);
  }

  async function join() {
    if (!name.trim() || !room) return;
    setBusy(true);
    try {
      applyJoin(await backend.publicMeetJoin(room, name.trim(), identity.current));
    } catch (e) { toast((e as Error).message); }
    setBusy(false);
  }

  // Waiting for the host or for a seat: tries the join again every 10 s. Guests behind one address
  // share the public rate limit, so the interval stays well under it.
  useEffect(() => {
    if (!retry || !room) return;
    const id = window.setInterval(() => {
      backend.publicMeetJoin(room, name.trim(), identity.current).then(applyJoin).catch(() => { /* keep trying */ });
    }, 10000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- name is frozen while waiting
  }, [retry, room]);

  // Waiting for approval: long-polls the lobby (the server holds each request while the knock is
  // pending) until admitted, denied or expired.
  useEffect(() => {
    if (!waiting) return;
    let stop = false;
    const loop = async () => {
      while (!stop) {
        let pause = 1000;
        try {
          const r = await backend.publicLobbyPoll(waiting);
          if (stop) return;
          if (r.status === "admitted" && r.token) { enter(r); setWaiting(null); return; }
          if (r.status === "denied") { setDenied(true); setWaiting(null); return; }
          if (r.status === "expired") { setExpired(true); setWaiting(null); return; }
          if (r.status === "locked" || r.status === "canceled" || r.status === "removed") { setBlocked(r.status); setWaiting(null); return; }
          // "waiting_host" / "full": admitted, but the room cannot take the guest yet.
          if (r.status === "waiting_host" || r.status === "full") { if (r.limit) setLimit(r.limit); pause = 8000; }
        } catch { pause = 8000; /* network or rate limit: keep trying, slower */ }
        await new Promise((res) => setTimeout(res, pause));
      }
    };
    void loop();
    return () => { stop = true; };
  }, [waiting]);

  // A host removing this guest ends the call with a reason; the page then stays on that state
  // instead of offering the join form again.
  const onDisconnected = (reason?: DisconnectReason) => {
    setSession(null);
    if (reason === DisconnectReason.PARTICIPANT_REMOVED) setBlocked("removed");
  };

  if (session?.token && session.url) {
    return (
      <div className="wm">
        <div className={"meet-call" + (chatOn ? "" : " chat-off")} style={{ position: "fixed", inset: 0 }}>
          <LiveKitRoom serverUrl={session.url} token={session.token} connect video audio
            onDisconnected={onDisconnected} data-lk-theme="default" style={{ height: "100%" }}>
            <VideoConference />
            <ChatPolicy onChange={setChatOn} />
            <MeetEffects />
            <PresentationLayer room={room!} viewerOnly />
          </LiveKitRoom>
        </div>
        <ToastHost />
      </div>
    );
  }

  const brand = info.data?.brand;
  const title = info.data?.title || t("meet.title");
  const canceled = blocked === "canceled" || info.data?.status === "canceled";
  return (
    <div className="wm">
      <div className="gp">
        <div className="gp-card">
          <LangSwitch />
          {brand?.logo
            ? <img className={"gp-logo" + (brand.logo_white_dark ? " white-dark" : "")} src={brand.logo} alt={info.data?.org || ""} />
            : <span className="gp-badge"><IcVideo size={26} /></span>}
          {info.data?.org && <div className="gp-org">{info.data.org}</div>}
          <h1 className="gp-title">{title}</h1>

          {denied ? (
            <p className="gp-msg">{t("meet.denied")}</p>
          ) : canceled ? (
            <p className="gp-msg">{t("meet.canceled")}</p>
          ) : blocked === "removed" ? (
            <p className="gp-msg">{t("meet.guestRemoved")}</p>
          ) : blocked === "locked" ? (
            <p className="gp-msg">{t("meet.lockedHint")}</p>
          ) : retry === "full" ? (
            <div className="gp-waiting">
              <span className="gp-spin" />
              <p className="gp-msg"><b>{t("meet.fullTitle")}</b></p>
              <p className="gp-msg">{t("meet.fullBody", { limit })}</p>
            </div>
          ) : retry === "waiting_host" ? (
            <div className="gp-waiting">
              <span className="gp-spin" />
              <p className="gp-msg"><b>{t("meet.waitingHostTitle")}</b></p>
              <p className="gp-msg">{t("meet.waitingHost", { title })}</p>
            </div>
          ) : waiting ? (
            <div className="gp-waiting">
              <span className="gp-spin" />
              <p className="gp-msg">{t("meet.waitingHost", { title })}</p>
            </div>
          ) : (
            <>
              <p className="gp-sub">{expired ? t("meet.knockExpired") : info.data?.access === "approval" ? t("meet.approvalHint") : t("meet.publicHint")}</p>
              <input className="gp-input" autoFocus value={name} placeholder={t("meet.yourName")}
                onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") join(); }} />
              <button className="gp-join" disabled={!name.trim() || busy} onClick={join}>
                {busy ? "…" : <><IcVideo size={17} /> {t("meet.enter")}</>}
              </button>
            </>
          )}
          {/* Members who land here from a shared room URL (/room or /mail/meet redirect here
              without a session) still have a way into their own account. */}
          {!waiting && !retry && !denied && <a className="gp-signin" href={signInHref}>{t("meet.memberSignIn")}</a>}
          {!branded && (
            <a className="gp-powered" href="https://beskos.com" target="_blank" rel="noreferrer">
              <Trans i18nKey="public.poweredBy" values={{ brand: "Beskos" }} components={{ b: <b /> }} />
            </a>
          )}
        </div>
      </div>
      <ToastHost />
    </div>
  );

  function LangSwitch() {
    return (
      <LanguageSelect className="gp-lang" value={i18n.resolvedLanguage ?? i18n.language}
        onChange={(lng) => void i18n.changeLanguage(lng)} />
    );
  }
}
