import { describe, it, expect } from "vitest";
import { stripCodeFences } from "./ilmu";

describe("stripCodeFences", () => {
  it("removes json code fences", () => {
    expect(stripCodeFences('```json\n{"terms":[]}\n```')).toBe('{"terms":[]}');
  });
  it("leaves plain json untouched", () => {
    expect(stripCodeFences('{"terms":[]}')).toBe('{"terms":[]}');
  });
});
