export interface Span {
  text: string;
  fg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
}

const COLORS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
type Style = Omit<Span, "text">;

function applySgr(style: Style, codes: number[]): Style {
  let s = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i]!;
    if (c === 0) s = {};
    else if (c === 1) s.bold = true;
    else if (c === 2) s.dim = true;
    else if (c === 3) s.italic = true;
    else if (c === 4) s.underline = true;
    else if (c === 22) { s.bold = false; s.dim = false; }
    else if (c === 23) s.italic = false;
    else if (c === 24) s.underline = false;
    else if (c >= 30 && c <= 37) s.fg = COLORS[c - 30];
    else if (c >= 90 && c <= 97) s.fg = `bright-${COLORS[c - 90]}`;
    else if (c === 39) s.fg = undefined;
    else if (c === 38 || c === 48) i += codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0; // 256 and truecolor: skip the values
  }
  return s;
}

/** Remove what a plain screen cannot show: other escape sequences, and lines overwritten with \r (progress bars). */
function cleanLines(text: string): string {
  return text
    .replace(/\u001b\][^\u0007\u001b]*(\u0007|\u001b\\)/g, "") // OSC (titles, links)
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => {
      const i = line.lastIndexOf("\r");
      return i === -1 ? line : line.slice(i + 1);
    })
    .join("\n");
}

/** Turn text with colour codes into styled spans. Carries style across calls through the returned `end`. */
export function parseAnsi(input: string, start: Style = {}): { spans: Span[]; end: Style } {
  const text = cleanLines(input);
  const spans: Span[] = [];
  let style = start;
  let last = 0;
  const re = /\u001b\[([0-9;?]*)([A-Za-z])/g;
  const push = (t: string) => {
    if (t) spans.push({ text: t, ...style });
  };
  for (let m = re.exec(text); m; m = re.exec(text)) {
    push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] === "m") style = applySgr(style, m[1] ? m[1].split(";").map((n) => Number(n) || 0) : [0]);
  }
  push(text.slice(last));
  return { spans, end: style };
}

export function stripAnsi(s: string): string {
  return parseAnsi(s).spans.map((x) => x.text).join("");
}
