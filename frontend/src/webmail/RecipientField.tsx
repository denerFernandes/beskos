import { useState } from "react";
import "./compose.css";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { contactsApi, colleaguesApi, type Contact, type ContactGroup } from "./backend";
import { toast } from "./toast";
import { hueFor } from "./util";
import { Avatar } from "./Avatar";
import { IcUsers } from "../panel/icons";
import { isIncomplete, isValidAddress, parseRecipients, pickOnEnter } from "./recipients";
import { composeErrorText } from "./composeErrors";

// Recipient field as chips with contact autocomplete. Reused by To/Cc/Bcc.
// Contact groups appear as distribution lists: picking one expands to all the emails.
export function RecipientField({ label, value, onChange, onNames, onPending, contacts, groups, autoFocus }: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  onNames?: (names: Record<string, string>) => void; // display names found in typed/pasted `Name <addr>` text, by lowercase address
  onPending?: (text: string) => void; // the text typed but not yet turned into a chip
  contacts: Contact[];
  groups?: ContactGroup[];
  autoFocus?: boolean;
}) {
  const { t } = useTranslation();
  const [input, setInputState] = useState("");
  // Highlighted suggestion: -1 = none chosen with the arrows yet; `moved` says the arrows were used.
  const [active, setActive] = useState(0);
  const [moved, setMoved] = useState(false);
  const [hidden, setHidden] = useState(false);
  const setInput = (v: string) => { setInputState(v); setActive(0); setMoved(false); setHidden(false); onPending?.(v); };
  const q = input.trim().toLowerCase();
  // Colleagues in the organization are ALWAYS suggestible (even if never emailed before); contacts
  // include people already reached (sending saves them via /contacts/seen). Colleagues first,
  // deduplicated by email.
  const colleaguesQ = useQuery({ queryKey: ["colleagues"], queryFn: () => colleaguesApi.list(), retry: false, staleTime: 300000 });
  const suggestions = q
    ? (() => {
        const seen = new Set(value.map((e) => e.toLowerCase()));
        const out: { id: string; name: string; email: string; team?: boolean }[] = [];
        for (const c of colleaguesQ.data ?? []) {
          if (!c.email || seen.has(c.email.toLowerCase())) continue;
          if (c.email.toLowerCase().includes(q) || (c.name ?? "").toLowerCase().includes(q)) {
            out.push({ id: c.id, name: c.name || c.email, email: c.email, team: true });
            seen.add(c.email.toLowerCase());
          }
        }
        for (const c of contacts) {
          if (!c.email || seen.has(c.email.toLowerCase())) continue;
          if (c.email.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) {
            out.push({ id: c.id, name: c.name || c.email, email: c.email });
            seen.add(c.email.toLowerCase());
          }
        }
        return out.slice(0, 8);
      })()
    : [];
  const groupSuggestions = q ? (groups ?? []).filter((g) => g.name.toLowerCase().includes(q)).slice(0, 4) : [];

  // Adds one or several recipients from typed or pasted text: split, parsed, de-duplicated.
  // Entries that are not valid addresses still become chips (marked), so nothing typed is lost
  // silently; the composer refuses to send while one remains.
  const add = (text: string) => {
    const parsed = parseRecipients(text);
    const have = new Set(value.map((e) => e.toLowerCase()));
    const fresh = parsed.filter((r) => !have.has(r.email.toLowerCase()));
    if (fresh.length) onChange([...value, ...fresh.map((r) => r.email)]);
    const names = Object.fromEntries(parsed.filter((r) => r.name).map((r) => [r.email.toLowerCase(), r.name!]));
    if (onNames && Object.keys(names).length) onNames(names);
    setInput("");
  };
  // Distribution list: fetches the group's emails and adds the ones not already present.
  const addGroup = async (g: ContactGroup) => {
    setInput("");
    try {
      const members = await contactsApi.groupEmails(g.id);
      const emails = members.map((m) => m.email).filter((e) => e && !value.includes(e));
      if (emails.length === 0) { toast(t("webmail.compose.groupEmpty")); return; }
      onChange([...value, ...emails.filter((e, i) => emails.indexOf(e) === i)]);
      toast(t("webmail.compose.groupAdded", { count: emails.length, name: g.name }));
    } catch (e) { toast(composeErrorText(t, e)); }
  };
  // Groups come first in the list, then people; the arrows walk the combined list.
  const options = hidden ? [] : [
    ...groupSuggestions.map((g) => ({ key: `g:${g.id}`, pick: () => void addGroup(g) })),
    ...suggestions.map((c) => ({ key: `c:${c.id}`, pick: () => add(c.email) })),
  ];
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((i) => (i + step + options.length) % options.length);
      setMoved(true);
      return;
    }
    if (e.key === "Escape" && options.length) { e.preventDefault(); e.stopPropagation(); setHidden(true); return; }
    // Enter or Tab take the highlighted suggestion, unless the text is already a complete address
    // and the arrows were not used (typing a full address and pressing Enter keeps what was typed).
    if ((e.key === "Enter" || e.key === "Tab") && input.trim() && options.length) {
      if (pickOnEnter(input, moved)) { e.preventDefault(); options[Math.min(active, options.length - 1)].pick(); return; }
    }
    // A comma inside an open quote or angle bracket belongs to the display name being typed.
    const separator = e.key === "Enter" || ((e.key === "," || e.key === ";") && !isIncomplete(input));
    if (separator && input.trim()) { e.preventDefault(); add(input); }
    else if (e.key === "Backspace" && !input && value.length) onChange(value.slice(0, -1));
  };

  return (
    <div className="rcpt">
      <label>{label}</label>
      <div className="rcpt-box">
        {value.map((e) => (
          <span key={e} className={"rcpt-chip" + (isValidAddress(e) ? "" : " bad")} title={isValidAddress(e) ? undefined : t("webmail.compose.invalidRecipient", { address: e })}>{e}<button type="button" title={t("common.remove")} onClick={() => onChange(value.filter((x) => x !== e))}>✕</button></span>
        ))}
        <div className="rcpt-in">
          <input value={input} autoFocus={autoFocus} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey}
            onPaste={(ev) => {
              const text = ev.clipboardData.getData("text");
              if (!/[,;\n\r]|<.*>/.test(text)) return; // a single plain address pastes as ordinary text
              ev.preventDefault();
              add(input + text);
            }}
            onBlur={() => input.trim() && add(input)} placeholder={t("webmail.compose.recipientPh")} />
          {options.length > 0 && (
            <div className="rcpt-sugg" role="listbox">
              {groupSuggestions.map((g, i) => (
                <button key={g.id} type="button" role="option" aria-selected={i === active} className={i === active ? "active" : undefined}
                  onMouseEnter={() => setActive(i)} onMouseDown={(ev) => { ev.preventDefault(); void addGroup(g); }}>
                  <span className="av" style={{ background: g.color || hueFor(g.name) }}><IcUsers size={13} /></span>
                  <span className="nm">{g.name}</span><span className="em">{t("webmail.compose.distributionList")}</span>
                </button>
              ))}
              {suggestions.map((c, j) => (
                <button key={c.id} type="button" role="option" aria-selected={groupSuggestions.length + j === active}
                  className={groupSuggestions.length + j === active ? "active" : undefined}
                  onMouseEnter={() => setActive(groupSuggestions.length + j)} onMouseDown={(ev) => { ev.preventDefault(); add(c.email); }}>
                  <Avatar name={c.name} email={c.email} size={26} />
                  <span className="nm">{c.name || c.email}</span><span className="em">{c.email}</span>
                  {c.team && <span className="rcpt-team">{t("invp.colleague")}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
