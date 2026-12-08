import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { backend, type Board } from "./backend";
import { notesApi, NOTE_RANK_EDITOR, type Note } from "./notesApi";
import { useChatSocket } from "./useChatSocket";
import { useBoards } from "./BoardPicker";
import { ExtractTasksModal } from "./ExtractTasksModal";
import { TaskModal } from "./TaskModal";
import { Spinner } from "./Spinner";
import { toast } from "./toast";
import { useNoteAutosave } from "./useNoteAutosave";
import { NoteSaveStatus } from "./NoteSaveStatus";
import { NoteConflictBar } from "./NoteConflictBar";
import { publicUrl } from "../apiBase";
import { isPlainBody, paragraphs, plainText } from "./noteBody";
import { IcColumns, IcSparkle, IcMail } from "../panel/icons";
import "./notes.css";

const SAVE_DEBOUNCE = 700;

// Notes panel content (the frame/header comes from MeetRoom). The meeting's note, edited as plain
// text: autosave with conflict detection, and live updates from the other participants.
export function NotesPanel({ meetingId, title, isHost }: { meetingId: string; title: string; isHost?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const [extract, setExtract] = useState(false);
  const [taskSeed, setTaskSeed] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const noteTitle = useRef("");
  const shownAt = useRef<string | undefined>(undefined);

  // The meeting's note IS a Note (migration 00133): the same object the Notes app lists. Fetching
  // it creates it on first use and shares it with everyone who was in the meeting.
  const notes = useQuery({ queryKey: ["meeting-note", meetingId], queryFn: () => notesApi.forMeeting(meetingId), retry: false });
  const note = notes.data ?? null;
  const plain = isPlainBody(note?.body_json);
  const canEdit = !!note && note.role_rank >= NOTE_RANK_EDITOR && plain;

  const autosave = useNoteAutosave(note?.id ?? null, note?.updated_at, {
    delay: SAVE_DEBOUNCE,
    enabled: canEdit,
    onSaved: (n) => {
      shownAt.current = n.updated_at;
      qc.setQueryData<Note>(["meeting-note", meetingId], (old) => (old ? { ...old, ...n } : old));
    },
    onError: (m) => toast(m),
  });

  const show = (n: Pick<Note, "title" | "body_text" | "updated_at">) => {
    shownAt.current = n.updated_at;
    noteTitle.current = n.title;
    setBody(n.body_text);
  };

  // A newer copy (first load, refetch or live update) replaces the text when nothing is pending.
  useEffect(() => {
    if (!note || note.updated_at === shownAt.current || autosave.busy()) return;
    if (autosave.adopt(note.updated_at)) show(note);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to a newer server copy only
  }, [note?.updated_at]);

  // An unsaved edit kept from an earlier visit replaces the text; the hook saves it.
  useEffect(() => {
    const r = autosave.restored;
    if (!r) return;
    noteTitle.current = r.title;
    setBody(plainText(r.body_json));
  }, [autosave.restored]);

  // An edit from another participant arrives through the socket.
  useChatSocket((ev) => {
    if (ev.type !== "notes" || ev.channel_id !== meetingId) return;
    const p = ev.payload;
    qc.setQueryData<Note>(["meeting-note", meetingId], (old) => (old ? {
      ...old, title: String(p.title ?? old.title), body_text: String(p.body ?? ""),
      body_json: p.body_json, updated_at: String(p.updated_at ?? old.updated_at),
    } : old));
  });

  const onChange = (v: string) => {
    if (!canEdit) return;
    setBody(v);
    // The note keeps its own title; the panel only writes the body.
    autosave.queue({ title: noteTitle.current, body_json: paragraphs(v) });
  };

// Task from the selected excerpt (the AI expands it in the modal).
  const fromSelection = () => {
    const el = ta.current;
    const sel = el ? el.value.slice(el.selectionStart, el.selectionEnd).trim() : "";
    if (!sel) { toast(t("meet.selectFirst")); return; }
    setTaskSeed(sel);
  };

  // Sends the notes to the participants. The response says how many emails went out and how many failed —
  // a "sent!" that hides half the lost deliveries is worse than silence.
  const sendNotes = useMutation({
    mutationFn: () => backend.meetSendNotes(meetingId),
    onSuccess: (r) => toast(r.failed > 0 ? t("meet.notesSentPartial", { sent: r.sent, failed: r.failed }) : t("meet.notesSent", { n: r.sent })),
    onError: (e) => toast((e as Error).message),
  });

  return (
    <div className="notes-panel">
      {notes.isLoading && <div className="notes-empty"><Spinner size={16} /></div>}
      {notes.isError && <div className="notes-error">{t("notes.noteLoadFailed")}</div>}
      {autosave.conflict && (
        <NoteConflictBar onKeepMine={autosave.keepMine} fromDraft={!!autosave.restored}
          onTakeTheirs={async () => { const n = await autosave.takeTheirs(); if (n) { show(n); qc.setQueryData(["meeting-note", meetingId], n); } }} />
      )}
      {note && !plain && (
        <div className="notes-readonly">
          {t("notes.richInPanel")}{" "}
          <a href={publicUrl(`/mail/notes/${note.id}`)} target="_blank" rel="noreferrer">{t("notes.openInNotes")}</a>
        </div>
      )}
      {note && plain && note.role_rank < NOTE_RANK_EDITOR && <div className="notes-readonly">{t("notes.readOnly")}</div>}
      <textarea ref={ta} className="notes-ta" value={body} placeholder={t("meet.notesPh")}
        readOnly={!canEdit} onChange={(e) => onChange(e.target.value)} />
      <div className="notes-actions">
        <button className="chipbtn" disabled={!body.trim()} onClick={() => setExtract(true)}>
          <IcSparkle size={14} /> {t("meet.extractTasks")}
        </button>
        <button className="chipbtn" onClick={fromSelection}>
          <IcColumns size={14} /> {t("meet.taskFromSelection")}
        </button>
        {/* Only the host sends: the notes belong to their room, and the API rejects everyone else anyway. */}
        {isHost && (
          <button className="chipbtn" disabled={!body.trim() || sendNotes.isPending}
            onClick={() => { void autosave.flush().then(() => sendNotes.mutate()); }}>
            {sendNotes.isPending ? <Spinner size={14} /> : <IcMail size={14} />} {t("meet.emailNotes")}
          </button>
        )}
        <span className="notes-saving"><NoteSaveStatus status={autosave.status} onRetry={() => { void autosave.flush(); }} /></span>
      </div>
      <p className="notes-hint">{t("meet.notesHint")}</p>

      {extract && <ExtractTasksModal subject={title} body={body} sourceEmailId="" onClose={() => setExtract(false)} />}
      {taskSeed !== null && <NoteTaskModal seed={taskSeed} onClose={() => setTaskSeed(null)} />}
    </div>
  );
}

// Opens the Kanban TaskModal with the selected excerpt as a seed (the modal's "Generate with AI"
// button expands it into a title + description). With more than one board, asks first where to create it.
function NoteTaskModal({ seed, onClose }: { seed: string; onClose: () => void }) {
  const boards = useBoards();
  const [picked, setPicked] = useState<string | null>(null);
  const boardId = picked ?? (boards.length === 1 ? boards[0].id : null);
  const board = useQuery({ queryKey: ["board", boardId], queryFn: () => backend.board(boardId!), enabled: !!boardId });

  if (boards.length > 1 && !picked) return <ChooseBoard boards={boards} onPick={setPicked} onClose={onClose} />;
  if (!boardId || !board.data) return null;
  return (
    <TaskModal boardId={boardId} columns={board.data.columns.map((c) => c.column)} initialTitle={seed}
      onClose={onClose} onSaved={onClose} />
  );
}

// "Which board?" step — only appears when there is more than one.
function ChooseBoard({ boards, onPick, onClose }: { boards: Board[]; onPick: (id: string) => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="tk-bg open" onMouseDown={onClose}>
      <div className="tk" onMouseDown={(e) => e.stopPropagation()} style={{ width: 380 }}>
        <header><span>{t("webmail.kanban.whichBoard")}</span><button className="ib" title={t("common.close")} onClick={onClose}>✕</button></header>
        <div className="body">
          <div className="hc-access">
            {boards.map((b) => (
              <button key={b.id} onClick={() => onPick(b.id)}><b>{b.name}</b></button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
