import { describe, expect, it } from "vitest";
import { cardPersonKey, changedCardFields, dropOrder, type CardForm } from "./kanbanEdits";
import type { Card } from "./kanbanApi";

const card: Card = {
  id: "c1", column_id: "todo", title: "Title", description: "Old text", label: "", due: "", priority: "normal",
  source_email_id: "", position: 1, contact_id: null, assignee_id: null, assignee: "", assignee_name: null, number: 1,
};
const form = (over: Partial<CardForm> = {}): CardForm => ({
  title: "Title", description: "Old text", label: "", due: "", start_date: "", priority: "normal",
  assignee_id: "", contact_id: "", color: "", ...over,
});

describe("changedCardFields", () => {
  it("sends nothing when nothing changed", () => {
    expect(changedCardFields(form(), card)).toEqual({});
  });
  it("sends only the edited field, so another person's edit of the description survives", () => {
    expect(changedCardFields(form({ due: "2026-12-31" }), card)).toEqual({ due: "2026-12-31" });
  });
  it("sends a cleared field as an empty string", () => {
    expect(changedCardFields(form({ assignee_id: "" }), { ...card, assignee_id: "u1" })).toEqual({ assignee_id: "" });
  });
});

describe("dropOrder", () => {
  it("reorders inside the column without a moved card", () => {
    expect(dropOrder(["a", "b", "c"], "c", "a")).toEqual({ ids: ["c", "a", "b"], movedId: undefined });
  });
  it("names the card that comes from another column", () => {
    expect(dropOrder(["a", "b"], "x", "b")).toEqual({ ids: ["a", "x", "b"], movedId: "x" });
  });
  it("appends at the end when dropped outside a card", () => {
    expect(dropOrder(["a"], "x", null)).toEqual({ ids: ["a", "x"], movedId: "x" });
  });
});

describe("cardPersonKey", () => {
  it("keys by user id, so two people with the same name stay apart", () => {
    expect(cardPersonKey({ assignee_id: "u1", assignee: "" })).toBe("u1");
    expect(cardPersonKey({ assignee_id: "u2", assignee: "" })).not.toBe(cardPersonKey({ assignee_id: "u1", assignee: "" }));
  });
  it("keys a legacy text assignee by its text", () => {
    expect(cardPersonKey({ assignee_id: null, assignee: "Ana" })).toBe("legacy:Ana");
  });
  it("is empty when unassigned", () => {
    expect(cardPersonKey({ assignee_id: null, assignee: "" })).toBe("");
  });
});
