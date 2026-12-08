import { describe, it, expect } from "vitest";
import { resolveIdentityId, IdentityError } from "./identity";
import type { MethodCall } from "./client";

// A fake JMAP server: answers Identity/get from a list and Identity/set with `onSet`.
function fake(list: { id: string; email: string; name?: string }[], onSet?: (args: Record<string, unknown>) => Record<string, unknown>) {
  const calls: MethodCall[] = [];
  return {
    calls,
    async request(_using: string[], batch: MethodCall[]) {
      calls.push(...batch);
      const [method, args] = batch[0];
      if (method === "Identity/get") return [{ list }];
      if (method === "Identity/set" && onSet) return [onSet(args)];
      throw new Error(`unexpected ${method}`);
    },
  };
}

describe("resolveIdentityId", () => {
  const list = [{ id: "i1", email: "ana@acme.com", name: "Ana" }];

  it("uses the matching identity, case-insensitively", async () => {
    expect(await resolveIdentityId(fake(list), "acc", "ANA@acme.com")).toBe("i1");
  });

  it("uses the first identity only when no From is requested", async () => {
    expect(await resolveIdentityId(fake(list), "acc", "")).toBe("i1");
  });

  it("creates the identity for an alias that has none, with the display name", async () => {
    const c = fake(list, () => ({ created: { id1: { id: "i2" } } }));
    expect(await resolveIdentityId(c, "acc", "sales@acme.com", "Ana")).toBe("i2");
    expect(c.calls[1]).toEqual(["Identity/set", { accountId: "acc", create: { id1: { email: "sales@acme.com", name: "Ana" } } }, "0"]);
  });

  it("never falls back to another identity when creation is refused", async () => {
    const c = fake(list, () => ({ notCreated: { id1: { type: "forbiddenFrom" } } }));
    const err = await resolveIdentityId(c, "acc", "other@x.com").catch((e) => e);
    expect(err).toBeInstanceOf(IdentityError);
    expect((err as IdentityError).email).toBe("other@x.com");
    expect((err as IdentityError).reason).toBe("forbiddenFrom");
  });

  it("turns a method-level error into IdentityError", async () => {
    const c = fake(list, () => { throw new Error("JMAP method: forbidden"); });
    await expect(resolveIdentityId(c, "acc", "other@x.com")).rejects.toBeInstanceOf(IdentityError);
  });
});
