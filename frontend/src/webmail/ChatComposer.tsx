import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { backend, type ChatMember, type ChatAttachment, type CardHit } from "./backend";
import { LinkModal } from "./LinkModal";
import { useUserSettings } from "./useSettings";
import { toast } from "./toast";
import { EmojiPicker, pushRecent } from "./EmojiPicker";
import { GifPicker } from "./GifPicker";
import { MentionMenu } from "./MentionMenu";
import { mentionQueryAt, applyMention } from "./mention";
import { draftKey, getDraft, setDraftText, setDraftAtts, addDraftAtt, clearDraft, onDraftRestore } from "./chatDrafts";
import { buildOutgoing, useComposerSend } from "./useComposerSend";
import { IcPlus, IcX, IcPaperclip, IcLink, IcList, IcClock, IcFolder, IcColumns, IcBold, IcItalic, IcUnderline, IcStrike, IcListOrdered, IcQuote, IcCode, IcCodeBlock, IcAt, IcSlash, IcTextSize, IcEmoji, IcSend, IcUpload } from "../panel/icons";
import { TaskPickerModal } from "./TaskPickerModal";
import { DrivePickerDrawer } from "./DrivePickerDrawer";
import { applyShortcodes, SLASH_COMMANDS, LS_FMT } from "./chatUtils";
import { TimeMenu } from "./ChatBits";

export interface ComposerHandle { addFiles: (files: FileList | File[]) => void }

export const Composer = forwardRef<ComposerHandle, {
  channelId: string; members: ChatMember[]; onTyping: () => void; onSent?: () => void; parentId?: string; dm?: boolean;
}>(function Composer({ channelId, members, onTyping, onSent, parentId = "", dm = false }, ref) {
  const { t } = useTranslation();
  const settings = useUserSettings(); // settings.chat.enterSends
  const dKey = draftKey(channelId, parentId);
  const [text, setText] = useState(() => getDraft(dKey).text);
  const [mentionQ, setMentionQ] = useState<string | null>(null); // text after "@" at the caret
  const [mentionIdx, setMentionIdx] = useState(0);              // highlighted suggestion
  const [slashQ, setSlashQ] = useState<string | null>(null); // text after "/" (command menu)
  const [slashIdx, setSlashIdx] = useState(0);               // highlighted item in the menu (↑/↓ arrows)
  const [taskPick, setTaskPick] = useState(false);           // task picker (/task)
  const [emoji, setEmoji] = useState<DOMRect | null>(null);
  const [gif, setGif] = useState<DOMRect | null>(null);
  const [drivePick, setDrivePick] = useState(false);
  const [atts, setAtts] = useState<ChatAttachment[]>(() => getDraft(dKey).atts);
  const [uploadingNames, setUploadingNames] = useState<string[]>([]);
  const uploading = uploadingNames.length;
  // The same composer instance can be handed another conversation/thread: load that draft.
  const [prevKey, setPrevKey] = useState(dKey);
  if (prevKey !== dKey) { setPrevKey(dKey); const d = getDraft(dKey); setText(d.text); setAtts(d.atts); }
  const mounted = useRef(true);
  const keyRef = useRef(dKey);
  keyRef.current = dKey;
  const [sched, setSched] = useState(false);
  // "+" menu: stores the button's rectangle (null = closed). The position comes from JS because
  // the menu is `fixed` — inside .rich-box (overflow:hidden) it would get clipped, like the emoji picker.
  const [addMenu, setAddMenu] = useState<DOMRect | null>(null);
  // Selection kept while the link modal is open (null = modal closed).
  const [linkSel, setLinkSel] = useState<{ start: number; end: number; text: string } | null>(null);
  // Is the formatting bar visible? It's the writer's preference (Slack's "Aa") and lives on the
  // device: whoever writes markdown from memory hides it and gains height for the message.
  const [showFmt, setShowFmt] = useState(() => { try { return localStorage.getItem(LS_FMT) !== "0"; } catch { return true; } });
  const toggleFmt = () => setShowFmt((v) => { try { localStorage.setItem(LS_FMT, v ? "0" : "1"); } catch { /* private mode */ } return !v; });
  const enterSends = settings.chat?.enterSends !== false;
  const mentioned = useRef<Set<string>>(new Set());
  const lastTyping = useRef(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const outbox = useComposerSend(channelId, parentId);
  // A discarded failed message puts its text back into this draft.
  useEffect(() => onDraftRestore((k) => { if (k === keyRef.current) { const d = getDraft(k); setText(d.text); setAtts(d.atts); } }), []);
  useEffect(() => { setDraftText(dKey, text); }, [dKey, text]);
  useEffect(() => { setDraftAtts(dKey, atts); }, [dKey, atts]);

  // Grows the box to the content (max 180px). An effect on `text` so programmatic changes
  // (emoji, link, formatting, clearing after send) resize it too, not just typing.
  useEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [text]);

  async function onFiles(files: FileList | File[] | null) {
    if (!files) return;
    const key = dKey;
    for (const f of Array.from(files)) {
      setUploadingNames((n) => [...n, f.name]);
      try {
        const sf = await backend.uploadFile(f);
        const att = { file_id: sf.id, name: sf.name, size: sf.size };
        // Composer gone (conversation switched mid-upload): the file goes to that draft instead.
        if (mounted.current && keyRef.current === key) setAtts((a) => [...a, att]); else addDraftAtt(key, att);
      }
      catch { toast(t("chat.composer.uploadFailed", { name: f.name })); }
      finally { if (mounted.current) setUploadingNames((n) => { const i = n.indexOf(f.name); return i < 0 ? n : n.filter((_, j) => j !== i); }); }
    }
  }

  // Lets the panel (drop zone) inject files dragged onto this composer.
  useImperativeHandle(ref, () => ({ addFiles: (files) => { void onFiles(files); } }));

  // Wraps the selection with markdown markers (bold, italic, etc.), Slack-style.
  const wrap = (before: string, after = before) => {
    const el = ta.current; if (!el) return;
    const s = el.selectionStart, e = el.selectionEnd, val = el.value;
    const sel = val.slice(s, e) || t("chat.text");
    const next = val.slice(0, s) + before + sel + after + val.slice(e);
    setText(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + before.length, s + before.length + sel.length); });
  };
  // "Add link": saves the selection BEFORE opening the modal — focusing the text field's input
  // loses the selection, and without it we wouldn't know where to insert or what the person had marked.
  const openLink = () => {
    const el = ta.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setLinkSel({ start, end, text: text.slice(start, end) });
  };
  const insertLink = (label: string, url: string) => {
    const sel = linkSel;
    setLinkSel(null);
    if (!sel) return;
    const md = `[${label}](${url})`;
    setText(text.slice(0, sel.start) + md + text.slice(sel.end));
    const caret = sel.start + md.length;
    requestAnimationFrame(() => { const el = ta.current; el?.focus(); el?.setSelectionRange(caret, caret); });
  };
  // Inserts "@" or "/" at the cursor position and returns focus: typing the character is what
  // OPENS the menu (mentions/commands), so the button does exactly what the person would do via keyboard.
  const insertAt = (ch: string) => {
    const el = ta.current;
    const pos = el ? el.selectionStart : text.length;
    // The command menu only opens with "/" at the start of the message — that's onChange's rule.
    const at = ch === "/" ? 0 : pos;
    const next = text.slice(0, at) + ch + text.slice(at);
    onChange(next, at + 1);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + 1, at + 1); });
  };
  const insertEmoji = (em: string) => {
    const el = ta.current; const pos = el ? el.selectionStart : text.length;
    setText((v) => v.slice(0, pos) + em + v.slice(pos)); setEmoji(null); pushRecent(em);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(pos + em.length, pos + em.length); });
  };

  const suggestions = useMemo(() => {
    if (mentionQ === null) return [];
    const q = mentionQ.toLowerCase();
    return members.filter((m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)).slice(0, 5);
  }, [mentionQ, members]);
  // @channel / @here (not in a DM): mention the whole channel / only those online. They're text
  // in the body — the backend interprets them; here it's just discovery via autocomplete.
  const specials = useMemo(() => {
    if (mentionQ === null || dm) return [] as { key: string; desc: string }[];
    const q = mentionQ.toLowerCase();
    return ([{ key: "channel", desc: t("chat.atChannelDesc") }, { key: "here", desc: t("chat.atHereDesc") }]).filter((o) => o.key.startsWith(q));
  }, [mentionQ, dm, t]);
  const mentionCount = specials.length + suggestions.length;
  const menuIdx = Math.min(mentionIdx, Math.max(mentionCount - 1, 0));
  const insertMention = (name: string) => {
    const caret = ta.current?.selectionStart ?? text.length;
    const r = applyMention(text, caret, name);
    setText(r.text); setMentionQ(null);
    requestAnimationFrame(() => { const el = ta.current; el?.focus(); el?.setSelectionRange(r.caret, r.caret); });
  };
  const pickSpecial = (key: string) => insertMention(key);

  const onChange = (raw: string, caretAt?: number) => {
    // Shortcodes (:) → 🙂) only when the person has just closed them with a space: replacing while
    // typing would swap out a ":" in the middle of an "http://" or a time.
    const v = applyShortcodes(raw);
    setText(v);
    const caret = caretAt ?? ta.current?.selectionStart ?? v.length;
    // Shortcode replacement shortens the text before the caret; clamp so the query is still read there.
    setMentionQ(mentionQueryAt(v, Math.min(caret, v.length))?.query ?? null);
    setMentionIdx(0);
    // Command menu: only when "/" opens the message (an "and/or" in the middle of the text isn't a command).
    const st = v.match(/^\/(\w*)$/);
    setSlashQ(st ? st[1] : null);
    setSlashIdx(0); // filtered, back to the top — the highlight never stays on an item that left the list
    const now = Date.now();
    if (now - lastTyping.current > 2000) { lastTyping.current = now; onTyping(); }
  };
  const slashCmds = useMemo(() => {
    if (slashQ === null) return [];
    const q = slashQ.toLowerCase();
    return SLASH_COMMANDS.filter((c) => c.key.startsWith(q));
  }, [slashQ]);
  const pickCommand = (key: string) => {
    setSlashQ(null);
    // The menu only shows when "/" is the whole message, so clearing the box loses nothing.
    if (key === "task") { setText(""); setTaskPick(true); return; }
    setText(`/${key} `);
    requestAnimationFrame(() => ta.current?.focus());
  };
  // Inserts the reference into the composer (instead of sending right away): this way context can
  // be added before sending, and a wrong pick is fixed without deleting any message. The format is
  // the SAME as sharing from the board, so both paths look the same in the conversation.
  const insertTask = (c: CardHit) => {
    setTaskPick(false);
    const ref = `📌 [${String(c.card_key)} — ${c.title}](/mail/kanban/${c.board_id}/${c.id})`;
    setText((v) => (v.trim() ? v.replace(/\s*$/, " ") : "") + ref + " ");
    requestAnimationFrame(() => ta.current?.focus());
  };
  const pickMention = (m: ChatMember) => {
    const name = m.name || m.email;
    mentioned.current.add(m.user_id);
    insertMention(name);
  };
  // Clears the box and the stored draft once a message has been handed off.
  const reset = () => { setText(""); setAtts([]); mentioned.current.clear(); setMentionQ(null); clearDraft(dKey); };
  // Optimistic: the row appears at once; a failed send stays in the list with retry/discard.
  const send = () => {
    if (uploading > 0) return;
    const out = buildOutgoing(channelId, parentId, text, atts, members, mentioned.current);
    if (!out) return;
    reset();
    void outbox.send(out).then((ok) => { if (ok) onSent?.(); });
  };
  const scheduleAt = async (at: Date) => {
    setSched(false);
    if (uploading > 0) return;
    const out = buildOutgoing(channelId, parentId, text, atts, members, mentioned.current);
    if (!out) return;
    try { await outbox.schedule(out, at); reset(); toast(t("chat.scheduled")); }
    catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="composer-wrap">
      {slashCmds.length > 0 && (
        <div className="mention-pop slash-pop">
          {slashCmds.map((c, i) => (
            <button key={c.key} className={i === slashIdx ? "on" : ""} onMouseEnter={() => setSlashIdx(i)}
              onMouseDown={(e) => { e.preventDefault(); pickCommand(c.key); }}>
              <span className="av special">/</span>
              <span className="nm">/{c.key}{c.args ? ` ${t(c.args)}` : ""}</span>
              <span className="em">{t(c.desc)}</span>
            </button>
          ))}
        </div>
      )}
      {taskPick && <TaskPickerModal onPick={insertTask} onClose={() => setTaskPick(false)} />}
      {linkSel && <LinkModal initialText={linkSel.text} onSave={insertLink} onClose={() => setLinkSel(null)} />}
      {mentionCount > 0 && (
        <MentionMenu specials={specials} members={suggestions} index={menuIdx} onHover={setMentionIdx}
          onPickSpecial={pickSpecial} onPickMember={pickMention} />
      )}
      <div className="rich-box">
        {/* FORMATTING bar on top (only stroke icons, like Slack); content actions
            live below. The "Aa" hides/shows this bar and the choice stays on the device. */}
        {showFmt && (
          <div className="rich-toolbar">
            <button title={t("chat.bold")} onMouseDown={(e) => { e.preventDefault(); wrap("**"); }}><IcBold size={16} /></button>
            <button title={t("chat.italic")} onMouseDown={(e) => { e.preventDefault(); wrap("_"); }}><IcItalic size={16} /></button>
            <button title={t("chat.underline")} onMouseDown={(e) => { e.preventDefault(); wrap("__"); }}><IcUnderline size={16} /></button>
            <button title={t("chat.strike")} onMouseDown={(e) => { e.preventDefault(); wrap("~~"); }}><IcStrike size={16} /></button>
            <span className="sep" />
            <button title={t("chat.link")} onMouseDown={(e) => { e.preventDefault(); openLink(); }}><IcLink size={16} /></button>
            <span className="sep" />
            <button title={t("chat.listOrdered")} onMouseDown={(e) => { e.preventDefault(); wrap("\n1. ", ""); }}><IcListOrdered size={16} /></button>
            <button title={t("chat.list")} onMouseDown={(e) => { e.preventDefault(); wrap("\n- ", ""); }}><IcList size={16} /></button>
            <span className="sep" />
            <button title={t("chat.quote")} onMouseDown={(e) => { e.preventDefault(); wrap("\n> ", ""); }}><IcQuote size={16} /></button>
            <button title={t("chat.code")} onMouseDown={(e) => { e.preventDefault(); wrap("`"); }}><IcCode size={16} /></button>
            <button title={t("chat.codeBlock")} onMouseDown={(e) => { e.preventDefault(); wrap("\n```\n", "\n```\n"); }}><IcCodeBlock size={16} /></button>
          </div>
        )}
        <textarea ref={ta} rows={1} value={text} placeholder={t("chat.messagePh")} onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
          onSelect={(e) => { const el = e.currentTarget; setMentionQ(mentionQueryAt(el.value, el.selectionStart)?.query ?? null); }}
          onPaste={(e) => {
            // Pasting an image (screenshot) or file from the clipboard → becomes an attachment, like
            // dragging. Only intercepts when there are files and no text: a spreadsheet selection
            // carries both text and an image, and the text is what the person meant to paste.
            const files = e.clipboardData?.files;
            if (files && files.length && !e.clipboardData.getData("text/plain")) { e.preventDefault(); void onFiles(files); }
          }}
          onKeyDown={(e) => {
            // IME composition: Enter/arrows/Tab belong to the input method (keyCode 229 on Safari).
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape" && slashQ !== null) { setSlashQ(null); return; }
            if (e.key === "Escape" && (addMenu || sched)) { e.preventDefault(); setAddMenu(null); setSched(false); return; }
            // Mention menu open: same keys as the command menu.
            if (mentionCount > 0) {
              if (e.key === "Escape") { e.preventDefault(); setMentionQ(null); return; }
              if (e.key === "ArrowDown") { e.preventDefault(); setMentionIdx((menuIdx + 1) % mentionCount); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setMentionIdx((menuIdx - 1 + mentionCount) % mentionCount); return; }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                if (menuIdx < specials.length) pickSpecial(specials[menuIdx].key); else pickMention(suggestions[menuIdx - specials.length]);
                return;
              }
            }
            // Command menu open: ↑/↓ move through the list (wrapping around) and Enter/Tab
            // choose the highlighted one — instead of sending "/task" as text.
            if (slashCmds.length > 0) {
              if (e.key === "ArrowDown") { e.preventDefault(); setSlashIdx((i) => (i + 1) % slashCmds.length); return; }
              if (e.key === "ArrowUp") { e.preventDefault(); setSlashIdx((i) => (i - 1 + slashCmds.length) % slashCmds.length); return; }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pickCommand(slashCmds[Math.min(slashIdx, slashCmds.length - 1)].key);
                return;
              }
            }
            // ArrowUp in an empty box edits the user's last message, as in other chat apps.
            if (e.key === "ArrowUp" && !text && atts.length === 0 && !e.shiftKey && outbox.editLast()) { e.preventDefault(); return; }
            if (e.key !== "Enter") return;
            // settings.chat.enterSends: with Enter-sends (default), Enter sends and Shift+Enter breaks
            // the line; when off, it's reversed — only Ctrl/Cmd+Enter sends and Enter breaks the line.
            const shouldSend = enterSends ? !e.shiftKey : (e.metaKey || e.ctrlKey);
            if (shouldSend) { e.preventDefault(); if (uploading === 0) send(); }
          }} />
        <input ref={fileIn} type="file" multiple hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
        {(atts.length > 0 || uploading > 0) && (
          <div className="composer-atts">
            {atts.map((a) => (
              <span key={a.file_id} className="cmp-att"><IcPaperclip size={12} /> {a.name}
                <button title={t("common.removeAttachment")} onClick={() => setAtts((x) => x.filter((y) => y !== a))}><IcX size={11} /></button>
              </span>
            ))}
            {uploadingNames.map((n, i) => <span key={`${n}-${i}`} className="cmp-att up">{t("chat.composer.uploadingFile", { name: n })}</span>)}
          </div>
        )}
        <div className="rich-foot">
          {/* "+" opens a menu (like Slack) instead of jumping straight to the file picker:
              attaching from the computer and attaching from Drive are different paths and both fit here. */}
          <span className="react-wrap">
            <button className={addMenu ? "on" : ""} title={t("chat.attach")}
              onMouseDown={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setAddMenu((v) => (v ? null : r)); }}>
              {addMenu ? <IcX size={17} /> : <IcPlus size={17} />}
            </button>
            {addMenu && (
              <>
                {/* Invisible backdrop: clicking outside closes it, like any menu in the app. */}
                <div className="menu-backdrop" onMouseDown={() => setAddMenu(null)} />
                <div className="add-menu" style={{ left: addMenu.left, bottom: window.innerHeight - addMenu.top + 8 }}>
                  <button onMouseDown={(e) => { e.preventDefault(); setAddMenu(null); fileIn.current?.click(); }}>
                    <IcUpload size={16} /><span className="nm">{t("chat.addUpload")}</span>
                  </button>
                  <button onMouseDown={(e) => { e.preventDefault(); setAddMenu(null); setDrivePick(true); }}>
                    <IcFolder size={16} /><span className="nm">{t("chat.addDrive")}</span>
                  </button>
                  <button onMouseDown={(e) => { e.preventDefault(); setAddMenu(null); wrap("\n```\n", "\n```\n"); }}>
                    <IcCodeBlock size={16} /><span className="nm">{t("chat.addSnippet")}</span>
                  </button>
                  <button onMouseDown={(e) => { e.preventDefault(); setAddMenu(null); setTaskPick(true); }}>
                    <IcColumns size={16} /><span className="nm">{t("chat.addTask")}</span>
                  </button>
                </div>
              </>
            )}
          </span>
          <button className={showFmt ? "on" : ""} title={t("chat.formatting")}
            onMouseDown={(e) => { e.preventDefault(); toggleFmt(); }}><IcTextSize size={17} /></button>
          <span className="react-wrap">
            <button title={t("chat.emoji")}
              onMouseDown={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setEmoji((v) => (v ? null : r)); }}><IcEmoji size={17} /></button>
            {emoji && <EmojiPicker anchor={emoji} onPick={insertEmoji} onClose={() => setEmoji(null)} />}
          </span>
          <button title={t("chat.mention")} onMouseDown={(e) => { e.preventDefault(); insertAt("@"); }}><IcAt size={17} /></button>
          <span className="sep" />
          <span className="react-wrap">
            <button className="gif-btn" title={t("chat.gif")}
              onMouseDown={(e) => { e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setGif((v) => (v ? null : r)); }}>GIF</button>
            {/* The GIF comes in as an attachment — the same path as any image, already with a viewer. */}
            {gif && <GifPicker anchor={gif} onClose={() => setGif(null)}
              onPick={(g) => { setAtts((a) => [...a, { file_id: g.file_id, name: g.name, size: g.size }]); setGif(null); }} />}
            {drivePick && <DrivePickerDrawer onClose={() => setDrivePick(false)}
              onPick={(f) => setAtts((a) => [...a, { file_id: f.id, name: f.name, size: f.size }])} />}
          </span>
          <button title={t("chat.commands")} onMouseDown={(e) => { e.preventDefault(); insertAt("/"); }}><IcSlash size={17} /></button>
          <span className="grow" />
          <span className="hint">{t(enterSends ? "chat.enterHint" : "chat.composer.ctrlEnterHint")}</span>
          <span className="sched-wrap">
            <button className="ib sm" title={t("chat.scheduleSend")} disabled={(!text.trim() && atts.length === 0) || uploading > 0} onClick={() => setSched((v) => !v)}><IcClock size={16} /></button>
            {sched && <TimeMenu onClose={() => setSched(false)}
              onPick={(d) => void scheduleAt(d)} />}
          </span>
          <button className="send" title={t("chat.send")} disabled={(!text.trim() && atts.length === 0) || uploading > 0} onClick={send}><IcSend size={16} /></button>
        </div>
      </div>
    </div>
  );
});
