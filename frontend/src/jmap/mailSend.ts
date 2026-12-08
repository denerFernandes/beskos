// Drafts and sending: Email/set for drafts, EmailSubmission/set for sending. Used by MailService,
// which keeps the public methods; these functions only take the client and the account.
import { USING_MAIL, USING_SEND, type JmapClient } from "./client";
import type { Mailbox, SendDraft } from "./types";
import { buildEmail } from "./buildEmail";
import { resolveIdentityId } from "./identity";

async function mailboxes(c: JmapClient, accountId: string): Promise<Mailbox[]> {
  const [r] = await c.request(USING_MAIL, [["Mailbox/get", { accountId, ids: null }, "0"]]);
  return (r.list as Mailbox[]) ?? [];
}

async function draftsMailboxId(c: JmapClient, accountId: string): Promise<string> {
  const boxes = await mailboxes(c, accountId);
  const drafts = boxes.find((b) => b.role === "drafts") ?? boxes[0];
  return drafts.id;
}

// Sent folder id, or null if it doesn't exist. Used to keep a copy of the sent email there.
async function sentMailboxId(c: JmapClient, accountId: string): Promise<string | null> {
  const boxes = await mailboxes(c, accountId);
  return boxes.find((b) => b.role === "sent")?.id ?? null;
}

// identityId returns the identity matching the requested From, creating it for an address the
// account holds but has no identity for yet (an alias added later). Throws IdentityError when
// the server refuses; never substitutes another identity.
function identityId(c: JmapClient, accountId: string, draft: SendDraft): Promise<string> {
  return resolveIdentityId(c, accountId, draft.from.email, draft.from.name);
}

function createdId(r: Record<string, unknown>, key: string, what: string): string {
  const created = (r.created as Record<string, { id: string }>) ?? {};
  if (!created[key]) throw new Error(`${what} failed: ${JSON.stringify(r.notCreated)}`);
  return created[key].id;
}

// saveDraft saves/updates a draft in the Drafts folder and returns its id. An existing draft is
// recreated (an Email's content is immutable): the old one is destroyed in the same /set.
export async function saveDraft(c: JmapClient, accountId: string, draft: SendDraft, existingId?: string): Promise<string> {
  const draftsId = await draftsMailboxId(c, accountId);
  const [r] = await c.request(USING_MAIL, [
    ["Email/set", {
      accountId, create: { d: buildEmail(draft, draftsId) },
      ...(existingId ? { destroy: [existingId] } : {}),
    }, "0"],
  ]);
  return createdId(r, "d", "draft save");
}

// prepareOutbox only creates the draft (Email/set) and returns what the server needs to submit
// it later (server-side outbox: undo-send and scheduled sends). The worker submits it.
export async function prepareOutbox(c: JmapClient, accountId: string, draft: SendDraft, draftId?: string):
  Promise<{ emailId: string; identityId: string; from: string; rcpts: string[] }> {
  const [ident, draftsId] = await Promise.all([identityId(c, accountId, draft), draftsMailboxId(c, accountId)]);
  const [r] = await c.request(USING_SEND, [
    ["Email/set", {
      accountId, create: { draft: buildEmail(draft, draftsId) },
      ...(draftId ? { destroy: [draftId] } : {}),
    }, "c1"],
  ]);
  const emailId = createdId(r, "draft", "draft");
  const rcpt = [...draft.to, ...(draft.cc ?? []), ...(draft.bcc ?? [])];
  return { emailId, identityId: ident, from: draft.from.email, rcpts: rcpt.map((t) => t.email) };
}

// send creates the draft (Email/set) and submits it (EmailSubmission/set). On success the email
// MOVES to Sent (onSuccessUpdateEmail); without a Sent folder it is destroyed. mailboxIds uses
// Drafts's real id; identityId is mandatory (§D7). draftId is an existing draft to destroy along
// with it, so Drafts keeps no duplicate.
export async function send(c: JmapClient, accountId: string, draft: SendDraft, draftId?: string, sendAt?: Date): Promise<void> {
  const [ident, draftsId, sentId] = await Promise.all([
    identityId(c, accountId, draft), draftsMailboxId(c, accountId), sentMailboxId(c, accountId),
  ]);
  const rcpt = [...draft.to, ...(draft.cc ?? []), ...(draft.bcc ?? [])];
  const onSuccess = sentId
    ? { onSuccessUpdateEmail: { "#sub": { mailboxIds: { [sentId]: true }, "keywords/$draft": null, "keywords/$seen": true } } }
    : { onSuccessDestroyEmail: ["#sub"] };
  const responses = await c.request(USING_SEND, [
    ["Email/set", {
      accountId, create: { draft: buildEmail(draft, draftsId) },
      ...(draftId ? { destroy: [draftId] } : {}),
    }, "c1"],
    ["EmailSubmission/set", {
      accountId, ...onSuccess,
      create: {
        sub: {
          emailId: "#draft", identityId: ident,
          envelope: {
            // HOLDFOR: the server holds the message for this many seconds (RFC 4865). Stalwart
            // 0.16.4 accepts HOLDFOR but rejects HOLDUNTIL.
            mailFrom: { email: draft.from.email, ...(sendAt ? { parameters: { HOLDFOR: String(holdForSecs(sendAt)) } } : {}) },
            rcptTo: rcpt.map((t) => ({ email: t.email })),
          },
        },
      },
    }, "c2"],
  ]);
  const submitResp = responses[1] as { notCreated?: Record<string, unknown> };
  if (submitResp.notCreated && Object.keys(submitResp.notCreated).length) {
    throw new Error(`send failed: ${JSON.stringify(submitResp.notCreated)}`);
  }
}

// Seconds to wait for HOLDFOR, from the target instant.
function holdForSecs(sendAt: Date): number {
  return Math.max(1, Math.round((sendAt.getTime() - Date.now()) / 1000));
}
