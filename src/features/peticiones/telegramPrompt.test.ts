import { describe, expect, it } from "vitest";
import { shouldPrompt } from "./telegramPrompt";
import type { PeticionesProfile } from "./types";

const profile = (p: Partial<PeticionesProfile>): PeticionesProfile => ({
  username: "lucia",
  role: "user",
  telegram_linked: false,
  telegram_required: true,
  pending_approval: false,
  signed_in_with: "ftp",
  ...p,
});

describe("shouldPrompt", () => {
  it("asks whoever still has to link Telegram", () => {
    expect(shouldPrompt(profile({}), null)).toBe(true);
    expect(shouldPrompt(profile({}), "otra")).toBe(true);
  });

  it("stays quiet after «Más tarde», while waiting for approval and when nothing is needed", () => {
    expect(shouldPrompt(profile({}), "lucia")).toBe(false);
    expect(shouldPrompt(profile({ pending_approval: true }), null)).toBe(false);
    expect(shouldPrompt(profile({ telegram_required: false }), null)).toBe(false);
    expect(shouldPrompt(null, null)).toBe(false);
  });
});
