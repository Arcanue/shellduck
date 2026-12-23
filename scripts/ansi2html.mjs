#!/usr/bin/env node
// Convert a `tmux capture-pane -e` dump (stdin) into a standalone HTML page that looks like a terminal.
// Used by scripts/shot.sh to make PNG screenshots for UI work.
import fs from 'node:fs';

const input = fs.readFileSync(0, 'utf8');
const BG = process.env.BG ?? '#16161e';
const FG = process.env.FG ?? '#c0caf5';
const FONT = process.env.FONT ?? 'JetBrainsMono Nerd Font';

const base16 = [
  '#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
  '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5',
];
function xterm256(n) {
  if (n < 16) return base16[n];
  if (n < 232) {
    n -= 16;
    const v = [0, 95, 135, 175, 215, 255];
    return `rgb(${v[Math.floor(n / 36)]},${v[Math.floor(n / 6) % 6]},${v[n % 6]})`;
  }
  const g = 8 + (n - 232) * 10;
  return `rgb(${g},${g},${g})`;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
let st = { fg: null, bg: null, bold: false, dim: false, italic: false, ul: false, inv: false };
const reset = () => ({ fg: null, bg: null, bold: false, dim: false, italic: false, ul: false, inv: false });

function apply(params) {
  const p = params.length ? params.split(';').map(Number) : [0];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === 0) st = reset();
    else if (c === 1) st.bold = true;
    else if (c === 2) st.dim = true;
    else if (c === 3) st.italic = true;
    else if (c === 4) st.ul = true;
    else if (c === 7) st.inv = true;
    else if (c === 22) (st.bold = false), (st.dim = false);
    else if (c === 23) st.italic = false;
    else if (c === 24) st.ul = false;
    else if (c === 27) st.inv = false;
    else if (c >= 30 && c <= 37) st.fg = base16[c - 30];
    else if (c >= 90 && c <= 97) st.fg = base16[c - 90 + 8];
    else if (c >= 40 && c <= 47) st.bg = base16[c - 40];
    else if (c >= 100 && c <= 107) st.bg = base16[c - 100 + 8];
    else if (c === 39) st.fg = null;
    else if (c === 49) st.bg = null;
    else if (c === 38 || c === 48) {
      let col;
      if (p[i + 1] === 2) (col = `rgb(${p[i + 2]},${p[i + 3]},${p[i + 4]})`), (i += 4);
      else if (p[i + 1] === 5) (col = xterm256(p[i + 2])), (i += 2);
      if (c === 38) st.fg = col;
      else st.bg = col;
    }
  }
}

let html = '';
const LH = 18;
let open = false;
const lines = input.replace(/\n$/, '').split('\n');
for (const line of lines) {
  const start = html.length;
  const re = /\x1b\[([0-9;]*)m|\x1b\][^\x07]*\x07|([^\x1b]+)/g;
  let m;
  while ((m = re.exec(line))) {
    if (m[1] !== undefined) apply(m[1]);
    else if (m[2] !== undefined) {
      let fg = st.fg ?? FG;
      let bg = st.bg;
      if (st.inv) [fg, bg] = [bg ?? BG, fg];
      const css = [`color:${fg}`];
      if (bg) css.push(`background:${bg}`);
      if (st.bold) css.push('font-weight:bold');
      if (st.dim) css.push('opacity:.6');
      if (st.italic) css.push('font-style:italic');
      if (st.ul) css.push('text-decoration:underline');
      html += `<span style="${css.join(';')}">${esc(m[2])}</span>`;
    }
  }
  html = html.slice(0, start) + `<div class="l">${html.slice(start) || ' '}</div>`;
  st = reset();
}
void open;

process.stdout.write(`<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;background:${BG}}
pre{margin:0;padding:14px 16px;font-family:'${FONT}',monospace;font-size:15px;line-height:1.2;color:${FG};white-space:pre;font-variant-ligatures:none}
pre span{display:inline}
.l{height:${LH}px;line-height:${LH}px;overflow:hidden}
pre{line-height:${LH}px}
</style><pre>${html}</pre>`);
