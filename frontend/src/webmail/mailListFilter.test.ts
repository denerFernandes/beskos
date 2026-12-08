import { describe, it, expect } from "vitest";
import { addressFilter, filterKey, selectAllFilter, type ListView } from "./mailListFilter";

const base: ListView = {
  advFilter: null, search: "", starred: false, labelKeyword: null, activeFolder: "inbox", addrFilter: "", unreadOnly: false,
};

describe("selectAllFilter", () => {
  it("selects the folder in a plain folder view", () => {
    expect(selectAllFilter(base)).toEqual({ inMailbox: "inbox" });
  });
  it("selects the label, not the folder, in a label view", () => {
    expect(selectAllFilter({ ...base, labelKeyword: "$label_7" })).toEqual({ hasKeyword: "$label_7" });
  });
  it("selects starred messages in Starred", () => {
    expect(selectAllFilter({ ...base, starred: true })).toEqual({ hasKeyword: "$flagged" });
  });
  it("uses the advanced search filter when one is active", () => {
    const adv = { from: "ana@x.com" };
    expect(selectAllFilter({ ...base, advFilter: adv, labelKeyword: "$label_7" })).toBe(adv);
  });
  it("keeps the unread and address filters", () => {
    expect(selectAllFilter({ ...base, unreadOnly: true })).toEqual({
      operator: "AND", conditions: [{ inMailbox: "inbox" }, { notKeyword: "$seen" }],
    });
    expect(selectAllFilter({ ...base, addrFilter: "a@x.com" })).toEqual(addressFilter("inbox", "a@x.com", false));
  });
  it("offers nothing for the search box or without a folder", () => {
    expect(selectAllFilter({ ...base, search: "invoice" })).toBeNull();
    expect(selectAllFilter({ ...base, activeFolder: null })).toBeNull();
  });
});

describe("addressFilter", () => {
  it("is null when no filter is on", () => {
    expect(addressFilter("inbox", "", false)).toBeNull();
  });
  it("matches to or cc", () => {
    expect(addressFilter("inbox", "a@x.com", false)).toEqual({
      operator: "AND", conditions: [{ inMailbox: "inbox" }, { operator: "OR", conditions: [{ to: "a@x.com" }, { cc: "a@x.com" }] }],
    });
  });
});

describe("filterKey", () => {
  it("changes with the search term and the filters, not with the page", () => {
    const k = filterKey({ search: "", advFilter: null, addrFilter: "", unreadOnly: false });
    expect(filterKey({ search: "inv", advFilter: null, addrFilter: "", unreadOnly: false })).not.toBe(k);
    expect(filterKey({ search: "", advFilter: { text: "x" }, addrFilter: "", unreadOnly: false })).not.toBe(k);
    expect(filterKey({ search: "", advFilter: null, addrFilter: "", unreadOnly: true })).not.toBe(k);
    expect(filterKey({ search: "", advFilter: null, addrFilter: "", unreadOnly: false })).toBe(k);
  });
});
