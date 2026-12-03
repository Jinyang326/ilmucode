import { describe, it, expect } from "vitest";
import { passwordRequirements, passwordMeetsRules } from "./loginRules";

describe("password rules", () => {
  it("accepts a strong password", () => {
    expect(passwordMeetsRules("Creator123")).toBe(true);
    expect(passwordMeetsRules("Creator!pass")).toBe(true);
  });
  it("rejects short, all-lower, all-upper, letter-only", () => {
    expect(passwordMeetsRules("cre123")).toBe(false);
    expect(passwordMeetsRules("creatorpass")).toBe(false);
    expect(passwordMeetsRules("CREATORPASS")).toBe(false);
    expect(passwordMeetsRules("CreatorPass")).toBe(false);
  });
  it("requirements list marks each rule", () => {
    const r = passwordRequirements("ab");
    expect(r.find((x) => x.label.includes("8 characters"))?.ok).toBe(false);
    expect(r.find((x) => x.label.includes("upper"))?.ok).toBe(false);
    expect(r.find((x) => x.label.includes("lower"))?.ok).toBe(true);
    expect(r.find((x) => x.label.includes("number or symbol"))?.ok).toBe(false);
  });
});
