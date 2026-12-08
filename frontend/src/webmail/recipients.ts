// Recipient text parsing: turns pasted or typed text such as
//   `a@x.com, "Silva, Ana" <ana@x.com>; b@y.com`
// into address entries. Pure, so it is unit tested without React.

export interface Recipient {
  email: string;
  name?: string;
  valid: boolean;
}

// Deliberately loose: one @, no whitespace or list punctuation, a non-empty local part and a
// domain without leading/trailing dots. The server has the final word; this only stops text that
// cannot be an address (a pasted sentence, a name without its address) from being sent.
const ADDRESS_RE = /^[^\s@<>(),;:"[\]\\]+@[^\s@<>(),;:"[\]\\.]+(\.[^\s@<>(),;:"[\]\\.]+)*$/;

export const isValidAddress = (s: string): boolean => ADDRESS_RE.test(s);

// splitRecipients cuts on comma, semicolon and newlines that are not inside a quoted display
// name or an angle-bracket address.
export function splitRecipients(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === "\\" && i + 1 < text.length) { cur += ch + text[++i]; continue; }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle = true;
    else if (!quoted && ch === ">") angle = false;
    if (!quoted && !angle && (ch === "," || ch === ";" || ch === "\n" || ch === "\r")) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// True while the text ends inside an open quote or angle bracket, so a typed comma belongs to the
// display name and must not commit the entry yet.
export function isIncomplete(text: string): boolean {
  let quoted = false;
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") { i++; continue; }
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === "<") angle = true;
    else if (!quoted && ch === ">") angle = false;
  }
  return quoted || angle;
}

const unquote = (s: string): string => {
  const t = s.trim();
  const inner = t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1).replace(/\\(.)/g, "$1") : t;
  return inner.trim();
};

// parseOne reads `Name <addr>`, `"Name" <addr>`, `<addr>` or a bare address.
function parseOne(token: string): Recipient {
  const m = token.match(/^(.*)<([^<>]*)>\s*$/s);
  if (m) {
    const email = m[2].trim();
    const name = unquote(m[1]);
    return { email, ...(name ? { name } : {}), valid: isValidAddress(email) };
  }
  const email = token.trim();
  return { email, valid: isValidAddress(email) };
}

// parseRecipients splits, extracts, trims and de-duplicates (case-insensitively, first spelling
// wins; a later duplicate may supply a missing display name).
export function parseRecipients(text: string): Recipient[] {
  const seen = new Map<string, Recipient>();
  for (const token of splitRecipients(text)) {
    const r = parseOne(token);
    if (!r.email) continue;
    const key = r.email.toLowerCase();
    const prev = seen.get(key);
    if (!prev) seen.set(key, r);
    else if (!prev.name && r.name) prev.name = r.name;
  }
  return [...seen.values()];
}

// pickOnEnter decides whether Enter/Tab takes the highlighted autocomplete suggestion instead of
// the typed text: always after the arrows were used, otherwise only while the typed text is not
// yet a complete, valid address (typing "ana" and pressing Enter picks Ana's suggestion).
export function pickOnEnter(typed: string, arrowsUsed: boolean): boolean {
  if (arrowsUsed) return true;
  const parsed = parseRecipients(typed);
  return parsed.length === 0 || parsed.some((r) => !r.valid);
}
