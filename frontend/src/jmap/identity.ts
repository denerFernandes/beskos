// Sending identities (RFC 8621 §6). Stalwart creates identities only on the account's first
// Identity/get, so an address added later (an alias) has none until one is created here.
import { USING_SEND } from "./client";
import type { JmapClient } from "./client";

export interface Identity { id: string; email: string; name: string }

// IdentityError: the server has no identity for the requested From and refused to create one.
// The composer shows it as a translated message instead of sending with another identity.
export class IdentityError extends Error {
  constructor(readonly email: string, readonly reason: string) {
    super(`no sending identity for ${email}: ${reason}`);
    this.name = "IdentityError";
  }
}

type Requester = Pick<JmapClient, "request">;

export async function listIdentities(c: Requester, accountId: string): Promise<Identity[]> {
  const [r] = await c.request(USING_SEND, [
    ["Identity/get", { accountId, ids: null }, "0"],
  ]);
  return ((r.list as { id: string; email?: string; name?: string }[]) ?? [])
    .map((i) => ({ id: i.id, email: i.email ?? "", name: i.name ?? "" }));
}

// resolveIdentityId returns the identity whose email matches fromEmail, creating it when it does
// not exist. A specific From never falls back to another identity: the envelope and the identity
// would disagree and the server rejects the submission (forbiddenFrom). Only an empty fromEmail
// uses the first identity.
export async function resolveIdentityId(c: Requester, accountId: string, fromEmail: string, name?: string | null): Promise<string> {
  const list = await listIdentities(c, accountId);
  const want = fromEmail.trim().toLowerCase();
  if (!want) {
    if (!list.length) throw new Error("no sending identity available");
    return list[0].id;
  }
  const hit = list.find((i) => i.email.trim().toLowerCase() === want);
  if (hit) return hit.id;
  return createIdentity(c, accountId, fromEmail.trim(), name ?? "");
}

async function createIdentity(c: Requester, accountId: string, email: string, name: string): Promise<string> {
  let r: Record<string, unknown>;
  try {
    [r] = await c.request(USING_SEND, [
      ["Identity/set", { accountId, create: { id1: { email, name } } }, "0"],
    ]);
  } catch (e) {
    throw new IdentityError(email, (e as Error).message);
  }
  const created = (r.created as Record<string, { id?: string }> | undefined)?.id1;
  if (created?.id) return created.id;
  const refused = (r.notCreated as Record<string, { type?: string; description?: string }> | undefined)?.id1;
  throw new IdentityError(email, refused?.type ?? "unknown");
}
