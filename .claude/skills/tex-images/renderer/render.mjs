// stdin: {"maxCols": n, "items": ["tex", ...]}
// stdout: {"cell": {w, h, from}, "results": [{png, cols, rows} | {error}]}
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { Resvg } from '@resvg/resvg-js';

const { maxCols, items } = JSON.parse(fs.readFileSync(0, 'utf8'));
const fg = process.env.TEX_FG || '#e8e8e8';

// Cell size in pixels from the controlling terminal's TIOCGWINSZ.
function cellSize() {
  try {
    const out = execFileSync('python3', ['-c', `
import fcntl, termios, struct, os
fd = os.open('/dev/tty', os.O_RDONLY)
r, c, x, y = struct.unpack('HHHH', fcntl.ioctl(fd, termios.TIOCGWINSZ, b'\\0' * 8))
print(x // c if c and x else 0, y // r if r and y else 0)`], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
    const [w, h] = out.trim().split(' ').map(Number);
    if (w > 0 && h > 0) return { w, h, from: 'tty' };
  } catch {}
  return { w: 16, h: 34, from: 'default' };
}

const cell = cellSize();
const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const doc = mathjax.document('', {
  InputJax: new TeX({ packages: AllPackages, formatError: (_, err) => { throw err; } }),
  OutputJax: new SVG({ fontCache: 'local' }),
});

function render(tex) {
  let svg = adaptor.innerHTML(doc.convert(tex, { display: true }));
  let exPx = cell.h * 0.42;
  const wEx = parseFloat(svg.match(/width="([\d.]+)ex"/)[1]);
  const hEx = parseFloat(svg.match(/height="([\d.]+)ex"/)[1]);
  if (wEx * exPx > maxCols * cell.w) exPx = (maxCols * cell.w) / wEx;
  const w = wEx * exPx, h = hEx * exPx;
  const cols = Math.min(maxCols, Math.ceil(w / cell.w));
  const rows = Math.min(255, Math.max(1, Math.ceil(h / cell.h)));
  const W = cols * cell.w, H = rows * cell.h;
  svg = svg
    .replace(/width="[\d.]+ex"/, `width="${w}" x="0"`)
    .replace(/height="[\d.]+ex"/, `height="${h}" y="${(H - h) / 2}"`)
    .replaceAll('currentColor', fg);
  const outer = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">${svg}</svg>`;
  return { png: new Resvg(outer).render().asPng().toString('base64'), cols, rows };
}

const results = items.map((tex) => {
  try { return render(tex); } catch (err) { return { error: String(err?.message ?? err) }; }
});
process.stdout.write(JSON.stringify({ cell, results }));
