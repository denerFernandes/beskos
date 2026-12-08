import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { MailService } from "../jmap/mail";
import type { EmailAttachment, EmailFull, EmailAddress } from "../jmap/types";
import { isOwn } from "./replyAddressing";
import { backend, contactsApi } from "./backend";
import { toast } from "./toast";
import { MailBody } from "./MailBody";
import { displayName, shortTime, fullDateTime, relativeTime } from "./util";
import { Avatar } from "./Avatar";
import { IcPrinter, IcChevron, IcPlus } from "../panel/icons";
import { apiErrorText } from "./mailErrors";

// One message of the conversation in the reader. Collapsed it shows sender, snippet and time; open
// it shows the header (with details and print), the body and the attachments. In a one-message
// conversation there is no collapse chrome.
export function MessageItem({ m, service, locale, t, single, spam, mine, open, onToggle, onOpenAttachment, summarySlot }: {
  m: EmailFull; service: MailService; locale: string; t: TFunction; mine: string[];
  single: boolean; spam: boolean; open: boolean; onToggle: () => void; onOpenAttachment: (a: EmailAttachment) => void;
  summarySlot?: ReactNode;
}) {
  const [details, setDetails] = useState(false);
  const name = displayName(m.from);
  const addr = m.from?.[0]?.email ?? "";
  // In an HTML-only email textBody points to the HTML part: print (and the text fallback) use its
  // readable text, not the markup.
  const textMeta = m.textBody?.[0];
  const rawText = textMeta ? m.bodyValues[textMeta.partId]?.value ?? "" : m.preview;
  const body = textMeta?.type === "text/html" ? htmlToText(rawText) : rawText;
  const attachments = listedAttachments(m, spam);

  const printEmail = () => {
    const rows: [string, string][] = [
      [t("webmail.reader.from"), fmtAddrs(m.from)],
      [t("webmail.reader.to"), fmtAddrs(m.to)],
      ...(m.cc?.length ? [[t("webmail.reader.cc"), fmtAddrs(m.cc)] as [string, string]] : []),
      [t("webmail.reader.date"), fullDateTime(m.receivedAt, locale)],
    ];
    const head = rows.map(([k, v]) => `<tr><td class="k">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
    const w = window.open("", "_blank", "width=800,height=900");
    if (!w) { toast(t("webmail.reader.printBlocked")); return; }
    w.document.write(`<!doctype html><meta charset="utf-8"><title>${esc(m.subject)}</title>` +
      `<style>body{font:14px -apple-system,system-ui,sans-serif;color:#111;padding:32px;max-width:720px}` +
      `h1{font-size:20px}table{margin:12px 0 20px;font-size:13px;color:#444}td.k{padding-right:14px;color:#888;white-space:nowrap;vertical-align:top}` +
      `pre{white-space:pre-wrap;word-wrap:break-word;font:inherit}</style>` +
      `<h1>${esc(m.subject || t("webmail.noSubject"))}</h1><table>${head}</table><pre>${esc(body)}</pre>`);
    w.document.close();
    w.focus();
    setTimeout(() => w.print(), 250);
  };

  // Collapsed row: a clickable summary. Doesn't appear in a single-message conversation.
  if (!open && !single) {
    return (
      <button className="emsg-collapsed" onClick={onToggle}>
        <Avatar name={name} email={addr} size={26} className="sm" />
        <span className="w">{name}</span>
        <span className="snip">{m.preview}</span>
        <span className="tm">{shortTime(m.receivedAt, locale)}</span>
      </button>
    );
  }

  return (
    <div className="emsg">
      <div className="rfrom" onClick={single ? undefined : onToggle} style={single ? undefined : { cursor: "pointer" }}>
        <Avatar name={name} email={addr} size={38} />
        <div className="rfrom-id">
          <div className="n">{name} <span className="a">&lt;{addr}&gt;</span></div>
          <button className="rdetails-toggle" onClick={(e) => { e.stopPropagation(); setDetails((v) => !v); }}>
            {recipientSummary(m, t, mine)}
            <IcChevron size={12} className={details ? "up" : ""} />
          </button>
        </div>
        <div className="rfrom-r">
          <AddSenderButton name={name} email={addr} />
          <button className="ib" title={t("webmail.reader.print")} onClick={(e) => { e.stopPropagation(); printEmail(); }}><IcPrinter size={15} /></button>
          <span className="tm" title={fullDateTime(m.receivedAt, locale)}>
            {shortTime(m.receivedAt, locale)} <i>({relativeTime(m.receivedAt, locale)})</i>
          </span>
        </div>
      </div>

      {details && <DetailsPanel m={m} locale={locale} />}

      {summarySlot}

      <MailBody m={m} service={service} textBody={body} spam={spam} />

      {attachments.length > 0 && (
        <div className="att-grid">
          {attachments.map((a, i) => (
            <button key={i} className="att" onClick={() => onOpenAttachment(a)}>
              <div className="ic">{(a.type.split("/")[1] ?? "bin").slice(0, 4).toUpperCase()}</div>
              <div><div className="nm">{a.name ?? t("webmail.reader.attachment")}</div><div className="z">{fileSize(a.size, locale)}</div></div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// listedAttachments leaves out the images the HTML body already shows inline (referenced by
// cid:). In spam those images are not loaded into the body, so they stay listed.
export function listedAttachments(m: EmailFull, spam: boolean): EmailAttachment[] {
  const htmlMeta = m.htmlBody?.[0];
  const html = htmlMeta?.type === "text/html" ? m.bodyValues[htmlMeta.partId]?.value ?? "" : "";
  return (m.attachments ?? []).filter((a) => spam || !a.cid || !html.includes(`cid:${a.cid}`));
}

// fileSize formats a byte count in the reader's locale (KB below 1 MB, MB above).
export function fileSize(bytes: number, locale: string): string {
  const kb = bytes / 1024;
  if (kb < 1024) {
    return new Intl.NumberFormat(locale, { style: "unit", unit: "kilobyte", maximumFractionDigits: 0 }).format(Math.max(1, Math.round(kb)));
  }
  return new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(kb / 1024);
}

// Automatic capture: if the sender isn't in the address book yet, offers to add them with one click.
// Disappears once they're already a contact (or it's the user themself). Compares email case-insensitively.
function AddSenderButton({ name, email }: { name: string; email: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const contacts = useQuery({ queryKey: ["contacts"], queryFn: () => contactsApi.list(), retry: false });
  const me = useQuery({ queryKey: ["me"], queryFn: () => backend.me(), retry: false });
  const add = useMutation({
    mutationFn: () => contactsApi.create({
      kind: "person", name: name || email, email, phone: "", company: "", domain: "", notes: "",
      tags: [], group_ids: [], title: "", mobile: "", is_whatsapp: false, allow_phone: false,
      allow_email: false, company_id: null, extra_emails: [], extra_phones: [],
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["contacts"] }); toast(t("webmail.reader.contactAdded")); },
    onError: (e) => toast(apiErrorText(e, t("webmail.actionFailed"))),
  });
  const norm = email.trim().toLowerCase();
  if (!norm || add.isSuccess) return null;
  if ((me.data?.email ?? "").toLowerCase() === norm) return null; // don't add myself
  const exists = (contacts.data ?? []).some((c) => (c.email ?? "").toLowerCase() === norm);
  if (exists) return null;
  return (
    <button className="ib" title={t("webmail.reader.addContact")} disabled={add.isPending}
      onClick={(e) => { e.stopPropagation(); add.mutate(); }}><IcPlus size={15} /></button>
  );
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

// Extracts the readable text from an HTML body (so the AI and reply quotes don't see raw tags).
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

export function fmtAddrs(list?: EmailAddress[] | null): string {
  if (!list?.length) return "—";
  return list.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(", ");
}

// "to me", "to Ana", "to dener@x.com and +2" — the short summary next to the sender, Gmail-style.
// Uses the real recipient and only says "me" when the address is one of the user's own (aliases included).
function recipientSummary(m: EmailFull, t: TFunction, mine: string[]): string {
  const all = [...(m.to ?? []), ...(m.cc ?? [])];
  if (!all.length) return t("webmail.reader.toNobody");
  const label = (a: EmailAddress) => (isOwn(a.email, mine) ? t("webmail.reader.meWord") : a.name || a.email);
  if (all.length === 1) return t("webmail.reader.toOne", { who: label(all[0]) });
  return t("webmail.reader.toMany", { who: label(all[0]), n: all.length - 1 });
}

// Details panel: the headers Gmail hides behind the little arrow. Only shows what exists.
function DetailsPanel({ m, locale }: { m: EmailFull; locale: string }) {
  const { t } = useTranslation();
  const rows: [string, string][] = [
    [t("webmail.reader.from"), fmtAddrs(m.from)],
    ...(m.replyTo?.length && m.replyTo[0]?.email !== m.from?.[0]?.email
      ? [[t("webmail.reader.replyTo"), fmtAddrs(m.replyTo)] as [string, string]] : []),
    [t("webmail.reader.to"), fmtAddrs(m.to)],
    ...(m.cc?.length ? [[t("webmail.reader.cc"), fmtAddrs(m.cc)] as [string, string]] : []),
    [t("webmail.reader.date"), fullDateTime(m.receivedAt, locale)],
    ...(m.sentAt && m.sentAt !== m.receivedAt
      ? [[t("webmail.reader.sentAt"), fullDateTime(m.sentAt, locale)] as [string, string]] : []),
    [t("webmail.reader.subject"), m.subject || "—"],
  ];
  return (
    <div className="rdetails">
      <table><tbody>
        {rows.map(([k, v]) => <tr key={k}><td className="k">{k}</td><td>{v}</td></tr>)}
      </tbody></table>
    </div>
  );
}
