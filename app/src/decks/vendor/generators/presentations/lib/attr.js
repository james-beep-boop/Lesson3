'use strict';
// P1 owns the wording and mode. ATTRIBUTION_YAML can point at a pinned release
// checkout or a scratch config. A standalone worktree can use its merged copy.
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { ROOT } = require('./theme');

function deckAttribution() {
  const shared = path.resolve(ROOT, '..', 'cbe-generation-system', 'config', 'attribution.yaml');
  const source = process.env.ATTRIBUTION_YAML ||
    (fs.existsSync(shared) ? shared : path.join(ROOT, 'config', 'attribution.yaml'));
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
    if (!org?.url || start < 0) throw new Error(`${source}: missing organisation link for ${name}`);
    return { name, url: org.url, start };
  }).sort((a, b) => a.start - b.start);

  const segments = [];
  let offset = 0;
  for (const { name, url, start } of links) {
    if (start > offset) segments.push({ text: footer.slice(offset, start) });
    segments.push({ text: name, url });
    offset = start + name.length;
  }
  if (offset < footer.length) segments.push({ text: footer.slice(offset) });
  return { mode: a.mode, footer, segments };
}

module.exports = { deckAttribution };
