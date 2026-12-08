import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";

import { NOTE_RANK_EDITOR, NOTE_RANK_OWNER, type Note, type NoteSummary, type SavedNote } from "./notesApi";
import { WikiEditor } from "./WikiEditor";
import { NoteSaveStatus } from "./NoteSaveStatus";
import { NoteConflictBar } from "./NoteConflictBar";
import { useNoteAutosave } from "./useNoteAutosave";
import { toast } from "./toast";
import { IcPin, IcUsers, IcSparkle, IcTrash, IcChat } from "../panel/icons";
import "./notes.css";

const SAVE_DEBOUNCE = 900; // ms of quiet before saving

// Merges a saved or pushed copy into the cached note and into the list entry. The list holds no
// body, only its preview.
export function mergeNoteCache(qc: ReturnType<typeof useQueryClient>, n: Partial<Note> & { id: string }) {
  qc.setQueryData<Note>(["note", n.id], (old) => (old ? { ...old, ...n } : old));
  const { body_json: _body, body_text: text, ...meta } = n;
  const entry: Partial<NoteSummary> = text === undefined ? meta : { ...meta, preview: text.slice(0, 160) };
  qc.setQueryData<{ notes: NoteSummary[] }>(["notes"], (old) =>
    old ? { notes: old.notes.map((x) => (x.id === n.id ? { ...x, ...entry } : x)) } : old);
}

// One note open in the Notes app. Editors autosave; viewers get the same view without editing.
// A newer copy of the note (refetch or live update) replaces what is shown when nothing local is
// pending; otherwise the next save reports the conflict.
export function NoteEditor({ note, onPin, onShare, onExtract, onToChat, onDelete }: {
  note: Note; onPin: () => void; onShare: () => void; onExtract: () => void; onToChat: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const canEdit = note.role_rank >= NOTE_RANK_EDITOR;
  const isOwner = note.role_rank >= NOTE_RANK_OWNER;
  const [title, setTitle] = useState(note.title);
  const [seed, setSeed] = useState<{ rev: number; body: unknown; text: string }>({ rev: 0, body: note.body_json, text: note.body_text });
  const [confirmDel, setConfirmDel] = useState(false);
  const titleRef = useRef(note.title);
  const body = useRef<unknown>(note.body_json);
  const shownAt = useRef(note.updated_at);

  const autosave = useNoteAutosave(note.id, note.updated_at, {
    delay: SAVE_DEBOUNCE,
    enabled: canEdit,
    onSaved: (n: SavedNote) => { shownAt.current = n.updated_at; mergeNoteCache(qc, n); },
    onError: (m) => toast(m),
  });

  const show = (n: Pick<Note, "title" | "body_json" | "body_text" | "updated_at">) => {
    shownAt.current = n.updated_at;
    titleRef.current = n.title;
    body.current = n.body_json;
    setTitle(n.title);
    setSeed((s) => ({ rev: s.rev + 1, body: n.body_json, text: n.body_text }));
  };

  useEffect(() => {
    if (note.updated_at === shownAt.current || autosave.busy()) return;
    if (autosave.adopt(note.updated_at)) show(note);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reacts to a newer server copy only
  }, [note.updated_at]);

  // An unsaved edit kept from an earlier visit replaces what is shown; the hook saves it.
  useEffect(() => {
    const r = autosave.restored;
    if (!r) return;
    titleRef.current = r.title;
    body.current = r.body_json;
    setTitle(r.title);
    setSeed((s) => ({ rev: s.rev + 1, body: r.body_json, text: "" }));
  }, [autosave.restored]);

  const queue = () => autosave.queue({ title: titleRef.current, body_json: body.current });

  return (
    <>
      <header className="notes-h">
        <input className="notes-title" value={title} placeholder={t("notes.titlePh")} readOnly={!canEdit}
          onChange={(e) => { setTitle(e.target.value); titleRef.current = e.target.value; queue(); }} />
        <NoteSaveStatus status={autosave.status} onRetry={() => { void autosave.flush(); }} />
        <div className="grow" />
        <button className={"ib" + (note.pinned ? " on" : "")} title={t(note.pinned ? "notes.unpin" : "notes.pin")}
          onClick={onPin}><IcPin size={15} /></button>
        <button className="ib" title={t("notes.extractTasks")} onClick={onExtract}><IcSparkle size={15} /></button>
        {isOwner && <button className="ib" title={t("notes.share")} onClick={onShare}><IcUsers size={15} /></button>}
        <button className="ib" title={t("notes.toChat")} onClick={onToChat}><IcChat size={15} /></button>
        {isOwner && (
          <button className="ib" title={t("notes.delete")} onClick={() => setConfirmDel(true)}><IcTrash size={15} /></button>
        )}
      </header>
      {autosave.conflict && (
        <NoteConflictBar onKeepMine={autosave.keepMine} fromDraft={!!autosave.restored}
          onTakeTheirs={async () => { const n = await autosave.takeTheirs(); if (n) { show(n); mergeNoteCache(qc, n); } }} />
      )}
      {!canEdit && <div className="notes-readonly">{t("notes.readOnly")}</div>}
      {/* Inline confirmation, never a native dialog (project convention). */}
      {confirmDel && (
        <div className="notes-confirm">
          <span>{t("notes.deleteConfirm")}</span>
          <button className="chipbtn danger" onClick={() => { autosave.discard(); onDelete(); }}>{t("notes.delete")}</button>
          <button className="chipbtn" onClick={() => setConfirmDel(false)}>{t("common.cancel")}</button>
        </div>
      )}
      <div className="notes-body">
        <WikiEditor key={seed.rev} value={seed.body} bodyText={seed.text} readOnly={!canEdit}
          onChange={(json) => { if (!canEdit) return; body.current = json; queue(); }} />
      </div>
    </>
  );
}
