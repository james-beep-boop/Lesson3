'use strict';
// Stamp one fixed date on an Office file (zip) so the same content gives the same bytes (coordination issue 30).
// Sets dcterms:created / dcterms:modified in docProps/core.xml and the date of every zip entry; nothing else changes.
const FIXED = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));
const FIXED_ISO = '2026-01-01T00:00:00Z';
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

async function normaliseOfficeZip(zip, opts = {}) {   // zip: a loaded JSZip; returns the same zip with dates fixed
  await canonicaliseRelIds(zip);
  const core = zip.file('docProps/core.xml');
  if (core) {
    let x = await core.async('string');
    x = x.replace(/(<dcterms:(created|modified)[^>]*>)[^<]*(<\/dcterms:\2>)/g, `$1${FIXED_ISO}$3`);
    if (opts.keywords) {   // permanent IDs (coordination issue 23), same place P1 plans for the Quick Check files
      const kw = `<cp:keywords>${String(opts.keywords).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</cp:keywords>`;
      x = /<cp:keywords[ >\/]/.test(x) ? x.replace(/<cp:keywords[^>]*\/>|<cp:keywords[^>]*>[^<]*<\/cp:keywords>/, kw) : x.replace('</cp:coreProperties>', kw + '</cp:coreProperties>');
    }
    zip.file('docProps/core.xml', x);
  }
  zip.forEach((name, f) => { f.date = FIXED; });
  return zip;
}
// zip entries are written in a fixed (sorted) order so the byte stream does not depend on insertion order
async function normaliseBuffer(buf, JSZip) {
  const zip = await normaliseOfficeZip(await JSZip.loadAsync(buf));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}
module.exports = { normaliseOfficeZip, normaliseBuffer, FIXED_ISO };
