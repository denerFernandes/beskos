import { req } from "./backend";

// Notes API (migration 00133). In its own module rather than inside backend.ts: that file is four
// hundred lines past the project limit, and every feature that adds itself to it makes the next
// person's job worse.

// A note is personal by default -- it becomes shared only by being granted. A set `meeting_id`
// means it belongs to a meeting: same object, same sharing, same "turn into tasks".
export interface Note {
  id: string; title: string; body_json: unknown; body_text: string;
  meeting_id: string | null; meeting_title: string | null;
  owner_user_id: string; owner_name: string | null;
  pinned: boolean; created_at: string; updated_at: string;
  // The caller's rank on the note: 1 viewer, 3 editor, 4 owner (see noteRole on the server).
  role_rank: number;
}

// A list entry: the note without its body. preview is the start of the plain text; the body comes
// from the single-note fetch.
export type NoteSummary = Omit<Note, "body_json" | "body_text"> & { preview: string };

export const NOTE_RANK_EDITOR = 3;
export const NOTE_RANK_OWNER = 4;

// body_text is NOT sent: the server derives it from the blocks with the wiki renderer, so the
// searchable text and the AI extraction can never describe something the note does not say.
export interface NoteInput { title: string; body_json: unknown }

// A save carries the updated_at of the copy being edited; the server answers 409 notes.conflict
// when the note changed since.
export interface NoteUpdate extends NoteInput { expected_updated_at?: string }

// The PATCH answer is the bare note row, without the per-caller fields of a GET.
export type SavedNote = Omit<Note, "pinned" | "owner_name" | "meeting_title" | "role_rank">;

export interface NoteGrant {
  id: string; subject_type: "user" | "group" | "org"; subject_id: string | null; role: string;
  user_name?: string | null; user_email?: string | null; group_name?: string | null;
}

export const notesApi = {
  // The meeting's note. Created on first use and shared with everyone who was in the meeting --
  // invited or simply present. Fetching it again re-runs the sharing, so whoever arrives late is
  // added too.
  forMeeting: (meetingId: string) => req<Note>(`/api/meet/meetings/${meetingId}/note`),
  list: () => req<{ notes: NoteSummary[] }>("/api/notes"),
  get: (id: string) => req<Note>(`/api/notes/${id}`),
  create: (body: NoteInput) => req<Note>("/api/notes", { method: "POST", body: JSON.stringify(body) }),
  // keepalive lets the request finish while the page is being closed (bodies under 64 KB only).
  update: (id: string, body: NoteUpdate, opts: { keepalive?: boolean } = {}) =>
    req<SavedNote>(`/api/notes/${id}`, { method: "PATCH", body: JSON.stringify(body), keepalive: opts.keepalive }),
  remove: (id: string) => req<{ status: string }>(`/api/notes/${id}`, { method: "DELETE" }),
  pin: (id: string, on: boolean) => req<{ pinned: boolean }>(`/api/notes/${id}/pin`, { method: on ? "POST" : "DELETE" }),
  grants: (id: string) => req<{ grants: NoteGrant[] }>(`/api/notes/${id}/grants`),
  setGrant: (id: string, g: { subject_type: string; subject_id: string | null; role: string }) =>
    req<NoteGrant>(`/api/notes/${id}/grants`, { method: "POST", body: JSON.stringify(g) }),
  removeGrant: (id: string, grantId: string) =>
    req<{ status: string }>(`/api/notes/${id}/grants/${grantId}`, { method: "DELETE" }),
};
