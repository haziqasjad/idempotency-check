// Draw terminal text (with the few ANSI colours the reports use) as an SVG image, so the
// README can show real demo output as a picture that stays crisp at any size.
const PALETTE: Record<string, string> = {
  "0": "#c9d1d9", // reset
  "1": "#ffffff", // bold (drawn as bright white)
  "31": "#ff7b72", // Unsafe
  "32": "#7ee787", // Safe
  "33": "#e3b341", // Safe only with a key
  "35": "#d2a8ff", // Allowed by the draft but risky
  "90": "#8b949e", // Not testable, dim text
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

interface Span { text: string; color: string; bold: boolean }

function spans(line: string): Span[] {
  const out: Span[] = [];
  let color = PALETTE["0"]!;
  let bold = false;
  for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
    const m = part.match(/^\x1b\[([0-9;]*)m$/);
    if (m) {
      for (const code of (m[1] || "0").split(";")) {
        if (code === "0") { color = PALETTE["0"]!; bold = false; }
        else if (code === "1") bold = true;
        else if (PALETTE[code]) color = PALETTE[code]!;
      }
    } else if (part) out.push({ text: part, color, bold });
  }
  return out;
}

export function terminalSvg(text: string, title = "idempotency-check", windowTitle = ""): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  const charW = 8.6, lineH = 19, padX = 22, top = 46;
  const cols = Math.max(...lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, "").length), 40);
  const width = Math.ceil(cols * charW + padX * 2);
  const height = top + lines.length * lineH + 16;
  const body = lines.map((line, i) => {
    const tspans = spans(line).map((s) => `<tspan fill="${s.color}"${s.bold ? ' font-weight="bold"' : ""}>${esc(s.text)}</tspan>`).join("");
    return `<text x="${padX}" y="${top + i * lineH}" xml:space="preserve">${tspans}</text>`;
  }).join("\n  ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(title)}">
  <title>${esc(title)}</title>
  <rect width="100%" height="100%" rx="10" fill="#0d1117"/>
  <circle cx="20" cy="18" r="6" fill="#ff5f56"/><circle cx="40" cy="18" r="6" fill="#ffbd2e"/><circle cx="60" cy="18" r="6" fill="#27c93f"/>
  ${windowTitle ? `<text x="${width / 2}" y="23" text-anchor="middle" font-family="-apple-system, Segoe UI, Helvetica, Arial, sans-serif" font-size="13" fill="#8b949e">${esc(windowTitle)}</text>` : ""}
  <g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="14">
  ${body}
  </g>
</svg>
`;
}
