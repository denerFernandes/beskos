import { describe, it, expect } from "vitest";
import { isOnboardingOwner } from "./AdminView";
import type { Me } from "../api";

const meWith = (role: string): Me => ({ id: "u1", email: "a@b.c", role, tenant_id: "t", language: "", permissions: [], mfa: { totp: false, sms: false } });

describe("isOnboardingOwner", () => {
  it("shows the first-access wizard to the owner only", () => {
    expect(isOnboardingOwner(meWith("owner"))).toBe(true);
    expect(isOnboardingOwner(meWith("admin"))).toBe(false);
    expect(isOnboardingOwner(meWith("billing"))).toBe(false);
    expect(isOnboardingOwner(meWith("member"))).toBe(false);
    expect(isOnboardingOwner(undefined)).toBe(false);
  });
});
