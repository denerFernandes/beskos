import { describe, it, expect, vi, afterEach } from "vitest";
import { JmapClient } from "./client";

// Captures the headers of every fetch the client makes.
function captureFetch(): Record<string, string>[] {
  const seen: Record<string, string>[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit = {}) => {
    seen.push({ ...(init.headers as Record<string, string>) });
    return new Response(JSON.stringify({ methodResponses: [], blobId: "b1" }), { status: 200 });
  });
  return seen;
}

describe("JmapClient anti-CSRF header", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends X-Mailin-Client on every same-origin request, uploads included", async () => {
    const seen = captureFetch();
    const c = new JmapClient("");
    await c.request([], []);
    await c.upload("a1", new File(["x"], "x.txt", { type: "text/plain" }));
    expect(seen).toHaveLength(2);
    for (const h of seen) expect(h["X-Mailin-Client"]).toBe("1");
  });

  it("keeps the header next to a web bearer", async () => {
    const seen = captureFetch();
    await new JmapClient("", { bearer: "t" }).request([], []);
    expect(seen[0]).toMatchObject({ Authorization: "Bearer t", "X-Mailin-Client": "1" });
  });

  it("omits it cross-origin (native app: bearer only, the header would fail the CORS preflight)", async () => {
    const seen = captureFetch();
    await new JmapClient("https://app.example.com", { bearer: "t" }).request([], []);
    expect(seen[0]["X-Mailin-Client"]).toBeUndefined();
    expect(seen[0].Authorization).toBe("Bearer t");
  });

  it("omits it with Basic (integration tests straight against the mail server)", async () => {
    const seen = captureFetch();
    await new JmapClient("", { basic: "eDp5" }).request([], []);
    expect(seen[0]["X-Mailin-Client"]).toBeUndefined();
  });
});
