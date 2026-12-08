import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { notesApi, type Note } from "./notesApi";
import { NoteEditor, mergeNoteCache } from "./NoteEditor";
import { NoteShareDrawer } from "./NoteShareDrawer";
import { ExtractTasksModal } from "./ExtractTasksModal";
import { Spinner } from "./Spinner";
import { toast } from "./toast";
import { shortTime } from "./util";
import { IcPlus, IcPin, IcVideo } from "../panel/icons";
import { ForwardModal } from "./ChatModals";
import { ApiError, backend } from "./backend";
import { useChatSocket } from "./useChatSocket";
import { publicUrl } from "../apiBase";
import "./notes.css";

// Notes: personal by default, shared on purpose. A meeting note is the same object with a meeting
// attached, which is why there is one list and not two.
//
// Layout follows the wiki and the mail: list on the left, the thing itself on the right. The editor
// IS the wiki's, so a note and a page feel the same to write.

export function NotesView({ noteParam, onNote }: { noteParam?: string; onNote: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [share, setShare] = useState<string | null>(null);
  const [extract, setExtract] = useState<Note | null>(null);
  const [toChat, setToChat] = useState<Note | null>(null);

  const listQ = useQuery({ queryKey: ["notes"], queryFn: () => notesApi.list(), retry: false });
  const notes = listQ.data?.notes ?? [];
  // The open note is fetched on its own, so a link to a note outside the list still opens and a
  // note the user cannot read says so.
  const noteQ = useQuery({
    queryKey: ["note", noteParam], queryFn: () => notesApi.get(noteParam as string),
    enabled: !!noteParam, retry: false,
  });
  const current = noteParam ? noteQ.data ?? null : null;

  // A meeting note saved by someone else arrives over the socket.
  useChatSocket((ev) => {
    if (ev.type !== "notes" || typeof ev.payload.note_id !== "string") return;
    const p = ev.payload;
    mergeNoteCache(qc, {
      id: p.note_id as string, title: String(p.title ?? ""), body_json: p.body_json,
      body_text: String(p.body ?? ""), updated_at: String(p.updated_at ?? ""),
    });
  });

  const create = useMutation({
    mutationFn: () => notesApi.create({ title: "", body_json: [] }),
    onSuccess: (n) => { void qc.invalidateQueries({ queryKey: ["notes"] }); onNote(n.id); },
    onError: (e) => toast((e as Error).message),
  });
  const pin = useMutation({
    mutationFn: ({ id, on }: { id: string; on: boolean }) => notesApi.pin(id, on),
    onSuccess: (r, v) => { mergeNoteCache(qc, { id: v.id, pinned: r.pinned }); void qc.invalidateQueries({ queryKey: ["notes"] }); },
    onError: (e) => toast((e as Error).message),
  });
  // Sharing to chat posts the LINK, never the content. Whoever reads the channel and already has
  // access sees the note's card; whoever does not sees a plain link and no hint of what is behind
  // it. Pasting a link is not a way to widen who may read a note.
  const chans = useQuery({ queryKey: ["chat-channels"], queryFn: () => backend.chatChannels(), retry: false });
  const sendToChat = useMutation({
    mutationFn: ({ note, channelId }: { note: Note; channelId: string }) =>
      // Markdown, not the bare URL: the reader sees the note's TITLE instead of thirty-six
      // characters of uuid. The preview card still appears, because the address is inside it.
      backend.chatSend(channelId, `[${noteTitle(note, t)}](${publicUrl(`/mail/notes/${note.id}`)})`),
    onSuccess: () => { setToChat(null); toast(t("notes.sentToChat")); },
    onError: (e) => toast((e as Error).message),
  });

  const del = useMutation({
    mutationFn: (id: string) => notesApi.remove(id),
    onSuccess: (_r, id) => { qc.removeQueries({ queryKey: ["note", id] }); void qc.invalidateQueries({ queryKey: ["notes"] }); onNote(""); },
    onError: (e) => toast((e as Error).message),
  });

  return (
    <div className="notes">
      <aside className="notes-list">
        <header className="notes-list-h">
          <b>{t("webmail.apps.notes")}</b>
          <button className="ib" title={t("notes.new")} disabled={create.isPending}
            onClick={() => create.mutate()}>
            {create.isPending ? <Spinner size={14} /> : <IcPlus size={16} />}
          </button>
        </header>
        {listQ.isLoading && <div className="notes-empty"><Spinner size={16} /></div>}
        {listQ.isError && <div className="notes-error">{t("notes.loadFailed")}</div>}
        {listQ.isSuccess && notes.length === 0 && <div className="notes-empty">{t("notes.none")}</div>}
        {notes.map((n) => (
          <button key={n.id} className={"notes-item" + (n.id === noteParam ? " on" : "")} onClick={() => onNote(n.id)}>
            <div className="ni-top">
              {n.pinned && <IcPin size={12} />}
              {n.meeting_id && <IcVideo size={12} />}
              <span className="ni-title">{noteTitle(n, t)}</span>
            </div>
            <span className="ni-sub">{shortTime(n.updated_at, i18n.language)}{n.owner_name ? ` · ${n.owner_name}` : ""}</span>
          </button>
        ))}
      </aside>

      <section className="notes-main">
        {!noteParam && <div className="notes-empty">{t("notes.pick")}</div>}
        {noteParam && noteQ.isLoading && <div className="notes-empty"><Spinner size={16} /></div>}
        {noteParam && noteQ.isError && (
          <div className="notes-error">
            {noteQ.error instanceof ApiError && noteQ.error.status === 404 ? t("notes.notFound") : t("notes.noteLoadFailed")}
          </div>
        )}
        {current && (
          <NoteEditor key={current.id} note={current}
            onPin={() => pin.mutate({ id: current.id, on: !current.pinned })}
            onShare={() => setShare(current.id)}
            onExtract={() => setExtract(current)}
            onToChat={() => setToChat(current)}
            onDelete={() => del.mutate(current.id)} />
        )}
      </section>

      {share && <NoteShareDrawer noteId={share} onClose={() => setShare(null)} />}
      {toChat && (
        <ForwardModal channels={chans.data?.channels ?? []} title={t("notes.toChat")} onClose={() => setToChat(null)}
          onPick={(channelId) => sendToChat.mutate({ note: toChat, channelId })} />
      )}
      {/* The same AI extraction the mail and the chat use -- one flow, one result screen. */}
      {extract && (
        <ExtractTasksModal subject={noteTitle(extract, t)} body={extract.body_text} sourceEmailId=""
          onClose={() => setExtract(null)} />
      )}
    </div>
  );
}

// A note with no title shows the meeting's, then a translated placeholder. The title is never
// written into the database in one language -- see migration 00133.
function noteTitle(n: Pick<Note, "title" | "meeting_title">, t: (k: string) => string): string {
  return n.title || n.meeting_title || t("notes.untitled");
}
