import { describe, it, expect } from "vitest";
import { SerialDraft } from "./draftQueue";

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe("SerialDraft", () => {
  it("runs one task at a time and hands each the id the previous one returned", async () => {
    const q = new SerialDraft("d0");
    const seen: (string | undefined)[] = [];
    const gate = deferred<string>();
    const first = q.enqueue((id) => { seen.push(id); return gate.promise; }, (r) => r);
    const second = q.enqueue(async (id) => { seen.push(id); return "d2"; }, (r) => r);
    await Promise.resolve();
    expect(seen).toEqual(["d0"]); // the second has not started
    gate.resolve("d1");
    await first; await second;
    expect(seen).toEqual(["d0", "d1"]);
    expect(q.id).toBe("d2");
  });

  it("never overlaps tasks", async () => {
    const q = new SerialDraft();
    let active = 0; let peak = 0;
    const task = async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return "x"; };
    await Promise.all([1, 2, 3, 4].map(() => q.enqueue(task, (r) => r)));
    expect(peak).toBe(1);
  });

  it("keeps the id and keeps going after a failure", async () => {
    const q = new SerialDraft("d0");
    const bad = q.enqueue(async () => { throw new Error("boom"); }, () => "never");
    const ids: (string | undefined)[] = [];
    const good = q.enqueue(async (id) => { ids.push(id); return "d1"; }, (r) => r);
    await expect(bad).rejects.toThrow("boom");
    await good;
    expect(ids).toEqual(["d0"]);
    expect(q.id).toBe("d1");
  });

  it("lets a send wait for a pending save and clear the id afterwards", async () => {
    const q = new SerialDraft();
    const gate = deferred<string>();
    void q.enqueue(() => gate.promise, (r) => r);
    let sendSaw: string | undefined = "unset";
    const send = q.enqueue(async (id) => { sendSaw = id; return "email1"; }, (r) => r);
    gate.resolve("d1");
    await send;
    expect(sendSaw).toBe("d1");
    expect(q.id).toBe("email1");
  });

  it("idle resolves after queued work settles, even if it failed", async () => {
    const q = new SerialDraft();
    void q.enqueue(async () => { throw new Error("x"); }, () => undefined).catch(() => {});
    await expect(q.idle()).resolves.toBeUndefined();
  });
});
