'use strict';
// Use the merged P1 config by default. Historical replay can select its pinned copy.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { ROOT } = require('./theme');

function deckAttribution() {
  const source = process.env.ATTRIBUTION_YAML || path.join(ROOT, 'config', 'attribution.yaml');
  const a = yaml.load(fs.readFileSync(source, 'utf8'));
  if (!['draft', 'final'].includes(a?.mode)) throw new Error(`${source}: expected attribution mode draft or final`);
  const template = a.file_footer?.[a.mode];
  if (typeof template !== 'string' || !template.trim()) {
    throw new Error(`${source}: missing file_footer.${a.mode}`);
  }
  const year = a.year === 'auto' ? new Date().getFullYear() : a.year;
  if (!/^\d{4}$/.test(String(year))) throw new Error(`${source}: invalid attribution year`);
  const footer = template.replace(/\{YEAR\}/g, String(year)).trim();
  const names = ['SeaVuria', 'ARES Education'];
  const links = names.map(name => {
    const org = a.organisations?.find(org => org.name === name);
    const start = footer.indexOf(name);
    if (start < 0) return null;
    if (!org?.url) throw new Error(`${source}: missing organisation link for ${name}`);
    return { name, url: org.url, start };
  }).filter(Boolean).sort((a, b) => a.start - b.start);

  const segments = [];
  let offset = 0;
  for (const { name, url, start } of links) {
    if (start > offset) segments.push({ text: footer.slice(offset, start) });
    segments.push({ text: name, url });
    offset = start + name.length;
  }
  if (offset < footer.length) segments.push({ text: footer.slice(offset) });
  const slideLines = [[]];
  for (const segment of segments) {
    // The draft restriction occupies its own line. Keep the linked name runs intact.
    const parts = a.mode === 'draft' ? segment.text.split(/ · (?=© )/) : [segment.text];
    parts.forEach((text, i) => {
      if (i) slideLines.push([]);
      if (text) slideLines.at(-1).push({ ...segment, text });
    });
  }
  // On a slide "SeaVuria and ARES partner schools" is plain text; both names are linked in the copyright
  // line (SeaVuria, 25 Dec 2026). Documents keep the link on the first mention.
  if (slideLines.length > 1) {
    slideLines[0] = [{ text: slideLines[0].map(s => s.text).join('') }];
    const last = slideLines.at(-1).map(s => s.text).join('');
    const runs = [];
    let at = 0;
    for (const { name, url, start } of links.map(l => ({ ...l, start: last.indexOf(l.name) })).filter(l => l.start >= 0)
      .sort((x, y) => x.start - y.start)) {
      if (start > at) runs.push({ text: last.slice(at, start) });
      runs.push({ text: name, url });
      at = start + name.length;
    }
    if (at < last.length) runs.push({ text: last.slice(at) });
    slideLines[slideLines.length - 1] = runs;
  }
  return { mode: a.mode, footer, segments, slideLines };
}

module.exports = { deckAttribution };
