import { describe, expect, it } from "vitest";
import { formatDuration, formatUsd, splitBlocks, toolSummary } from "../src/lib/format";

describe("format", () => {
  it("summarizes tool calls in one line", () => {
    expect(toolSummary({ name: "write_file", args: { path: "src/a.ts", content: "x" } })).toBe("src/a.ts");
    expect(toolSummary({ name: "run_command", args: { command: "npm test\necho hi" } })).toBe("npm test");
    expect(toolSummary({ name: "start_process", args: { name: "web", command: "npm start" } })).toBe("web npm start");
    expect(toolSummary({ name: "mystery", args: {} })).toBe("");
    expect(toolSummary({ name: "run_command", args: { command: 5 } })).toBe("");
  });
  it("formats durations and money", () => {
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(2500)).toBe("2.5 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.004)).toBe("<$0.01");
    expect(formatUsd(1.234)).toBe("$1.23");
  });
  it("splits prose and fenced code, including a fence still streaming", () => {
    expect(splitBlocks("Hi\n```ts\nconst a = 1;\n```\nBye")).toEqual([
      { kind: "text", text: "Hi\n" },
      { kind: "code", text: "const a = 1;", lang: "ts" },
      { kind: "text", text: "\nBye" },
    ]);
    expect(splitBlocks("Look:\n```\nopen")).toEqual([
      { kind: "text", text: "Look:\n" },
      { kind: "code", text: "open", lang: undefined },
    ]);
    expect(splitBlocks("plain")).toEqual([{ kind: "text", text: "plain" }]);
    expect(splitBlocks("")).toEqual([]);
  });
});
