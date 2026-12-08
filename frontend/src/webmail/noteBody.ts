// Conversions between a note's BlockNote body and the plain text of the meeting panel.

// Turns the textarea's text into BlockNote paragraphs -- the format the Notes app and the wiki
// editor both read. One block per line.
export function paragraphs(text: string): unknown[] {
  return text.split("\n").map((line) => ({
    type: "paragraph",
    content: line ? [{ type: "text", text: line, styles: {} }] : [],
  }));
}

// The text of a plain body (see isPlainBody): one line per paragraph. The inverse of paragraphs.
export function plainText(body: unknown): string {
  if (!Array.isArray(body)) return "";
  return body.map((b: unknown) => {
    const content = (b as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return "";
    return content.map((c: unknown) => {
      const text = (c as { text?: unknown } | null)?.text;
      return typeof text === "string" ? text : "";
    }).join("");
  }).join("\n");
}

// True when the body holds only unstyled paragraphs, i.e. when the textarea can edit it without
// dropping anything. Anything richer is edited in the Notes app.
export function isPlainBody(body: unknown): boolean {
  if (body == null) return true;
  if (!Array.isArray(body)) return false;
  return body.every((b: unknown) => {
    if (typeof b !== "object" || b === null) return false;
    const blk = b as { type?: unknown; content?: unknown; children?: unknown };
    if (blk.type !== "paragraph") return false;
    if (Array.isArray(blk.children) && blk.children.length > 0) return false;
    if (blk.content === undefined) return true;
    if (!Array.isArray(blk.content)) return false;
    return blk.content.every((c: unknown) => {
      if (typeof c !== "object" || c === null) return false;
      const ic = c as { type?: unknown; styles?: unknown };
      const styles = ic.styles && typeof ic.styles === "object" ? Object.keys(ic.styles) : [];
      return ic.type === "text" && styles.length === 0;
    });
  });
}
