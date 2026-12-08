import { describe, it, expect } from "vitest";
import * as locales from "@blocknote/core/locales";
import { blockNoteDictionary } from "./wikiDictionary";
import { SUPPORTED } from "../i18n/supported";

describe("blockNoteDictionary", () => {
  it("maps interface languages onto BlockNote's dictionaries", () => {
    expect(blockNoteDictionary("pt-BR")).toBe(locales.pt);
    expect(blockNoteDictionary("pt-PT")).toBe(locales.pt);
    expect(blockNoteDictionary("de")).toBe(locales.de);
    expect(blockNoteDictionary("nb")).toBe(locales.no);
    expect(blockNoteDictionary("zh-CN")).toBe(locales.zh);
    expect(blockNoteDictionary("ar")).toBe(locales.ar);
  });

  it("falls back to English where BlockNote has no dictionary", () => {
    expect(blockNoteDictionary("cs")).toBe(locales.en);
    expect(blockNoteDictionary("sv")).toBe(locales.en);
    expect(blockNoteDictionary("xx")).toBe(locales.en);
  });

  it("gives every supported language a dictionary", () => {
    for (const lang of SUPPORTED) expect(blockNoteDictionary(lang).slash_menu).toBeDefined();
  });
});
