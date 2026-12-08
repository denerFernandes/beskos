import { Navigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { backend } from "../webmail/backend";
import { WebmailLogin } from "../webmail/WebmailLogin";

// /mail/meet/m/<id> is the meeting sheet: the in-app notification target and the address the
// organizer sees with a scheduled meeting open, so it gets shared. Without a session it resolves to
// the meeting's guest page; the id rides along so the guest page's member sign-in returns here.
// An unknown id keeps the sign-in form, as before.
export function MeetingLinkRedirect({ id }: { id: string }) {
  const room = useQuery({ queryKey: ["public-meet-by-id", id], queryFn: () => backend.publicMeetByID(id), retry: false });
  if (room.data?.room) {
    return <Navigate to={`/j/${encodeURIComponent(room.data.room)}?m=${encodeURIComponent(id)}`} replace />;
  }
  if (room.isError) return <WebmailLogin />;
  return <div className="wm" />;
}
