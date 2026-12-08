import { describe, expect, it } from "vitest";

import {
  basenameOf,
  createLocalAttachmentId,
  inferKind,
} from "./attachment-utils";

describe("attachment-utils", () => {
  it("extracts basename across POSIX, Windows, trailing-slash, and bare paths", () => {
    expect(basenameOf("/tmp/dir/report.txt")).toBe("report.txt");
    expect(basenameOf("C:\\Users\\demo\\notes.md")).toBe("notes.md");
    expect(basenameOf("/tmp/dir/")).toBe("/tmp/dir/");
    expect(basenameOf("README")).toBe("README");
  });

  it("infers attachment kind across image, pdf, word, text, and generic", () => {
    expect(inferKind("shot.PNG")).toBe("image");
    expect(inferKind("spec.pdf")).toBe("pdf");
    expect(inferKind("proposal.docx")).toBe("word");
    expect(inferKind("handler.tsx")).toBe("text");
    expect(inferKind("archive.bin")).toBe("generic");
  });

  it("creates unique local attachment ids", () => {
    const a = createLocalAttachmentId();
    const b = createLocalAttachmentId();
    expect(a).toMatch(/^att-/);
    expect(a).not.toBe(b);
  });
});
