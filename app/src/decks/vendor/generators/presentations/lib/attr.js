'use strict';
// Footer text for decks: read straight from config/attribution.yaml (never hardcoded here).
// Same {YEAR} rule as generators/lib/attribution.js (year: auto = current year at generation).
// Reads the YAML itself so the shared lesson-plan module is not touched (HANDOFF locked decision 8).
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { ROOT } = require('./theme');

const ATTR_PATH = process.env.ATTRIBUTION_YAML || path.join(ROOT, 'config', 'attribution.yaml');

function deckAttribution() {
  const a = yaml.load(fs.readFileSync(ATTR_PATH, 'utf8'));
  for (const k of ['slide_footer', 'lesson_footer']) if (!a[k]) throw new Error(`attribution.yaml has no '${k}' (needed by the deck builder)`);
  const year = a.year === 'auto' ? String(new Date().getFullYear()) : String(a.year);
  const fill = t => String(t).replace(/\{YEAR\}/g, year).replace(/\s+/g, ' ').trim();
  const out = { year, slideFooter: fill(a.slide_footer), lessonFooter: fill(a.lesson_footer), licenseName: a.license && a.license.name };
  // Names that carry a website, from attribution.yaml (organisations[] and license); the URLs are never printed in lesson_footer.
  out.links = {};
  for (const o of a.organisations || []) if (o && o.name && o.url) out.links[o.name] = o.url;
  if (a.license && a.license.name && a.license.url) out.links[a.license.name] = a.license.url;
  for (const k of ['slideFooter', 'lessonFooter']) if (out[k].includes('{YEAR}')) throw new Error('attribution: unreplaced {YEAR}');
  return out;
}

// [Subject] G[grade] · [SoW name] · Lesson [#]  (generated part, Overrides row 1)
function generatedFooter(meta, lessonNo) {
  return `${meta.subject} G${meta.grade} · ${meta.substrand_name} · Lesson ${lessonNo}`;
}
// Text printed on a slide. Title and last slide carry the full lesson_footer; all others the short slide_footer.
function footerText(attr, meta, lessonNo, full) {
  return `${full ? attr.lessonFooter : attr.slideFooter} · ${generatedFooter(meta, lessonNo)}`;
}

// Title/last-slide footer links (Mark, 2026-12-12, attribution.yaml lesson_footer_links: first_mention): the FIRST mention
// of "SeaVuria", "ARES Education" and the licence name is a hyperlink to its URL; later mentions are plain text; no URL
// is printed. The names and URLs come from attribution.yaml, so it stays the only source.
function linkMap(attr) {
  const map = {};
  for (const [name, url] of Object.entries(attr.links || {})) if (attr.lessonFooter.includes(name)) map[name] = url;
  return map;
}
// The footer as text runs: first mention of each linked name is a hyperlink; everything else is plain. Joined, the runs equal footerText().
function footerRuns(attr, meta, lessonNo, full, runOpts = {}) {
  const txt = footerText(attr, meta, lessonNo, full);
  const map = full ? linkMap(attr) : {};
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);
  if (!keys.length) return [{ text: txt, options: { ...runOpts } }];
  const re = new RegExp(keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const runs = [], seen = new Set(); let last = 0, m;
  while ((m = re.exec(txt))) {
    if (seen.has(m[0])) continue;   // later mentions stay plain
    seen.add(m[0]);
    if (m.index > last) runs.push({ text: txt.slice(last, m.index), options: { ...runOpts } });
    runs.push({ text: m[0], options: { ...runOpts, hyperlink: { url: map[m[0]], tooltip: map[m[0]] } } });
    last = m.index + m[0].length;
  }
  if (last < txt.length) runs.push({ text: txt.slice(last), options: { ...runOpts } });
  return runs;
}
// The URLs a full footer may link to (validator: allowed on the title and last slide only).
function attributionUrls(attr) { return new Set(Object.values(linkMap(attr))); }

module.exports = { deckAttribution, generatedFooter, footerText, footerRuns, attributionUrls };
