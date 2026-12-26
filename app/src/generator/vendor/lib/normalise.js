'use strict';
/**
 * Fixed build date for Office files (coordination issue #30; Mark, 2026-12-10: NEW builds only).
 * Stamps one date, 2026-01-01T00:00:00Z, in docProps/core.xml (dcterms:created and dcterms:modified)
 * and on every ZIP entry, and renames random hyperlink relationship ids to stable ones (see canonicaliseRelIds), and changes
 * nothing else (typed notation apart: see notation.js), so the same data gives the same bytes.
 * Re-zip settings follow Lesson3's normaliseOfficeZip: DEFLATE at the default level, entry order kept,
 * no `platform` option. JSZip only.
 */
const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const notation = require('./notation');

// LibreOffice leaves rows out of the PDF when a table with "do not split this row" starts at the foot of a page. In these documents
// (found by scripts/pdf_text_check.py, which every build must pass) rows may break over two pages.
const MAY_BREAK = new Set(require('../../config/tight_pages.json').rows_may_break);
const FIXED_ISO = '2026-01-01T00:00:00Z';
const FIXED_DATE = new Date(FIXED_ISO);
const CORE_DATES = /(<dcterms:(created|modified)\b[^>]*>)[^<]*(<\/dcterms:\2>)/g;

// The docx library gives every hyperlink a random relationship id (e.g. rIdzvpt38anblp_ahdks-xuq), so the same data
// builds different bytes. Rename those ids to rIdH1, rIdH2, ... in order of appearance, in the .rels file and in the
// part that uses them. Standard ids (rId1, rId2) and everything else are left alone. Found by the repeat-build test, #30.
const RANDOM_ID = /^rId[A-Za-z0-9_-]{12,}$/;

async function canonicaliseRelIds(zip) {
  for (const name of Object.keys(zip.files)) {
    const m = /^(.*)\/_rels\/([^/]+)\.rels$/.exec(name);
    if (!m) continue;
    const partName = `${m[1]}/${m[2]}`;
    const part = zip.file(partName);
    if (!part) continue;
    let rels = await zip.file(name).async('string');
    let xml = await part.async('string');
    let n = 0;
    for (const id of [...rels.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"/g)].map(x => x[1])) {
      if (!RANDOM_ID.test(id)) continue;
      const fresh = `rIdH${++n}`;
      rels = rels.split(`Id="${id}"`).join(`Id="${fresh}"`);
      xml = xml.split(`"${id}"`).join(`"${fresh}"`);
    }
    // As bytes: JSZip encodes a long string in pieces and can cut an emoji in two (one broken link label, found 25 Dec 2026).
    if (n) { zip.file(name, Buffer.from(rels, 'utf8')); zip.file(partName, Buffer.from(xml, 'utf8')); }
  }
}

async function normaliseOfficeZip(buf) {
  const zip = await JSZip.loadAsync(buf);
  await canonicaliseRelIds(zip);
  for (const name of Object.keys(zip.files)) {                 // 2^(1/2), x_A: real raised and lowered text
    if (!notation.PART.test(name)) continue;
    const xml = await zip.file(name).async('string'), set = notation.officeXml(xml);
    if (set !== xml) zip.file(name, Buffer.from(set, 'utf8'));
  }
  const core = zip.file('docProps/core.xml');
  if (core) {
    const xml = (await core.async('string')).replace(CORE_DATES, `$1${FIXED_ISO}$3`);
    zip.file('docProps/core.xml', xml);
  }
  for (const name of Object.keys(zip.files)) {
    if (/\.xml$/.test(name) && (await zip.file(name).async('nodebuffer')).includes(Buffer.from('\ufffd'))) throw new Error(`${name}: broken character (U+FFFD)`);
  }
  zip.forEach((_p, entry) => { entry.date = FIXED_DATE; });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Write an Office file (docx/pptx buffer) with the fixed date. */
async function writeOffice(file, buf) {
  if (MAY_BREAK.has(path.basename(file, '.docx'))) {
    const zip = await JSZip.loadAsync(buf), part = zip.file('word/document.xml');
    zip.file('word/document.xml', Buffer.from((await part.async('string')).split('<w:cantSplit/>').join(''), 'utf8'));
    buf = await zip.generateAsync({ type: 'nodebuffer' });
  }
  fs.writeFileSync(file, await normaliseOfficeZip(buf));
}

module.exports = { normaliseOfficeZip, writeOffice, FIXED_ISO };
