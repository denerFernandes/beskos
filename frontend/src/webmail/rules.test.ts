import { describe, it, expect } from "vitest";
import { compile, folderPaths, loadRuleSet, newRule, type Rule } from "./rules";

const rule = (over: Partial<Rule>): Rule => ({ ...newRule(), name: "r", ...over });

describe("compile", () => {
  it("forwards with :copy so the message also stays in the mailbox", () => {
    const s = compile([rule({ actions: [{ kind: "forward", value: "a@x.com" }] })]);
    expect(s).toContain('redirect :copy "a@x.com";');
    expect(s).toMatch(/require \[[^\]]*"copy"/);
  });
  it("does not require copy without a forward", () => {
    const s = compile([rule({ actions: [{ kind: "move", value: "Work/Clients" }] })]);
    expect(s).not.toContain('"copy"');
    expect(s).toContain('fileinto "Work/Clients";');
  });
});

describe("folderPaths", () => {
  it("joins the names from the root", () => {
    const paths = folderPaths([
      { id: "1", name: "Inbox", parentId: null },
      { id: "2", name: "Work" },
      { id: "3", name: "Clients", parentId: "2" },
      { id: "4", name: "Acme", parentId: "3" },
    ]);
    expect(paths.get("1")).toBe("Inbox");
    expect(paths.get("3")).toBe("Work/Clients");
    expect(paths.get("4")).toBe("Work/Clients/Acme");
  });
  it("survives a parent cycle", () => {
    const paths = folderPaths([{ id: "a", name: "A", parentId: "b" }, { id: "b", name: "B", parentId: "a" }]);
    expect(paths.get("a")).toBe("B/A");
  });
});

describe("loadRuleSet", () => {
  const src = (scripts: { name: string; blobId?: string }[], body = "") => ({
    list: async () => scripts,
    download: async () => body,
  });
  it("returns an empty set without a script", async () => {
    expect(await loadRuleSet(src([]), "s")).toEqual({ rules: [], vacation: null, foreign: false });
  });
  it("reads rules and vacation back from the compiled script", async () => {
    const r = rule({ id: "x1" });
    const body = compile([r], { enabled: true, subject: "Away", message: "Back soon", scope: "all" });
    const got = await loadRuleSet(src([{ name: "s", blobId: "b" }], body), "s");
    expect(got.foreign).toBe(false);
    expect(got.rules.map((x) => x.id)).toEqual(["x1"]);
    expect(got.vacation?.message).toBe("Back soon");
  });
  it("marks a hand-written script as foreign", async () => {
    const got = await loadRuleSet(src([{ name: "s", blobId: "b" }], 'require "fileinto";\nfileinto "X";'), "s");
    expect(got).toEqual({ rules: [], vacation: null, foreign: true });
  });
});
