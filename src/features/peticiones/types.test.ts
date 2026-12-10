import { describe, expect, it } from "vitest";
import { errorMessage, isOpen, isStaffRole } from "./types";

describe("peticiones helpers", () => {
  it("only admin and owner are staff", () => {
    expect(isStaffRole("admin")).toBe(true);
    expect(isStaffRole("owner")).toBe(true);
    expect(isStaffRole("user")).toBe(false);
    expect(isStaffRole(null)).toBe(false);
  });

  it("pending and accepted are open", () => {
    expect(isOpen("pending")).toBe(true);
    expect(isOpen("accepted")).toBe(true);
    expect(isOpen("uploaded")).toBe(false);
    expect(isOpen("rejected")).toBe(false);
  });

  it("errors read the same on desktop (string) and web (Error)", () => {
    expect(errorMessage("falló")).toBe("falló");
    expect(errorMessage(new Error("falló"))).toBe("falló");
  });
});
