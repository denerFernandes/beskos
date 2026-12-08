import { describe, expect, it } from "vitest";
import { matches } from "./contactSearch";
import type { Contact } from "./contactsApi";

const base: Contact = {
  id: "1", kind: "person", name: "Ana", email: "ana@x.com", phone: "+55 11 3333-4444", company: "", domain: "",
  notes: "met at the fair", tags: ["vip"], group_ids: [], created_at: "", title: "", mobile: "", is_whatsapp: false,
  allow_phone: true, allow_email: true, company_id: null, owner_user_id: "u", extra_emails: ["ana@home.org"], extra_phones: [],
};

describe("contact search", () => {
  it("matches secondary e-mails, tags and notes", () => {
    expect(matches(base, "home.org")).toBe(true);
    expect(matches(base, "vip")).toBe(true);
    expect(matches(base, "fair")).toBe(true);
    expect(matches(base, "nothing")).toBe(false);
  });
  it("matches phones with or without formatting", () => {
    expect(matches(base, "3333-4444")).toBe(true);
    expect(matches(base, "1133334444")).toBe(true);
  });
});
