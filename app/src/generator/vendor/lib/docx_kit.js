/**
 * docx_kit.js — Shared formatting primitives
 * ============================================
 * Pure docx-js helpers with no content knowledge.
 * All generators require this module.
 *
 * Exports: C, PHASE_COLOUR, FONT, SZ, SZ_H, SZ_T, W, SPACE
 *          para, mixedPara, bullet, cell, richCell, stripTables, fullHeader, labelRow, makeTable
 */
'use strict';

const {
  Paragraph, TextRun, Table, TableRow, TableCell,
  WidthType, AlignmentType, ShadingType, VerticalAlign,
  BorderStyle, TableLayoutType,
} = require('docx');

// ── Layout constants ──────────────────────────────────────────────────────────
const W    = 13680;   // content width DXA (landscape Letter, 0.75" margins)
const FONT = 'Arial';
const SZ   = 18;      // 9pt body
const SZ_H = 22;      // 11pt section headers
const SZ_T = 28;      // 14pt titles

// ── Colour palette ────────────────────────────────────────────────────────────
const C = {
  darkBlue:    '1F3864',
  medBlue:     '2E75B6',
  lightBlue:   'D5E8F0',
  teal:        '1F6B75',
  lightTeal:   'D9EEF1',
  green:       '375623',
  lightGreen:  'E2EFDA',
  orange:      'C55A11',
  lightOrange: 'FCE4D6',
  purple:      '7030A0',
  lightPurple: 'EAD1F5',
  grey:        'F2F2F2',
  white:       'FFFFFF',
};

const PHASE_COLOUR = {
  'Predict Phase':                          C.lightPurple,
  'Observe Phase':                          C.lightTeal,
  'Explain Phase':                          C.lightGreen,
  'Driving Question Board (DQB) Creation':  C.lightOrange,
  'Model Building Phase':                   C.lightBlue,
};

// ── Spacer / page break ───────────────────────────────────────────────────────
const SPACE      = () => new Paragraph({ spacing: { after: 120 }, children: [new TextRun('')] });
// A break inside a paragraph of its own gives an empty page when the page before is exactly full (15 of them on 25 Dec 2026).
// A tiny paragraph that must start a page cannot do that.
const PAGE_BREAK = () => new Paragraph({ pageBreakBefore: true, spacing: { before: 0, after: 0, line: 20, lineRule: 'exact' }, children: [new TextRun({ text: '', size: 2 })] });

// ── Paragraph helpers ─────────────────────────────────────────────────────────

function para(text, opts = {}) {
  return new Paragraph({
    alignment: opts.align || AlignmentType.LEFT,
    spacing: { after: opts.after ?? 60, before: opts.before ?? 0 },
    keepNext: !!opts.keepNext,
    keepLines: !!opts.keepLines,
    widowControl: true,                    // never one line alone at the foot or the top of a page
    children: [new TextRun({
      text,
      font: FONT,
      size:    opts.size   || SZ,
      bold:    opts.bold   || false,
      color:   opts.color  || '000000',
      italics: opts.italic || false,
    })],
  });
}

function mixedPara(runs, opts = {}) {
  return new Paragraph({
    alignment: opts.align || AlignmentType.LEFT,
    spacing: { after: opts.after ?? 60, before: opts.before ?? 0 },
    children: runs.map(r => new TextRun({
      text:    r.text,
      font:    FONT,
      size:    r.size  || opts.size || SZ,
      bold:    r.bold    || false,
      italics: r.italic  || false,
      color:   r.color   || '000000',
    })),
  });
}

function bullet(text, opts = {}) {
  return new Paragraph({
    alignment: AlignmentType.LEFT,
    spacing: { after: 30, before: 0 },
    keepNext: !!opts.keepNext,
    widowControl: true,
    indent: { left: 360, hanging: 180 },
    children: [new TextRun({
      text: '\u2013  ' + text,
      font: FONT,
      size:    opts.size  || SZ,
      bold:    opts.bold  || false,
      color:   opts.color || '000000',
      italics: opts.italic || false,
    })],
  });
}

// ── Table helpers ─────────────────────────────────────────────────────────────

function cell(content, opts = {}) {
  const {
    fill   = C.white,
    w      = null,
    span   = 1,
    vAlign = VerticalAlign.TOP,
    bold   = false,
    color  = '000000',
    size   = SZ,
    align  = AlignmentType.LEFT,
    italic = false,
    keepNext = false,
  } = opts;

  let children;
  if (typeof content === 'string') {
    if (content === '') {
      children = [para('', { size, keepNext })];
    } else {
      children = content.split('\n').map(line => {
        if (line.startsWith('• ') || line.startsWith('- ')) {
          return bullet(line.slice(2), { size, bold, color, keepNext });
        }
        return para(line, { size, bold, color, align, italic, after: 40, keepNext });
      });
    }
  } else if (Array.isArray(content)) {
    children = content;
  } else {
    children = [content];
  }

  const cellDef = {
    verticalAlign: vAlign,
    shading: { type: ShadingType.CLEAR, color: 'auto', fill },
    margins: { top: 60, bottom: 60, left: 120, right: 120 },
    children,
  };
  if (w    !== null) cellDef.width       = { size: w, type: WidthType.DXA };
  if (span  >    1) cellDef.columnSpan   = span;
  return new TableCell(cellDef);
}

/** A heading row at the top of a table: repeated on the next page, so it is never left alone at the foot of a page. */
function headRow(children) {
  return new TableRow({ children, tableHeader: true, cantSplit: true });
}

/** A content row. One that fits on a page (up to WHOLE_LINES printed lines) stays whole; only a longer one may run on to the next page. */
const WHOLE_LINES = 40;   // a page has 504 pt; two repeated heading rows take about 40 pt, a line 10.4 pt
function row(children, texts = [], widths = []) {
  const lines = (t, w) => String(t || '').split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / (w / 88))), 0);   // about 88 DXA a character at 9 pt
  return new TableRow({ children, cantSplit: texts.every((t, i) => lines(t, widths[i] || W) <= WHOLE_LINES) });
}

function fullHeader(text, fill, textColor = 'FFFFFF', size = SZ_H, numCols = 2, keepNext = true) {
  return headRow([cell(text, {
      fill, color: textColor, bold: true, size,
      align: AlignmentType.CENTER, span: numCols, w: W, keepNext,
    })]);
}

function labelRow(label, content, labelW = 3000, opts = {}) {
  return row([
    cell(label,   { fill: opts.labelFill   || C.lightBlue, bold: true, w: labelW,     size: SZ }),
    cell(content, { fill: opts.contentFill || C.white,     w: W - labelW, size: SZ }),
  ], [content], [W - labelW]);
}

function makeTable(rows, columnWidths = [W]) {
  return new Table({
    width:        { size: columnWidths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    layout:       TableLayoutType.FIXED,
    columnWidths,
    borders: {
      top:     { style: BorderStyle.SINGLE, size: 4, color: 'AAAAAA' },
      bottom:  { style: BorderStyle.SINGLE, size: 4, color: 'AAAAAA' },
      left:    { style: BorderStyle.SINGLE, size: 4, color: 'AAAAAA' },
      right:   { style: BorderStyle.SINGLE, size: 4, color: 'AAAAAA' },
      insideH: { style: BorderStyle.SINGLE, size: 2, color: 'CCCCCC' },
      insideV: { style: BorderStyle.SINGLE, size: 2, color: 'CCCCCC' },
    },
    rows,
  });
}

// The generator writes data tables as markdown ("| a | b |"). Printed raw they
// read as broken text, so render them as real nested tables. Everything else
// stays ordinary paragraphs (cell() already handles bullets and line breaks).
const isPipeRow = ln => ln.trim().startsWith('|');
const isSepRow  = ln => /^\|[\s:\-|]+\|?$/.test(ln.trim());

function richCell(text, opts) {
  const lines = String(text || '').split('\n');
  if (!lines.some(isPipeRow)) return cell(text || '', opts);
  const innerW = (opts.w || W) - 360;
  const children = [];
  let buf = [];
  const flushText = () => {
    if (buf.length) { children.push(...cell(buf.join('\n'), opts).options.children); buf = []; }
  };
  for (let i = 0; i < lines.length;) {
    if (!isPipeRow(lines[i])) { buf.push(lines[i]); i++; continue; }
    let j = i; while (j < lines.length && isPipeRow(lines[j])) j++;
    if (j - i < 2) { buf.push(lines[i]); i++; continue; }  // lone "|x| = 3" line is maths
    flushText();
    const rows = [];
    while (i < lines.length && isPipeRow(lines[i])) { if (!isSepRow(lines[i])) rows.push(lines[i]); i++; }
    const grid = rows.map(r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
    const cols = Math.max(...grid.map(r => r.length));
    const cw = Math.floor(innerW / cols);
    const widths = Array.from({ length: cols }, (_, k) => (k === cols - 1 ? innerW - cw * (cols - 1) : cw));
    children.push(makeTable(grid.map((r, ri) => new TableRow({
      cantSplit: true,
      children: widths.map((w, k) => cell(r[k] || '', {
        w, size: opts.size, bold: ri === 0, fill: ri === 0 ? C.lightBlue : C.white,
      })),
    })), widths));
    children.push(para('', { size: opts.size }));   // the one empty line after a table (Word needs a paragraph there)
    while (i < lines.length && !lines[i].trim()) i++;   // no second empty line: it pushed an empty row to the next page
  }
  flushText();
  return cell(children, opts);
}

// For narrow cells: pull pipe tables out of `text`. Returns [textWithoutTables, tablesText];
// the text keeps a "(table below)" pointer where each table was.
function stripTables(text) {
  const lines = String(text || '').split('\n');
  if (!lines.some(isPipeRow)) return [text || '', ''];
  const kept = [], tabs = [];
  for (let i = 0; i < lines.length;) {
    if (!isPipeRow(lines[i])) { kept.push(lines[i]); i++; continue; }
    const blk = [];
    while (i < lines.length && isPipeRow(lines[i])) { blk.push(lines[i]); i++; }
    if (blk.length < 2) { kept.push(...blk); continue; }   // a lone "|x| = 3" line is maths, not a table
    kept.push('(table below)');
    tabs.push(blk.join('\n'));
  }
  return [kept.join('\n'), tabs.join('\n\n')];
}

module.exports = {
  // Constants
  W, FONT, SZ, SZ_H, SZ_T, C, PHASE_COLOUR, SPACE, PAGE_BREAK,
  // Helpers
  para, mixedPara, bullet, cell, richCell, stripTables, fullHeader, headRow, row, labelRow, makeTable,
};
