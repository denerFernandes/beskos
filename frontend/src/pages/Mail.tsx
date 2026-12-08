import "../webmail/webmail.css";
import { Navigate, useParams, useSearchParams } from "react-router-dom";
import { useWebmail } from "../webmail/auth";
import { WebmailLogin } from "../webmail/WebmailLogin";
import { App } from "../webmail/App";
import { MeetingLinkRedirect } from "./MeetingLinkRedirect";

// Route /mail: the end user's email app. Login validates against Stalwart (JMAP) and also opens
// a session with our own API (AI/Kanban/calendar).
export function MailPage() {
  const { session } = useWebmail();
  const { view, sub, sub2 } = useParams<{ view: string; sub: string; sub2: string }>();
  const [params] = useSearchParams();
  if (session) return <App session={session} />;
  // ?signin=1: a member chose to sign in from the guest page; show the form, keep the address.
  if (params.has("signin")) return <WebmailLogin />;
  // /mail/meet/<room> is the URL a member sees while in a call, so it is what gets shared. For
  // someone without a session it is the meeting's guest link, not a reason to ask for a login.
  if (view === "meet" && sub === "m" && sub2) return <MeetingLinkRedirect id={sub2} />;
  if (view === "meet" && sub && sub !== "m") return <Navigate to={`/j/${encodeURIComponent(sub)}`} replace />;
  return <WebmailLogin />;
}
