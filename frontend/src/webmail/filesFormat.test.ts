import { describe, expect, it } from "vitest";
import { formatBytes, isUnlimitedQuota, keepExtension } from "./filesFormat";

describe("formatBytes", () => {
  it("climbs the unit ladder", () => {
    expect(formatBytes(0, "en")).toBe("0 kB");
    expect(formatBytes(10, "en")).toBe("0.1 kB");
    expect(formatBytes(1536, "en")).toBe("1.5 kB");
    expect(formatBytes(5 * 1024 ** 2, "en")).toBe("5 MB");
    expect(formatBytes(30 * 1024 ** 3, "en")).toBe("30 GB");
    expect(formatBytes(1024 ** 4, "en")).toBe("1 TB");
  });
  it("uses the locale's decimal separator", () => {
    expect(formatBytes(1.5 * 1024 ** 3, "pt-BR")).toBe("1,5 GB");
  });
});

describe("isUnlimitedQuota", () => {
  it("treats zero as no cap", () => {
    expect(isUnlimitedQuota(0)).toBe(true);
    expect(isUnlimitedQuota(1024)).toBe(false);
  });
});

describe("keepExtension", () => {
  it("re-appends the original extension", () => {
    expect(keepExtension("Budget.xlsx", "Budget 2027")).toBe("Budget 2027.xlsx");
    expect(keepExtension("Budget.xlsx", " Budget 2027.XLSX ")).toBe("Budget 2027.XLSX");
    expect(keepExtension("README", "Notes")).toBe("Notes");
    expect(keepExtension("a.docx", "  ")).toBe("");
  });
});
