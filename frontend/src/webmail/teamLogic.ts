// Pure helpers for the onboarding "create your team" step.

// The local part of a mailbox address: trimmed and lowercased, with any typed "@domain" dropped.
export function normalizeLogin(raw: string): string {
  return raw.trim().toLowerCase().split("@")[0];
}

// A login is usable when it is non-empty and holds no whitespace.
export function loginOk(login: string): boolean {
  return login.length > 0 && !/\s/.test(login);
}

// A domain can receive mail only once provisioning finished; POST /api/users answers 409 otherwise.
export function firstActiveDomain<T extends { provision_state: string }>(domains: T[] | undefined): T | undefined {
  return domains?.find((d) => d.provision_state === "active");
}
