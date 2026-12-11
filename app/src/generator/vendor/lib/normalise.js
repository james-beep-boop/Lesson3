'use strict';
/**
 * Fixed build date for Office files (coordination issue #30; Mark, 2026-12-10: NEW builds only).
 * Stamps one date, 2026-01-01T00:00:00Z, in docProps/core.xml (dcterms:created and dcterms:modified)
 * and on every ZIP entry, and renames random hyperlink relationship ids to stable ones (see canonicaliseRelIds), and changes
 * nothing else, so the same data gives the same bytes.
 * Re-zip settings follow Lesson3's normaliseOfficeZip: DEFLATE at the default level, entry order kept,
 * no `platform` option. JSZip only.
 */
const fs = require('fs');
const JSZip = require('jszip');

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
    if (n) { zip.file(name, rels); zip.file(partName, xml); }
  }
}

async function normaliseOfficeZip(buf) {
  const zip = await JSZip.loadAsync(buf);
  await canonicaliseRelIds(zip);
  const core = zip.file('docProps/core.xml');
  if (core) {
    const xml = (await core.async('string')).replace(CORE_DATES, `$1${FIXED_ISO}$3`);
    zip.file('docProps/core.xml', xml);
  }
  zip.forEach((_p, entry) => { entry.date = FIXED_DATE; });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Write an Office file (docx/pptx buffer) with the fixed date. */
async function writeOffice(file, buf) {
  fs.writeFileSync(file, await normaliseOfficeZip(buf));
}

module.exports = { normaliseOfficeZip, writeOffice, FIXED_ISO };
