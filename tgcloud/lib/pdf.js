// Minimal dependency-free PDF writer for the "your words" table.
// The serverless runtime has no npm packages (so no reportlab/pdfkit), so this
// emits a tiny PDF by hand: built-in Helvetica, WinAnsi text, a wrapped table
// with a repeating header row. Non-Latin characters become "?".

const PAGE_W = 612, PAGE_H = 792;
const MARGIN_X = 36, MARGIN_TOP = 43, MARGIN_BOTTOM = 43;
const COLS = [79.2, 237.6, 111.6, 111.6]; // Word, Definition, Synonyms, Antonyms
const HEADERS = ['Word', 'Definition', 'Synonyms', 'Antonyms'];
const PAD = 6, FONT = 9, LEADING = 12, MAX_LINES = 40;

// Helvetica advance widths for ASCII 32..126 (units per 1000 em)
const W = [
  278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
  556,556,556,556,556,556,556,556,556,556,
  278,278,584,584,584,556,1015,
  667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,
  278,278,278,469,556,333,
  556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,
  334,260,334,584,
];

const WINANSI = { '€':0x80,'…':0x85,'‘':0x91,'’':0x92,'“':0x93,'”':0x94,'•':0x95,'–':0x96,'—':0x97,'™':0x99 };
// Helvetica advance widths for the mapped WinAnsi bytes above (units per 1000 em).
const WINANSI_W = { 0x80:556, 0x85:1000, 0x91:222, 0x92:222, 0x93:333, 0x94:333, 0x95:350, 0x96:556, 0x97:1000, 0x99:1000 };

function clean(text) {
  let out = '';
  for (const ch of String(text ?? '')) {
    const c = ch.codePointAt(0);
    if (WINANSI[ch]) out += String.fromCharCode(WINANSI[ch]);
    else if (c === 9 || c === 10 || c === 13) out += ' ';
    else if (c >= 32 && c < 127) out += ch;
    else if (c >= 160 && c <= 255) out += ch;
    else out += '?';
  }
  return out;
}

const charW = (ch) => {
  const c = ch.charCodeAt(0);
  const w = (c >= 32 && c <= 126) ? W[c - 32] : (WINANSI_W[c] ?? 556);
  return w * FONT / 1000;
};
const strW = (s, scale = 1) => [...s].reduce((a, ch) => a + charW(ch), 0) * scale;

function wrap(text, maxW, scale = 1) {
  const lines = [];
  let line = '';
  const push = () => { if (line) lines.push(line); line = ''; };
  for (let word of clean(text).split(/ +/).filter(Boolean)) {
    // break words wider than the column
    while (strW(word, scale) > maxW) {
      let i = 1;
      while (i < word.length && strW(word.slice(0, i + 1), scale) <= maxW) i++;
      push();
      lines.push(word.slice(0, i));
      word = word.slice(i);
    }
    const candidate = line ? line + ' ' + word : word;
    if (strW(candidate, scale) <= maxW) line = candidate;
    else { push(); line = word; }
  }
  push();
  if (!lines.length) return [clean('\u2014')];
  if (lines.length <= MAX_LINES) return lines;
  const cut = lines.slice(0, MAX_LINES); // absurdly long cell: show an ellipsis, not a silent cut
  cut[MAX_LINES - 1] = cut[MAX_LINES - 1].slice(0, -3) + '...';
  return cut;
}

const esc = (s) => s.replace(/([\\()])/g, '\\$1');
const num = (n) => n.toFixed(2);
const BOLD_SCALE = 1.06; // Helvetica-Bold glyphs are slightly wider than regular Helvetica

export function buildWordsPdf(entries) {
  const innerW = COLS.map((c) => c - 2 * PAD);
  const pages = [];
  let ops = [];
  let y = 0;

  const rect = (x, yy, w, h, rgb) => ops.push(`${rgb} rg ${num(x)} ${num(yy)} ${num(w)} ${num(h)} re f`);
  const box = (x, yy, w, h) => ops.push(`0.8 G 0.5 w ${num(x)} ${num(yy)} ${num(w)} ${num(h)} re S`);
  const text = (font, size, rgb, x, yy, s) =>
    ops.push(`BT /${font} ${size} Tf ${rgb} rg ${num(x)} ${num(yy)} Td (${esc(s)}) Tj ET`);

  // Wrap every cell and work out the row height (word column is rendered bold).
  const measureRow = (cells, header) => {
    const lines = cells.map((c, i) => (header ? [c] : wrap(c, innerW[i], i === 0 ? BOLD_SCALE : 1)));
    const h = Math.max(...lines.map((l) => l.length)) * LEADING + 2 * PAD - (LEADING - FONT);
    return { lines, h };
  };

  const placeRow = (cells, header, shaded) => {
    const { lines, h } = measureRow(cells, header);
    if (!header && y - h < MARGIN_BOTTOM) newPage();
    let x = MARGIN_X;
    lines.forEach((ls, i) => {
      if (header) rect(x, y - h, COLS[i], h, '0.173 0.243 0.314');
      else if (shaded) rect(x, y - h, COLS[i], h, '0.961 0.961 0.961');
      box(x, y - h, COLS[i], h);
      const isBold = header || i === 0;
      ls.forEach((l, k) => {
        text(isBold ? 'F2' : 'F1', header ? 10 : FONT,
             header ? '1 1 1' : '0 0 0',
             x + PAD, y - PAD - FONT - k * LEADING, l);
      });
      x += COLS[i];
    });
    y -= h;
  };

  const dateLabel = new Date().toISOString().slice(0, 10);
  const countLabel = `${entries.length} ${entries.length === 1 ? 'word' : 'words'}`;

  function newPage(first = false) {
    if (ops.length) pages.push(ops.join('\n'));
    ops = [];
    y = PAGE_H - MARGIN_TOP;
    if (first) {
      const title = clean('Word Wise \u2014 Your Words');
      const tw = strW(title, BOLD_SCALE) * (18 / FONT);
      text('F2', 18, '0 0 0', (PAGE_W - tw) / 2, y - 18, title);
      y -= 24;
      const subtitle = clean(`Exported ${dateLabel} \u00B7 ${countLabel}`);
      const sw = strW(subtitle);
      text('F1', FONT, '0.4 0.4 0.4', (PAGE_W - sw) / 2, y - FONT, subtitle);
      y -= FONT + 14;
    }
    placeRow(HEADERS, true, false);
  }

  newPage(true);
  entries.forEach((e, i) => {
    placeRow([
      e.word,
      e.definition,
      (e.synonyms || []).join(', ') || '\u2014',
      (e.antonyms || []).join(', ') || '\u2014',
    ], false, i % 2 === 1);
  });
  pages.push(ops.join('\n'));

  // Stamp centered page numbers in the bottom margin now that the total is known.
  const totalPages = pages.length;
  for (let i = 0; i < totalPages; i++) {
    const label = `Page ${i + 1} of ${totalPages}`;
    const lw = strW(label) * (8 / FONT);
    pages[i] += `\nBT /F1 8 Tf 0.45 0.45 0.45 rg ${num((PAGE_W - lw) / 2)} ${num(MARGIN_BOTTOM / 2 - 4)} Td (${esc(label)}) Tj ET`;
  }

  // ---- serialize (every char is <= 0xFF, so 1 char == 1 byte) ----
  const objs = [];
  const n = pages.length;
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Count ${n} /Kids [${pages.map((_, i) => `${5 + 2 * i} 0 R`).join(' ')}] >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((content, i) => {
    objs[5 + 2 * i] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + 2 * i} 0 R >>`;
    objs[6 + 2 * i] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}
