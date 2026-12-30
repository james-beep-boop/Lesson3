'use strict';
// Text measurement with real Calibri-compatible metrics (Carlito), so "will it fit" decisions match what PowerPoint/LibreOffice
// will draw. HarfBuzz as WebAssembly (harfbuzzjs) places the letters: it runs on every processor. Until 30 December 2026 this was
// @napi-rs/canvas, whose binary stops with "illegal instruction" on a processor without AVX2 (Celeron N5105 of the school servers).
// The widths are exactly the same (test_measure.js).
const fs = require('fs');
const path = require('path');
const os = require('os');

const FONT_DIRS = [path.join(os.homedir(), '.fonts', 'carlito'), '/usr/share/fonts/truetype/crosextra'];
const FACES = ['Regular', 'Bold', 'Italic', 'BoldItalic'];

// The library's own start needs a promise; the slide builder measures without waiting. Its WebAssembly file is started here directly.
const hb = (() => {
  const stop = () => { throw new Error('HarfBuzz stopped'); };
  const grow = size => { try { hbExports.memory.grow(Math.max(0, Math.ceil((size - hbExports.memory.buffer.byteLength) / 65536))); return 1; } catch { return 0; } };
  const module = new WebAssembly.Module(fs.readFileSync(require.resolve('harfbuzzjs/hb.wasm')));
  const hbExports = new WebAssembly.Instance(module, {
    wasi_snapshot_preview1: { proc_exit: stop },
    env: { _abort_js: stop, _setitimer_js: () => 0, _emscripten_runtime_keepalive_clear: () => {}, emscripten_resize_heap: grow },
  }).exports;
  hbExports.__wasm_call_ctors();
  return hbExports;
})();

const fonts = {};
function font(name) {
  if (fonts[name]) return fonts[name];
  // A later folder wins, and a missing style is an error: another font would measure differently.
  const file = FONT_DIRS.map(d => path.join(d, `Carlito-${name}.ttf`)).filter(p => fs.existsSync(p)).pop();
  if (!file) throw new Error(`Carlito-${name}.ttf not found (needed for text measurement): looked in ${FONT_DIRS.join(', ')}`);
  const bytes = fs.readFileSync(file), at = hb.malloc(bytes.length);
  new Uint8Array(hb.memory.buffer).set(bytes, at);
  const blob = hb.hb_blob_create(at, bytes.length, 2, 0, 0), face = hb.hb_face_create(blob, 0);
  return (fonts[name] = { font: hb.hb_font_create(face), upem: hb.hb_face_get_upem(face) });
}

// Kerning looks only at letters of one script. Digits, spaces and signs belong to the letters before them.
const scriptOf = c => (/\p{Script=Common}|\p{Script=Inherited}/u.test(c) ? '' : /\p{Script=Latin}/u.test(c) ? 'Latin' : /\p{Script=Greek}/u.test(c) ? 'Greek' : 'other');
function runs(text) {
  if (!/[^\0-\u024f]/.test(text)) return [text];
  const out = [];
  let run = '', script = '';
  for (const c of text) {
    const s = scriptOf(c);
    if (s && script && s !== script) { out.push(run); run = ''; }
    if (s) script = s;
    run += c;
  }
  return run ? [...out, run] : out;
}

function advance(f, text) {
  const buffer = hb.hb_buffer_create(), at = hb.malloc(text.length * 2 + 4);
  const codes = new Uint16Array(hb.memory.buffer, at, text.length);
  for (let i = 0; i < text.length; i++) codes[i] = text.charCodeAt(i);
  hb.hb_buffer_add_utf16(buffer, at, text.length, 0, text.length);
  hb.hb_buffer_guess_segment_properties(buffer);
  hb.hb_shape(f.font, buffer, 0, 0);
  const n = hb.hb_buffer_get_length(buffer), places = new Int32Array(hb.memory.buffer, hb.hb_buffer_get_glyph_positions(buffer, 0), n * 5);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += places[i * 5];
  hb.hb_buffer_destroy(buffer);
  hb.free(at);
  return sum;
}

function widthIn(text, pt, bold, italic) {
  const f = font(FACES[(bold ? 1 : 0) + (italic ? 2 : 0)]);
  // Like the canvas before: every line is rounded to hundredths, and the lines of a text with line breaks are added up.
  const line = part => Math.fround(Math.round(runs(part).reduce((sum, run) => sum + advance(f, run), 0) * pt / f.upem * 100) / 100);
  return String(text).split('\n').reduce((sum, part) => Math.fround(sum + line(part)), 0) / 72;
}
// Greedy word wrap -> number of lines in a box of widthIn inches (inner width).
function lineCount(text, pt, boxW, bold, italic) {
  let lines = 0;
  for (const para of String(text).split('\n')) {
    const words = para.split(/[^\S\u00a0]+/).filter(Boolean);   // a no-break space holds its two sides together
    if (!words.length) { lines += 1; continue; }
    let cur = '', n = 1;
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (widthIn(t, pt, bold, italic) <= boxW) cur = t;
      else { if (cur) n++; cur = w; }
    }
    lines += n;
  }
  return lines;
}
const LINE = 1.2; // line height multiple used by PowerPoint for Calibri
function heightIn(text, pt, boxW, bold, italic) { return lineCount(text, pt, boxW, bold, italic) * pt * LINE / 72; }

module.exports = { widthIn, lineCount, heightIn, LINE };
