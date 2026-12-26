'use strict';
/**
 * typed_drawing.js - finds diagrams and tables typed with characters ("|", "+---+", "⎛ 3 ⎞", "||||/").
 *
 * Why (P0 brief 20261225T064045Z-P1, part C): teachers reported them. They break when the font or the column width
 * changes. Draw a picture, use a table on its own lines (docx_kit.js richCell makes a Word table), or say it in words.
 *
 * Used by lesson_contract.js checkModule(), so validate_corpus.js reports it and no document can be rendered with one.
 * CBE_ALLOW_TYPED_DRAWINGS=1 turns it off (only for re-rendering archived modules). Rules: config/typed_drawings.json,
 * shared with scripts/check_typed_drawings.py (materials, checks, Word and PowerPoint files).
 */
const path = require('path');
const { rules } = require(path.join(__dirname, '..', '..', 'config', 'typed_drawings.json'));
const RULES = rules.map(r => ({ ...r, rx: new RegExp(r.pattern) }));
const SKIP_KEYS = new Set(['resourceLinks', 'documents', 'outputDir', 'filePrefix', 'aresKeywords', 'unitId', 'lessonId']);
const isRow = l => /^\s*\|.*\|\s*$/.test(l);
const bars = l => l.trim().split('|').length - 1;

/** The lines of a text without its real tables. */
function withoutTables(text) {
  const lines = text.split('\n'), out = [];
  for (let i = 0; i < lines.length;) {
    if (!isRow(lines[i])) { out.push(lines[i++]); continue; }
    let j = i;
    while (j < lines.length && isRow(lines[j])) j++;
    const block = lines.slice(i, j);
    if (block.length < 2 || !block.every(l => bars(l) === bars(block[0]))) out.push(...block);
    i = j;
  }
  return out;
}

function findTyped(text) {
  const hits = [];
  for (const line of withoutTables(text)) {
    for (const r of RULES) {
      if (r.minBars && bars(line) < r.minBars) continue;
      const m = r.rx.exec(line);
      if (m) { hits.push({ rule: r.name, context: line.slice(Math.max(0, m.index - 25), m.index + 45) }); break; }
    }
  }
  return hits;
}

function checkTyped(module) {
  const out = [];
  (function walk(v, p) {
    if (typeof v === 'string') for (const h of findTyped(v)) out.push({ path: p, ...h });
    else if (v && typeof v === 'object') {
      for (const k of Object.keys(v)) if (!SKIP_KEYS.has(k)) walk(v[k], Array.isArray(v) ? `${p}[${k}]` : p ? `${p}.${k}` : k);
    }
  })(module, '');
  return out;
}

module.exports = { findTyped, checkTyped };
