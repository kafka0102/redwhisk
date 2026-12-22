import { describe, expect, it } from "vitest";

import { safeDecodeURIComponent } from "./safe-decode-uri";

describe("safeDecodeURIComponent", () => {
  it("decodes valid ASCII and UTF-8 percent-encoded strings", () => {
    expect(safeDecodeURIComponent("hello%20world")).toBe("hello world");
    expect(safeDecodeURIComponent("%E4%B8%AD%E6%96%87.md")).toBe("中文.md");
  });

  it("returns null instead of throwing URIError for malformed sequences", () => {
    expect(safeDecodeURIComponent("%")).toBeNull();
    expect(safeDecodeURIComponent("%ZZ")).toBeNull();
    expect(safeDecodeURIComponent("%E0%A4%A")).toBeNull();
  });
});
