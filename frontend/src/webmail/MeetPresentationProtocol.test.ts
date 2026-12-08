import { describe, expect, it } from "vitest";
import { acceptPresMsg, strokeBatches, type PresMsg, type Stroke } from "./MeetPresentationProtocol";
import { chatAllowed } from "./MeetChatPolicy";

const none = new Set<string>();

describe("acceptPresMsg", () => {
  it("lets only the presenter steer the presentation", () => {
    expect(acceptPresMsg({ t: "stop" }, "presenter", "presenter", none)).toBe(true);
    expect(acceptPresMsg({ t: "stop" }, "someone", "presenter", none)).toBe(false);
    expect(acceptPresMsg({ t: "slide", n: 3 }, "someone", "presenter", none)).toBe(false);
    expect(acceptPresMsg({ t: "grant", id: "someone" }, "someone", "presenter", none)).toBe(false);
  });
  it("lets a participant announce only their own presentation", () => {
    const start: PresMsg = { t: "start", id: "p", token: "x", by: "ana", slide: 1, granted: [] };
    expect(acceptPresMsg(start, "ana", undefined, none)).toBe(true);
    expect(acceptPresMsg(start, "bruno", undefined, none)).toBe(false);
  });
  it("lets the presenter and pen holders draw", () => {
    const stroke: PresMsg = { t: "stroke", page: 1, s: { pts: [0, 0, 1, 1], color: "#000", w: 1 } };
    expect(acceptPresMsg(stroke, "pen", "presenter", new Set(["pen"]))).toBe(true);
    expect(acceptPresMsg(stroke, "other", "presenter", new Set(["pen"]))).toBe(false);
  });
  it("refuses a message with no known sender", () => {
    expect(acceptPresMsg({ t: "hello" }, undefined, "presenter", none)).toBe(false);
    expect(acceptPresMsg({ t: "hello" }, "anyone", "presenter", none)).toBe(true);
  });
});

describe("strokeBatches", () => {
  it("splits long drawings and keeps every stroke", () => {
    const s: Stroke = { pts: new Array(200).fill(0.5), color: "#000", w: 1 };
    const batches = strokeBatches([s, s, s, s, s, s], 4000);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches.flat().length).toBe(6);
  });
});

describe("chatAllowed", () => {
  it("reads the chat flag from the metadata", () => {
    expect(chatAllowed('{"chat":false}')).toBe(false);
    expect(chatAllowed('{"chat":true}')).toBe(true);
    expect(chatAllowed("")).toBeNull();
    expect(chatAllowed("not json")).toBeNull();
  });
});
