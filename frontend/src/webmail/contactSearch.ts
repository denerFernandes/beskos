import type { Contact } from "./contactsApi";

// matches reports whether the contact contains the lower-cased search term in any field the user
// can read on it: name, e-mails, phones, company, domain, title, tags and notes.
export function matches(c: Contact, s: string): boolean {
  const fields = [c.name, c.email, c.phone, c.mobile, c.company_name ?? c.company, c.domain, c.title, c.notes,
    ...(c.extra_emails ?? []), ...(c.extra_phones ?? []), ...(c.tags ?? [])];
  if (fields.some((f) => (f ?? "").toLowerCase().includes(s))) return true;
  // Phone numbers also match with the formatting removed ("+55 11 9999" finds "5511 9999").
  const digits = s.replace(/\D/g, "");
  return digits.length >= 3 && [c.phone, c.mobile, ...(c.extra_phones ?? [])]
    .some((p) => (p ?? "").replace(/\D/g, "").includes(digits));
}
