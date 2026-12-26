/**
 * attribution.js — attribution & licensing text for every generated output
 * =========================================================================
 * Single source of truth: config/attribution.yaml. Never hardcode the text.
 * ATTRIBUTION_YAML=<path> reads another copy (scratch final-mode proof).
 * {YEAR} = `year` in the yaml (fixed at 2026 since 24 Dec 2026).
 *
 * Three levels (MaryMargaret Welch, "Attribution: Final Text for Each Level",
 * 2026-12-15); `mode: draft | final` in the yaml selects the text:
 *   - substrandHeaderParas(): Level 2 sub-strand header, top of the Lesson
 *     Sequence only (after the title).
 *   - fileFooter(): Level 3 one-line Word page footer (every page) for every
 *     document, Lesson Sequences included (24 Dec 2026).
 *   - attribution().footer + footerSegments(): the same line for the Answer Key html.
 *   - slideSegments(): the same line for the first and the last Quick Check slide.
 *   - creditsParas(): Level 1 credits page (scripts/build_credits.js).
 * The old full block is no longer placed on any document.
 * Links (Mark, 2026-12-15): the names are the links, no printed URL is added.
 * First mention of each name / the licence / "About and Credits" (if
 * credits_url is set) in a line (header: across both lines; credits: across
 * the page) is a hyperlink. Mirrors scripts/attribution_ooxml.py.
 */
'use strict';

const fs   = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const { Paragraph, TextRun, ExternalHyperlink, Footer, AlignmentType } = require('docx');

const ATTR_PATH = process.env.ATTRIBUTION_YAML
  || path.join(__dirname, '..', '..', 'config', 'attribution.yaml');
const MODES = ['draft', 'final'];
const CREDITS_LINK_TEXT = 'About and Credits';

let _cache = null;
function attribution() {
  if (_cache) return _cache;
  const a = yaml.load(fs.readFileSync(ATTR_PATH, 'utf8'));
  const mode = a.mode;
  if (!MODES.includes(mode)) throw new Error(`attribution: mode must be draft or final, not ${JSON.stringify(mode)}`);
  const year = a.year === 'auto' ? String(new Date().getFullYear()) : String(a.year);
  const fill = t => String(t).replace(/\{YEAR\}/g, year).split(/\s+/).filter(Boolean).join(' ');
  const pick = v => (v && typeof v === 'object' ? v[mode] : v);
  const c = a.credits;
  const how = c.how_to_use[mode];
  _cache = {
    mode,
    year,
    license: a.license,
    organisations: a.organisations || [],
    creditsUrl: a.credits_url || null,
    headerLines: a.substrand_header[mode].map(fill),
    footer: fill(a.file_footer[mode]),
    credits: {
      banner: mode === 'draft' ? fill(c.draft_banner) : null,
      title: fill(c.title),
      items: c.items.map(i => ({ label: pick(i.label), text: fill(pick(i.text)) })),
      // final: { heading, intro, bullets }; draft: one plain paragraph
      howToUse: typeof how === 'string' ? { heading: null, intro: fill(how), bullets: [] }
        : { heading: fill(how.heading), intro: fill(how.intro), bullets: how.bullets.map(fill) },
      acknowledgements: { heading: fill(c.acknowledgements.heading), text: fill(pick(c.acknowledgements.text)) },
    },
  };
  if ([_cache.footer, ..._cache.headerLines, ..._cache.credits.items.map(i => i.text)].some(t => t.includes('{YEAR}'))) {
    throw new Error('attribution: unreplaced {YEAR} placeholder');
  }
  return _cache;
}

const FONT = 'Arial';
const LINK = '1F6B75';

/** Link targets [{ text, url }], longest text first. */
function linkTargets() {
  const { license, organisations, creditsUrl } = attribution();
  const t = [license.full_name, license.url, license.name].filter(Boolean)
    .map(text => ({ text, url: license.url }));
  for (const o of organisations) t.push({ text: o.name, url: o.url }, { text: o.url, url: o.url });
  if (creditsUrl) t.push({ text: CREDITS_LINK_TEXT, url: creditsUrl });
  return t.sort((a, b) => b.text.length - a.text.length);
}

/**
 * Split text into [{ text, url|null }] segments (url set = make a hyperlink).
 * Only the first mention of each target text is linked; pass opts.seen (a Set)
 * to carry "first" across several paragraphs; opts.all links every mention.
 */
function splitLinks(text, opts = {}) {
  const targets = linkTargets();
  const byText = new Map(targets.map(t => [t.text, t.url]));
  const rx = new RegExp(targets.map(t => t.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  const out = [];
  let last = 0;
  const seen = opts.seen || new Set();
  for (const m of text.matchAll(rx)) {
    if (!opts.all && seen.has(m[0])) continue;   // later mention: stays plain text
    seen.add(m[0]);
    if (m.index > last) out.push({ text: text.slice(last, m.index), url: null });
    out.push({ text: m[0], url: byText.get(m[0]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), url: null });
  return out;
}

/** The Level 3 file footer line as linked segments. */
function footerSegments() {
  return splitLinks(attribution().footer);
}

/**
 * The same line on a slide (SeaVuria, 25 Dec 2026): both names are linked once, in the copyright part ("© ...");
 * what stands before it is plain text. It stands on the first and the last shown slide only.
 */
function slideSegments() {
  const { footer } = attribution();
  const at = Math.max(footer.indexOf('© '), 0);
  const segs = splitLinks(footer.slice(at)), before = footer.slice(0, at);
  if (!segs[0].url) return [{ text: before + segs[0].text, url: null }, ...segs.slice(1)];   // one plain piece up to the first link
  return [...(before ? [{ text: before, url: null }] : []), ...segs];
}

/** Segments -> docx TextRuns / ExternalHyperlinks. */
function linkedRuns(text, style, segments) {
  return (segments || splitLinks(text)).map(seg => (seg.url
    ? new ExternalHyperlink({
      link: seg.url,
      children: [new TextRun({ text: seg.text, ...style, color: LINK, underline: { type: 'single', color: LINK } })],
    })
    : new TextRun({ text: seg.text, ...style })));
}

/** Level 2 sub-strand header (top of the Lesson Sequence only). */
function substrandHeaderParas() {
  const { headerLines } = attribution();
  const seen = new Set();
  return headerLines.map((line, i) => new Paragraph({
    spacing: { before: i === 0 ? 80 : 0, after: i === headerLines.length - 1 ? 120 : 40 },
    children: linkedRuns(null, { size: 17, font: FONT, color: '333333' }, splitLinks(line, { seen })),
  }));
}

/** Level 3 Word page footer (every page). Pass to `footers: { default: fileFooter() }`. */
function fileFooter() {
  return new Footer({
    children: [new Paragraph({
      alignment: AlignmentType.CENTER,
      children: linkedRuns(null, { size: 14, font: FONT, color: '666666' }, footerSegments()),
    })],
  });
}

/** Level 1 credits page paragraphs (docx). */
function creditsParas() {
  const { credits } = attribution();
  const seen = new Set();
  const size = 21;
  const P = (children, opts = {}) => new Paragraph({ spacing: { after: 140 }, ...opts, children });
  const out = [];
  if (credits.banner) {
    out.push(P([new TextRun({ text: credits.banner, bold: true, size: 24, font: FONT, color: 'C00000' })], { spacing: { after: 240 } }));
  }
  out.push(P([new TextRun({ text: credits.title, bold: true, size: 32, font: FONT, color: '1F3864' })], { spacing: { after: 200 } }));
  for (const it of credits.items) {
    out.push(P([new TextRun({ text: `${it.label}: `, bold: true, size, font: FONT }),
      ...linkedRuns(null, { size, font: FONT }, splitLinks(it.text, { seen }))]));
  }
  if (credits.howToUse.heading) out.push(P([new TextRun({ text: credits.howToUse.heading, bold: true, size: 26, font: FONT, color: '1F3864' })], { spacing: { before: 240, after: 120 } }));
  out.push(P(linkedRuns(null, { size, font: FONT }, splitLinks(credits.howToUse.intro, { seen }))));
  for (const b of credits.howToUse.bullets) {
    out.push(P(linkedRuns(null, { size, font: FONT }, splitLinks(`• ${b}`, { seen })),
      { indent: { left: 360, hanging: 220 }, spacing: { after: 80 } }));
  }
  out.push(P([new TextRun({ text: credits.acknowledgements.heading, bold: true, size: 26, font: FONT, color: '1F3864' })], { spacing: { before: 240, after: 120 } }));
  out.push(P([new TextRun({ text: credits.acknowledgements.text, size, font: FONT, italics: true })]));
  return out;
}

module.exports = {
  attribution, substrandHeaderParas, fileFooter, creditsParas, linkedRuns, splitLinks, linkTargets, footerSegments, slideSegments,
};
