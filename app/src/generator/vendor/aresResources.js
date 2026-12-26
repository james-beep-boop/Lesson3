/**
 * Lesson3-owned ARES resource bridge — pure Node, no recommender, no SQLite.
 *
 * Upstream's renderer (`sections.js`, from link-selection v2 onward) has two ways to get a lesson's
 * resource links: query ARES's content database through `getAllPhaseResources()` (only when a file
 * exists at `DB_PATH`), or — its own supported path for "no database on this machine" — use the
 * `lesson.resourceLinks` already present in the data. Lesson3 stores the resolved, versioned links in
 * Payload and never runs the recommender, so it deliberately takes the second path:
 *
 *   - `DB_PATH` points at a location that can never exist, so `sectionC` keeps each lesson's own
 *     stored `resourceLinks`. That is order-independent, and there is no shared state between
 *     concurrent builds (the previous positional queue could only prove call COUNT, never ORDER).
 *   - `getAllPhaseResources` still has to exist (the pristine file destructures it) but must never be
 *     called; if a future re-pin makes the renderer call it, it throws rather than rendering blanks.
 *   - `takeDiagnostics` is a no-op: link-matching diagnostics are an upstream pipeline artefact that
 *     never reaches the contract JSON. The "Related topic" note comes from upstream's list of rated
 *     links instead (`config/related_topic_links.json`), as in its own render without the matcher.
 *
 * Upstream's `sectionC` prints one `console.warn` per lesson on the stored-links path. That is
 * accepted: a cold render only, and replacing the global `console.warn` to hide it would let
 * concurrent exports interfere with each other's logging.
 */
'use strict';

const {
  Paragraph, TextRun, ExternalHyperlink,
} = require('docx');
const { documentLink } = require('./lib/ares_links');
const RELATED = require('../config/related_topic_links.json');

/** A path that cannot exist (a child of a file), so upstream's `fs.existsSync(DB_PATH)` is always false. */
const DB_PATH = '/dev/null/lesson3-no-ares-content-db';

/** See header: reaching this means the vendored renderer changed how it looks up resources. */
function getAllPhaseResources() {
  throw new Error(
    'aresResources: getAllPhaseResources() was called, but Lesson3 has no ARES content database — ' +
      'resources must come from each lesson\'s stored resourceLinks (sectionC stored-links path). ' +
      'The vendored sections.js lookup changed; re-check on re-pin.',
  );
}

/** No link-matching runs in Lesson3, so there are never diagnostics to return. */
function takeDiagnostics() {
  return [];
}

const LINK_COLOUR  = '2E75B6';
const LABEL_COLOUR = '1F3864';
const META_COLOUR  = '595959';

// Render-time http/https re-check (defence in depth). Must stay semantically identical to
// `isSafeHttpUrl` in src/ingest/resourceLinks.ts — that one is the ingest boolean gate; this one is
// the last barrier before a stored URL becomes a hyperlink target. Kept as a separate CommonJS copy
// on purpose: this bridge must not import app ESM/TS (it survives the vendor re-sync).
function safeHttpUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : '';
  } catch (_) {
    return '';
  }
}

/**
 * The address as printed in a document: upstream's form for an ARES link, any other safe link unchanged,
 * '' for an unsafe one. `documentLink` throws for an ARES link that has no agreed form. An older plan may
 * hold one and must still download, so its own safe link is printed.
 */
function printedUrl(value) {
  const url = safeHttpUrl(value);
  if (!url) return '';
  try {
    return documentLink(url);
  } catch (_) {
    return url;
  }
}

// Shown under a link the independent judge rated 'partial' (right area, not the exact topic).
const RELATED_NOTE = 'Related topic: not an exact match for this lesson.';

/** Upstream's ratings, put back on a lesson's stored links by lesson ID, phase and title. */
function attachRatings(lesson) {
  const related = RELATED[lesson.lessonId] || {};
  for (const [phase, res] of Object.entries(lesson.resourceLinks || {})) {
    for (const kind of ['video', 'reading']) {
      if (res && res[kind] && related[`${phase}.${kind}`] === res[kind].title) {
        Object.defineProperty(res[kind], '_fit', { value: 'partial', enumerable: false, configurable: true });
      }
    }
  }
}

// The ARES module folder is "Seavuria"; the organisation is always spelled "SeaVuria".
const SOURCE_DISPLAY = { Seavuria: 'SeaVuria', SEAVURIA: 'SeaVuria', seavuria: 'SeaVuria' };
const sourceName = s => SOURCE_DISPLAY[s] || s;

const NO_RESOURCE = 'No ARES resource', NO_VIDEO = 'No video', NO_READING = 'No reading';

/** Same safe-input output as upstream's paragraph builder, with URL-scheme defence in depth. */
function buildResourceParagraphs(resources) {
  if (!(resources && (resources.video || resources.reading))) {
    return [noMatchPara(NO_RESOURCE, resources && resources.fallback_search_url)];
  }
  const [video, reading] = resourceBlocks(resources);
  return [...video, spacerPara(), ...reading];
}

/** The two blocks of a phase that has a video, a reading or both: [video paragraphs, reading paragraphs]. */
function resourceBlocks(resources) {
  const fallback = resources.fallback_search_url;
  const block = (r, label, none, similar) => {
    if (!r) return [noMatchPara(none, fallback)];
    const url = printedUrl(r.direct_url) || printedUrl(r.exact_search_url) || printedUrl(fallback);
    const paras = [labelPara(label), linkPara(r.title, url)];
    if (r._fit && r._fit !== 'fits') paras.push(italicPara(RELATED_NOTE));
    if (r.source) paras.push(metaPara(`Source: ${sourceName(r.source)}`));
    paras.push(searchLinkPara(`🔍 Search ARES for similar ${similar}`, r.search_url));
    return paras;
  };
  const r = resources.reading;
  return [
    block(resources.video, '📹 VIDEO:', NO_VIDEO, 'videos'),
    block(r, r && `📖 ${(r.content_type || 'READING').toUpperCase()}:`, NO_READING, 'readings'),
  ];
}

function labelPara(text) {
  return new Paragraph({
    keepNext: true,
    spacing: { before: 0, after: 20 },
    children: [new TextRun({
      text, bold: true, size: 16, font: 'Arial', color: LABEL_COLOUR,
    })],
  });
}

function linkPara(title, url) {
  if (!url) return plainPara(title);
  return new Paragraph({
    keepLines: true,
    spacing: { before: 0, after: 20 },
    children: [
      new ExternalHyperlink({
        link: url,
        children: [new TextRun({
          text: title,
          size: 16,
          font: 'Arial',
          color: LINK_COLOUR,
          underline: { type: 'single', color: LINK_COLOUR },
        })],
      }),
    ],
  });
}

function plainPara(text) {
  return new Paragraph({
    spacing: { before: 0, after: 20 },
    children: [new TextRun({ text: text || '', size: 16, font: 'Arial' })],
  });
}

function metaPara(text) {
  return new Paragraph({
    spacing: { before: 0, after: 10 },
    indent: { left: 120 },
    children: [new TextRun({
      text, size: 14, font: 'Arial', color: META_COLOUR,
    })],
  });
}

function spacerPara() {
  return new Paragraph({
    spacing: { before: 0, after: 40 },
    children: [new TextRun({ text: '', size: 14 })],
  });
}

function searchLinkPara(label, rawUrl) {
  const url = printedUrl(rawUrl);
  if (!url) return metaPara(label);
  return new Paragraph({
    spacing: { before: 0, after: 10 },
    indent: { left: 120 },
    children: [
      new ExternalHyperlink({
        link: url,
        children: [new TextRun({
          text: label,
          size: 14,
          font: 'Arial',
          color: META_COLOUR,
          underline: { type: 'single', color: META_COLOUR },
        })],
      }),
    ],
  });
}

/** No confident match: one short line, with the ARES search behind it. */
function noMatchPara(text, fallback) {
  const url = printedUrl(fallback);
  const run = { text, italics: true, size: 14, font: 'Arial', color: META_COLOUR };
  return new Paragraph({
    spacing: { before: 0, after: 10 },
    children: url
      ? [new ExternalHyperlink({
        link: url,
        children: [new TextRun({ ...run, underline: { type: 'single', color: META_COLOUR } })],
      })]
      : [new TextRun(run)],
  });
}

function italicPara(text) {
  return new Paragraph({
    spacing: { before: 0, after: 20 },
    children: [new TextRun({
      text, italics: true, size: 16, font: 'Arial', color: META_COLOUR,
    })],
  });
}

module.exports = {
  getAllPhaseResources, buildResourceParagraphs, resourceBlocks, attachRatings, takeDiagnostics, DB_PATH,
};
