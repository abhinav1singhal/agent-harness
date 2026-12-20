import { describe, expect, it } from "vitest";
import { parseAnsi, stripAnsi } from "../src/lib/ansi";

describe("ansi", () => {
  it("colours and resets", () => {
    const { spans } = parseAnsi("a \u001b[31mred\u001b[0m b \u001b[1;32mgo\u001b[22m!");
    expect(spans).toEqual([
      { text: "a " },
      { text: "red", fg: "red" },
      { text: " b " },
      { text: "go", fg: "green", bold: true },
      { text: "!", fg: "green", bold: false, dim: false },
    ]);
  });
  it("carries style across chunks", () => {
    const a = parseAnsi("\u001b[33mwarn");
    const b = parseAnsi(" more\u001b[0m done", a.end);
    expect(b.spans[0]).toEqual({ text: " more", fg: "yellow" });
    expect(b.spans[1]).toEqual({ text: " done" });
  });
  it("drops other escape sequences instead of showing garbage", () => {
    expect(stripAnsi("\u001b[2K\u001b[1Gready\u001b]0;title\u0007 ok\u001b[?25h")).toBe("ready ok");
  });
  it("shows only the last state of a line that was overwritten (progress bars)", () => {
    expect(stripAnsi("10%\r50%\r100%\ndone\n")).toBe("100%\ndone\n");
    expect(stripAnsi("line one\r\nline two")).toBe("line one\nline two");
  });
  it("skips 256-colour and truecolour values without breaking the text", () => {
    expect(stripAnsi("\u001b[38;5;200mpink\u001b[0m \u001b[38;2;1;2;3mrgb\u001b[0m")).toBe("pink rgb");
  });
  it("keeps plain text and unknown codes harmless", () => {
    expect(parseAnsi("plain").spans).toEqual([{ text: "plain" }]);
    expect(stripAnsi("\u001b[99mx")).toBe("x");
  });
});
