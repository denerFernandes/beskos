import { describe, it, expect } from "vitest";
import { buildEmail } from "./buildEmail";
import type { SendDraft } from "./types";

const base: SendDraft = {
  from: { email: "sales@acme.com", name: "Ana" },
  to: [{ email: "bob@x.com", name: "Bob" }],
  subject: "Hi",
  textBody: "hello\n",
};
const file = { blobId: "b1", type: "application/pdf", name: "a.pdf", size: 10 };
const image = { blobId: "b2", type: "image/png", name: "logo.png", size: 5, cid: "logo@x" };

describe("buildEmail", () => {
  it("keeps the From display name and the recipients' names", () => {
    const e = buildEmail(base, "d");
    expect(e.from).toEqual([{ email: "sales@acme.com", name: "Ana" }]);
    expect(e.to).toEqual([{ email: "bob@x.com", name: "Bob" }]);
  });

  it("text only", () => {
    expect(buildEmail(base, "d").bodyStructure).toEqual({ type: "text/plain", partId: "p1" });
  });

  it("puts cid images in multipart/related next to the HTML and files in multipart/mixed", () => {
    const e = buildEmail({ ...base, htmlBody: "<img src=\"cid:logo@x\">", bcc: [{ email: "c@x.com" }], attachments: [file, image] }, "d");
    expect(e.bcc).toEqual([{ email: "c@x.com" }]);
    expect(e.bodyStructure).toEqual({
      type: "multipart/mixed",
      subParts: [
        {
          type: "multipart/alternative",
          subParts: [
            { type: "text/plain", partId: "p1" },
            {
              type: "multipart/related",
              subParts: [
                { type: "text/html", partId: "p2" },
                { blobId: "b2", type: "image/png", name: "logo.png", cid: "logo@x", disposition: "inline" },
              ],
            },
          ],
        },
        { blobId: "b1", type: "application/pdf", name: "a.pdf", disposition: "attachment" },
      ],
    });
  });

  it("inline images alone need no multipart/mixed", () => {
    const e = buildEmail({ ...base, htmlBody: "<p>x</p>", attachments: [image] }, "d");
    expect((e.bodyStructure as { type: string }).type).toBe("multipart/alternative");
  });

  it("without HTML a cid image goes as a regular attachment", () => {
    const e = buildEmail({ ...base, attachments: [image] }, "d");
    expect(e.bodyStructure).toEqual({
      type: "multipart/mixed",
      subParts: [
        { type: "text/plain", partId: "p1" },
        { blobId: "b2", type: "image/png", name: "logo.png", disposition: "attachment" },
      ],
    });
  });
});
