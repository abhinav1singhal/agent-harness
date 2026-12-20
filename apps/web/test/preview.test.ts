import { describe, expect, it } from "vitest";
import { previewView, safePreviewUrl } from "../src/lib/preview";

describe("preview", () => {
  it("only frames apps on this machine", () => {
    expect(safePreviewUrl("http://127.0.0.1:49152")).toBe("http://127.0.0.1:49152/");
    expect(safePreviewUrl("http://localhost:3000/x")).toBe("http://localhost:3000/x");
    for (const bad of ["https://evil.com", "http://evil.com:3000", "javascript:alert(1)", "http://127.0.0.1.evil.com", "file:///etc/passwd", "nonsense", ""]) {
      expect(safePreviewUrl(bad)).toBeUndefined();
    }
  });
  it("has a state for every moment", () => {
    expect(previewView(undefined)).toEqual({ kind: "none" });
    expect(previewView({ status: "starting" })).toEqual({ kind: "starting" });
    expect(previewView({ status: "running", url: "http://127.0.0.1:1/" })).toEqual({ kind: "running", url: "http://127.0.0.1:1/" });
    expect(previewView({ status: "running", url: "https://evil.com" })).toEqual({ kind: "starting" });
    expect(previewView({ status: "crashed", detail: "exit 1" })).toEqual({ kind: "crashed", detail: "exit 1" });
    expect(previewView({ status: "stopped" })).toEqual({ kind: "stopped" });
  });
});
