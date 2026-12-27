import { describe, expect, it } from "vitest";
import rust from "../../src-tauri/src/personal.rs?raw";
import { PERSONAL_KEYS } from "./personalChanged";
import { mergePersonal } from "./personalSync";

const [PREFS, MENU] = PERSONAL_KEYS;

describe("mergePersonal", () => {
  it("fills an empty account from the first device", () => {
    expect(mergePersonal({ [PREFS]: "a" }, {}, null)).toEqual({ take: {}, send: { [PREFS]: "a" } });
  });
  it("gives a new device the account's settings, whatever it had", () => {
    expect(mergePersonal({ [PREFS]: "default" }, { [PREFS]: "a", [MENU]: "m" }, null)).toEqual({ take: { [PREFS]: "a", [MENU]: "m" }, send: {} });
  });
  it("sends what changed here and takes what changed elsewhere", () => {
    const last = { [PREFS]: "a", [MENU]: "m" };
    expect(mergePersonal({ [PREFS]: "b", [MENU]: "m" }, { [PREFS]: "a", [MENU]: "n" }, last)).toEqual({ take: { [MENU]: "n" }, send: { [PREFS]: "b" } });
  });
  it("ignores keys it doesn't know and does nothing when equal", () => {
    expect(mergePersonal({ [PREFS]: "a" }, { [PREFS]: "a", other: "x" }, null)).toEqual({ take: {}, send: {} });
  });
  it("has the keys the server accepts", () => {
    for (const key of PERSONAL_KEYS) expect(rust).toContain(`"${key}"`);
  });
});
