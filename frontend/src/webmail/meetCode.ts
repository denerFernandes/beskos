// roomFromCode turns what someone types or pastes into "join with a code" into a room name: a bare
// code stays as it is; a pasted meeting link (/j/<room>, /room/<room>, /mail/meet/<room>) gives its
// last path segment.
export function roomFromCode(input: string): string {
  const raw = input.trim();
  if (!raw.includes("/")) return raw;
  const path = raw.split(/[?#]/)[0];
  const last = path.split("/").filter(Boolean).pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}
