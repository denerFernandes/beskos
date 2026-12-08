// Builds the JMAP Email object for a draft (Email/set create). Pure, so the MIME structure is
// testable without a server.
import type { SendDraft, UploadedBlob } from "./types";

// The structure is:
//   multipart/mixed (only with file attachments)
//     multipart/alternative (only with HTML)
//       text/plain
//       multipart/related (only with inline cid: images) -> text/html + the inline images
//     file attachments
// Attachments carrying a cid are inline images referenced by the HTML (src="cid:..."). Without an
// HTML part they have nothing to be inline in, so they go as regular attachments.
export function buildEmail(draft: SendDraft, draftsId: string): Record<string, unknown> {
  const atts = draft.attachments ?? [];
  const email: Record<string, unknown> = {
    mailboxIds: { [draftsId]: true },
    keywords: { $draft: true },
    from: [draft.from],
    to: draft.to,
    subject: draft.subject,
  };
  if (draft.cc?.length) email.cc = draft.cc;
  if (draft.bcc?.length) email.bcc = draft.bcc;
  if (draft.inReplyTo?.length) email.inReplyTo = draft.inReplyTo;
  if (draft.references?.length) email.references = draft.references;

  const hasHtml = !!draft.htmlBody;
  const bodyValues: Record<string, { value: string }> = { p1: { value: draft.textBody } };
  if (hasHtml) bodyValues.p2 = { value: draft.htmlBody! };

  const inline = hasHtml ? atts.filter((a) => a.cid) : [];
  const files = hasHtml ? atts.filter((a) => !a.cid) : atts;
  const html = { type: "text/html", partId: "p2" };
  const htmlPart = inline.length
    ? { type: "multipart/related", subParts: [html, ...inline.map(inlinePart)] }
    : html;
  const content = hasHtml
    ? { type: "multipart/alternative", subParts: [{ type: "text/plain", partId: "p1" }, htmlPart] }
    : { type: "text/plain", partId: "p1" };

  email.bodyStructure = files.length
    ? { type: "multipart/mixed", subParts: [content, ...files.map(filePart)] }
    : content;
  email.bodyValues = bodyValues;
  return email;
}

function filePart(a: UploadedBlob) {
  return { blobId: a.blobId, type: a.type, name: a.name, disposition: "attachment" };
}

function inlinePart(a: UploadedBlob) {
  return { blobId: a.blobId, type: a.type, name: a.name, cid: a.cid, disposition: "inline" };
}
