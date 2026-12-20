import { describe, expect, it } from "vitest";
import { nodeVersionOk } from "./check-env";

describe("nodeVersionOk", () => {
  it("accepts 22.13 and newer", () => {
    expect(nodeVersionOk("v22.13.0")).toBe(true);
    expect(nodeVersionOk("v22.23.5")).toBe(true);
    expect(nodeVersionOk("24.0.0")).toBe(true);
  });
  it("rejects older versions", () => {
    expect(nodeVersionOk("v22.12.9")).toBe(false);
    expect(nodeVersionOk("v20.18.0")).toBe(false);
  });
});
