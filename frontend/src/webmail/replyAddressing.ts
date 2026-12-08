// Who a reply goes to and which of the person's own addresses it goes out from. Every comparison
// is case-insensitive: "Ana@X.com" and "ana@x.com" are the same mailbox.
import type { EmailAddress } from "../jmap/types";

export interface AddressedMessage {
  from?: EmailAddress[] | null;
  to?: EmailAddress[] | null;
  cc?: EmailAddress[] | null;
  replyTo?: EmailAddress[] | null;
}

export interface ReplyRecipients { to: EmailAddress[]; cc: EmailAddress[] }

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

// ownAddresses returns the person's addresses: the primary first, then the aliases, without
// duplicates or empty entries.
export function ownAddresses(primary: string, aliases: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const a of [primary, ...aliases]) {
    const k = norm(a);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(a.trim());
  }
  return out;
}

// findOwn returns the entry of `mine` equal to email (in its configured spelling), or undefined.
export function findOwn(email: string | null | undefined, mine: readonly string[]): string | undefined {
  const k = norm(email);
  return k ? mine.find((a) => norm(a) === k) : undefined;
}

export const isOwn = (email: string | null | undefined, mine: readonly string[]) => findOwn(email, mine) !== undefined;

// replyFrom picks the From of a reply or forward: the address the person sent the original from
// (a message of their own), else the first of their addresses in To, then in Cc, else the primary.
export function replyFrom(m: AddressedMessage, mine: readonly string[], primary: string): string {
  const own = findOwn(m.from?.[0]?.email, mine);
  if (own) return own;
  for (const a of [...(m.to ?? []), ...(m.cc ?? [])]) {
    const hit = findOwn(a.email, mine);
    if (hit) return hit;
  }
  return primary;
}

// replyRecipients: for a message from someone else, To is its Reply-To (or From); reply-all adds
// everyone else in To and Cc. For a message the person sent, To is the original To (a note to
// self keeps replying to self) and reply-all adds the original Cc. None of the person's own
// addresses is ever copied in.
export function replyRecipients(m: AddressedMessage, mine: readonly string[], all: boolean): ReplyRecipients {
  const sentByMe = isOwn(m.from?.[0]?.email, mine);
  let to: EmailAddress[];
  if (sentByMe) {
    const others = (m.to ?? []).filter((a) => !isOwn(a.email, mine));
    to = others.length ? others : (m.to ?? []);
  } else {
    to = m.replyTo?.length ? m.replyTo : (m.from ?? []);
  }
  const taken = new Set<string>();
  to = to.filter((a) => {
    const k = norm(a.email);
    if (!k || taken.has(k)) return false;
    taken.add(k);
    return true;
  });
  if (!all) return { to, cc: [] };

  const pool = sentByMe ? (m.cc ?? []) : [...(m.to ?? []), ...(m.cc ?? [])];
  const cc: EmailAddress[] = [];
  for (const a of pool) {
    const k = norm(a.email);
    if (!k || taken.has(k) || isOwn(k, mine)) continue;
    taken.add(k);
    cc.push(a);
  }
  return { to, cc };
}

// canReplyAll: reply-all is offered only when it reaches someone a plain reply does not.
export function canReplyAll(m: AddressedMessage, mine: readonly string[]): boolean {
  const one = replyRecipients(m, mine, false);
  const every = replyRecipients(m, mine, true);
  return every.to.length + every.cc.length > one.to.length + one.cc.length;
}

// addressNames maps each address (lowercase) to its display name, so the composer can send
// "Name <addr>" for recipients taken from an existing message.
export function addressNames(...lists: (EmailAddress[] | null | undefined)[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const list of lists) {
    for (const a of list ?? []) {
      const k = norm(a.email);
      if (k && a.name?.trim() && !out[k]) out[k] = a.name.trim();
    }
  }
  return out;
}

export const joinEmails = (list: EmailAddress[]) => list.map((a) => a.email).join(", ");
