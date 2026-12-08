import { describe, expect, it } from "vitest";
import { roomFromCode } from "./meetCode";

describe("roomFromCode", () => {
  it("keeps a bare code", () => {
    expect(roomFromCode("  beskos-1a2b3c4d ")).toBe("beskos-1a2b3c4d");
  });
  it("takes the room from a pasted link", () => {
    expect(roomFromCode("https://app.example.com/j/beskos-1a2b3c4d")).toBe("beskos-1a2b3c4d");
    expect(roomFromCode("https://app.example.com/room/beskos-1a2b3c4d?audio=1")).toBe("beskos-1a2b3c4d");
    expect(roomFromCode("app.example.com/mail/meet/beskos-1a2b3c4d/")).toBe("beskos-1a2b3c4d");
  });
  it("gives nothing for an empty input", () => {
    expect(roomFromCode("   ")).toBe("");
  });
});
