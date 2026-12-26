#!/usr/bin/env node
'use strict';
/**
 * build_deck.js — builds ONE lesson deck (.pptx) from
 *   1. the lesson's data JSON  (read-only: lesson data is never written here),
 *   2. an authored deck spec    (src/generate_deck.py output; schema: config/deck_spec.schema.json),
 *   3. config/attribution.yaml  (footer text; never hardcoded) and data/logos.
 * Design authority: docs/presentations/BUILD_MANUAL.md as changed by OVERRIDES.md.
 *
 *   node generators/presentations/build_deck.js <data.json> <lessonNo> <spec.json> <out.pptx>
 * Also writes <out>.layout.json (layout errors/warnings). Exit 1 if layout errors exist.
 * Structure/rule validation of the finished file is done independently by scripts/validate_deck.js.
 */
const fs = require('fs');
const MATHS_SUBJECTS = new Set(['Mathematics', 'Essential Mathematics', 'Core Mathematics']);   // black-and-white figures (src/generate_deck.py MATHS_SUBJECTS)
const path = require('path');
const JSZip = require('jszip');
const PptxGenJS = require('pptxgenjs');
const { ROOT, CFG, PHASE_ORDER, T, onColour, tint, shade } = require('./lib/theme');
const { checkText } = require('./lib/typeset');
const { heightIn, lineCount, widthIn } = require('./lib/measure');
const { deckAttribution } = require('./lib/attr');
const quizLinks = require('./lib/quizlinks');
const { resourceIndex } = require('./lib/resources');
const { notesPage, criticalTemperature } = require('./lib/notes_page');
const { groupColumns } = require('./lib/vector_columns');
const { render } = require('./lib/blocks');
const { microInfo } = require('./lib/art');
const { drivingQuestion } = require('./lib/unit');
const { iconPath } = require('./lib/icons');
const { artPath } = require('./lib/art');
const { drawMaizeOutline } = require('./lib/maize_outline');
const { drawEchoFrame, drawNoonClock, drawSievePlate, drawWorksheet } = require('./lib/model_frames');
const { specIdentity, stampOfficeZip } = require('../lib/document_ids');   // document IDs (issue 356)
const ART_OBJECT = 'Lesson illustration';
const PHASE_ICON = { predict: 'thinking', observe: 'magnifier', explain: 'speech', dqb: 'pushpin', model: 'pencil' };

const ASSETS = path.join(__dirname, 'assets');
const ARES_AR = (() => { const b = fs.readFileSync(path.join(ASSETS, 'logo_ares_trimmed.png')); return b.readUInt32BE(16) / b.readUInt32BE(20); })();
// the ARES source PNG carries wide white margins; a trimmed copy (same artwork) is used so both logos read at a similar size
const LOGO = { seavuria: path.join(ROOT, CFG.logos.seavuria), ares: path.join(ASSETS, 'logo_ares_trimmed.png') };
const LOGO_AR = { seavuria: 460 / 92, ares: ARES_AR };

function lessonLength(lesson) {
  const override = CFG.lesson_length_overrides?.[lesson.lessonId];
  const duration = String(lesson.duration);
  if (override && new RegExp(`^3\\s*[x×]\\s*40 minutes\\s*\\(${override} minutes\\b`).test(duration)) return override;
  const m = duration.match(new RegExp(CFG.lesson_length_regex));
  const n = m && +m[1];
  if (!CFG.lesson_lengths_allowed.includes(n)) throw new Error(`lesson ${lesson.number}: duration '${lesson.duration}' has no leading ${CFG.lesson_lengths_allowed.join('/')} minutes figure`);
  return n;
}
const plural = n => `${n} minute${n === 1 ? '' : 's'}`;

function composeNotes(n, o = {}) {
  const L = [];
  const sec = (label, items) => { const v = (Array.isArray(items) ? items : [items]).filter(s => s && String(s).trim()); if (v.length) { L.push('', label, ...v.map(s => (Array.isArray(items) ? '• ' + s : s))); } };
  if (o.phaseHeader) L.push(o.phaseHeader);
  if (o.time !== undefined) L.push(/^\d+(\.\d+)? min$/.test(o.timeNote || '') ? `TIME: ${o.timeNote}` : `TIME: ${plural(o.time)}${o.timeNote ? ' ' + o.timeNote : ''}`);   // CFU slides: 'TIME: 1.5 min' / 'TIME: 2.5 min' (P1, 2026-12-09)
  if (n.ordered) { for (const [label, items] of n.ordered) sec(label, items); if (o.resourceLines && o.resourceLines.length) sec('RESOURCE LINKS (plain URLs, for printed copies)', o.resourceLines); return L.join('\n').replace(/^\n+/, ''); }   // CFU slides: the fixed order of the approved template
  if (o.lead) sec(o.lead.label, o.lead.items);
  sec('DO', n.do); sec('SAY', n.say);
  if (n.wait_time && n.wait_time.trim()) sec('WAIT TIME', n.wait_time);
  sec('LOOK FOR', n.look_for); sec('IF…', n.if_then); sec('WHY THIS WORKS', n.why_this_works);
  sec('ANSWER KEY', n.answer_key); sec('SCIENCE NOTE FOR YOU', n.science_note);
  if (o.resourceLines && o.resourceLines.length) sec('RESOURCE LINKS (plain URLs, for printed copies)', o.resourceLines);
  if (o.tail) sec(o.tail.label, o.tail.items);
  return L.join('\n').replace(/^\n+/, '');
}

// P1's ID ledger. ARES_ID_LEDGER overrides the path (Lesson3 builds against its own copy, issue 23); ARES_ID_LEDGER=none skips
// ONLY the ledger lookup (active status, lesson-belongs-to-unit). The ID format checks and the spec-vs-lesson check always run.
const DEFAULT_LEDGER = path.join(__dirname, '..', '..', 'data', 'id_ledger.json');
function ledgerPath() {
  const v = process.env.ARES_ID_LEDGER;
  if (v === 'none') return null;
  return v ? path.resolve(v) : DEFAULT_LEDGER;
}

function checkIds(data, lesson, spec) {
  const unitId = data.META.unitId, lessonId = lesson.lessonId;
  const bad = [];
  if (!/^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/.test(unitId || '')) bad.push(`META.unitId missing or malformed (${unitId})`);
  if (!/^ARES-L-[0-9A-HJKMNP-TV-Z]{8}$/.test(lessonId || '')) bad.push(`lessonId missing or malformed (${lessonId})`);
  const lp = ledgerPath();
  if (lp) {
    const name = lp === DEFAULT_LEDGER ? 'data/id_ledger.json' : lp;
    if (fs.existsSync(lp)) {
      const led = JSON.parse(fs.readFileSync(lp, 'utf8')), L = (led.lessons || {})[lessonId], U = (led.units || {})[unitId];
      if (!U || U.status !== 'active') bad.push(`unit ${unitId} is not active in ${name}`);
      if (!L || L.status !== 'active') bad.push(`lesson ${lessonId} is not active in ${name}`);
      else if (L.unitId !== unitId) bad.push(`lesson ${lessonId} belongs to unit ${L.unitId} in the ledger, not ${unitId}`);
    } else bad.push(`${name} not found`);
  }
  if (spec.lessonId && spec.lessonId !== lessonId) bad.push(`spec was authored for ${spec.lessonId}, the lesson data says ${lessonId}`);
  if (spec.unitId && spec.unitId !== unitId) bad.push(`spec unitId ${spec.unitId} differs from the lesson data ${unitId}`);
  if (bad.length) throw new Error('ID check failed: ' + bad.join('; '));
  return { unitId, lessonId };
}

function build(dataPath, lessonNo, specPath, outPath) {
  const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  require('./lib/figures').setBW(MATHS_SUBJECTS.has(String(data.META.subject).trim()));   // Maths diagrams print in black and white (exact subject; same set as src/generate_deck.py)
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const lesson = data.LESSONS.find(l => l.number === lessonNo);
  if (!lesson) throw new Error(`lesson ${lessonNo} not in ${dataPath}`);
  // IDs (coordination issue 23): the deck is tied to the lesson by lessonId, never by lesson number. Fail the build if the IDs are
  // missing, not active in P1's ledger (unless ARES_ID_LEDGER=none), or the spec was authored for a different lesson.
  const ids = checkIds(data, lesson, spec);
  const meta = data.META, nLessons = data.LESSONS.length, lessonLen = lessonLength(lesson);
  const attr = deckAttribution();
  const res = resourceIndex(lesson);
  const resMap = {};
  for (const r of res) { r.iconPath = path.join(ASSETS, `icon_${r.icon}.png`); resMap[r.key] = r; for (const a of r.also) resMap[a] = r; }
  const matchOf = {};
  for (const rn of spec.glance.resource_notes) matchOf[rn.key] = rn;

  const report = { lesson: lessonNo, errors: [], warnings: [], layout: [], slides: [] };
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = `${meta.subject} G${meta.grade} ${meta.substrand_name} Lesson ${lessonNo}: ${lesson.title}`;
  pptx.author = 'SeaVuria and ARES Education';
  pptx.company = 'SeaVuria and ARES Education';
  pptx.theme = { headFontFace: CFG.font, bodyFontFace: CFG.font };

  const notesOf = [];                 // parallel to slides
  const quizRows = [];                // quiz links placed on slides (written beside the deck)
  const startSlide = (kind, o = {}) => {
    const s = pptx.addSlide();
    if (o.dark) s.background = { color: T.dark };
    if (o.hidden) s.hidden = true;
    report.slides.push(kind + (o.label ? ':' + o.label : '')); report.layout.push({ slide: report.slides.length, kind });
    return s;
  };

  // ---- both logos on every slide; the linked file footer only on the title slide and the last slide that is
  // shown (SeaVuria, 25 Dec 2026). The space stays reserved, so the layout is the same on all slides.
  const footers = [];
  function footer(slide, dark = false) {
    const lines = attr.slideLines.map(line => line.map(run => run.text).join(''));
    const logoH = 0.5, lw1 = logoH * LOGO_AR.seavuria, lw2 = logoH * LOGO_AR.ares;
    const panelW = lw1 + lw2 + 0.5, textW = T.W - 2 * T.MX - panelW - 0.3, pt = 12;
    const th = heightIn(lines.join('\n'), pt, textW);
    if (lines.length > 2 || th > 0.4 + 1e-6) report.errors.push('file footer exceeds two lines at 12 pt');
    const color = dark ? 'E1E1E1' : '444444';
    const runs = attr.slideLines.flatMap((line, lineIndex) => line.map(({ text, url }, i) => ({
      text,
      options: {
        color: url ? (dark ? 'A9DDF7' : '145878') : color,
        ...(url ? { hyperlink: { url } } : {}),
        breakLine: lineIndex < lines.length - 1 && i === line.length - 1,
      },
    })));
    footers.push({ slide, draw: () => slide.addText(runs, { objectName: 'File attribution', x: T.MX, y: T.H - 0.18 - th, w: textW, h: th, fontFace: CFG.font, fontSize: pt, color, margin: 0, valign: 'bottom', wrap: true, fit: 'none' }) });
    const px = T.W - T.MX - panelW, py = T.H - 0.18 - logoH - 0.06;
    if (dark) slide.addShape(pptx.ShapeType.roundRect, { x: px, y: py, w: panelW, h: logoH + 0.12, rectRadius: 0.08, fill: { color: 'FFFFFF' }, line: { color: 'FFFFFF', width: 0 } });
    slide.addImage({ path: LOGO.ares, x: px + 0.15, y: py + 0.06, w: lw2, h: logoH, altText: 'ARES Education logo' });
    slide.addImage({ path: LOGO.seavuria, x: px + 0.15 + lw2 + 0.2, y: py + 0.06, w: lw1, h: logoH, altText: 'SeaVuria logo' });
    return Math.min(T.H - 0.18 - th, py) - 0.12; // bottom of the usable content region
  }

  // ---- header: phase pill, optional "check for understanding" pill, title, instruction line
  function header(slide, o) {
    const ph = o.phase ? CFG.phases[o.phase] : null;
    let y = 0.32;
    if (o.pillText) {
      const label = o.pillText.toUpperCase(), w = widthIn(label, 11, true) + 0.55;
      const fill = ph ? ph.hex : (o.pillFill || '111111');
      slide.addShape(pptx.ShapeType.rect, { x: T.MX, y, w, h: 0.3, fill: { color: fill }, line: { color: fill, width: 0 } });
      slide.addText(label, { x: T.MX, y, w, h: 0.32, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 11, bold: true, color: onColour(fill), margin: 0, charSpacing: 1.5 });
    }
    if (o.materialsCue) {
      const x = T.MX + widthIn(o.pillText.toUpperCase(), 11, true) + 0.95;
      const w = T.W - T.MX - x;
      if (lineCount(o.materialsCue, 15, w) > 1) report.errors.push('materials cue does not fit the slide header');
      slide.addText(o.materialsCue, { x, y, w, h: 0.32, align: 'right', valign: 'middle',
        fontFace: CFG.font, fontSize: 15, color: T.muted, margin: 0, fit: 'none' });
    }
    if (o.cfu) {
      const label = 'CHECK FOR UNDERSTANDING', w = widthIn(label, 11, true) + 0.55;
      slide.addText(label, { x: T.W - T.MX - w, y, w, h: 0.32, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 11, bold: true, color: T.ink, margin: 0, charSpacing: 1 });
    }
    y = 0.78;
    const bx = o.badge && iconPath(o.badge) ? 0.95 : 0;
    if (bx) {
      const fill = o.phase ? tint(CFG.phases[o.phase].hex, 0.8) : 'E8EAED', ring = o.phase ? CFG.phases[o.phase].hex : '888888';
      slide.addShape(pptx.ShapeType.ellipse, { x: T.MX, y: y, w: 0.78, h: 0.78, fill: { color: fill }, line: { color: ring, width: 2.5 } });
      slide.addImage({ path: iconPath(o.badge), x: T.MX + 0.14, y: y + 0.14, w: 0.5, h: 0.5, altText: '' });
    }
    let pt = 32; const tw = T.contentW - bx;
    while (pt > 24 && lineCount(o.title, pt, tw, true) > 2) pt -= 2;
    if (lineCount(o.title, pt, tw, true) > 2) report.errors.push(`title too long for 2 lines at ${pt}pt: '${o.title}'`);
    const th = heightIn(o.title, pt, tw, true);
    slide.addText(o.title, { x: T.MX + bx, y, w: tw, h: th, fontFace: CFG.font, fontSize: pt, bold: true, color: o.dark ? 'FFFFFF' : T.ink, margin: 0, valign: 'top', fit: 'none' });
    y += th + 0.08;
    if (o.subtitle) {
      let spt = 20; while (spt > 18 && lineCount(o.subtitle, spt, tw) > 2) spt -= 1;
      const sh = heightIn(o.subtitle, spt, tw);
      slide.addText(o.subtitle, { x: T.MX + bx, y, w: tw, h: sh, fontFace: CFG.font, fontSize: spt, color: T.muted, margin: 0, valign: 'top', fit: 'none' });
      y += sh + 0.08;
    }
    return Math.max(y, bx ? 0.78 + 0.78 + 0.05 : 0) + 0.12;
  }
  // soft decorative shapes behind the content (phase tint), drawn first so they sit under everything
  // System-A look: a thin bar in the phase colour across the top of the slide (no decorative circles)
  function decor(slide, hex) {
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: T.W, h: 0.07, fill: { color: hex }, line: { color: hex, width: 0 } });
  }
  function timerPill(slide, t, x, yy, w) {
    slide.addShape(pptx.ShapeType.roundRect, { x, y: yy, w, h: 0.95, rectRadius: 0.05, fill: { color: T.dark }, line: { color: T.dark, width: 0 } });
    slide.addText(t.time, { x: x + 0.1, y: yy + 0.04, w: w - 0.2, h: 0.6, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 30, bold: true, color: 'FFFFFF', margin: 0 });
    slide.addText(t.label, { x: x + 0.1, y: yy + 0.63, w: w - 0.2, h: 0.28, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 12, color: 'DDDDDD', margin: 0 });
  }
  // CFU slides: the approved SeaVuria two-part template (SeaVuria_CFU_TwoPart_Mockup_v3.pptx), copied at 4/3 scale (10 in -> 13.333 in).
  // Banner colour is used for nothing else in the deck. Change only the question, the options and the notes.
  const CFU_HEX = '1F3B8C', STOP_HEX = 'D84040', K = T.W / 10;
  function fitPt(text, w, h, list, bold) {
    // Some Office viewers still break between adjacent factors at “)(”.
    // If both factors start on the first line, fit through the equation.
    const factors = text.match(/^.*?\)\([^ ]*/)?.[0];
    for (const pt of list) {
      if (heightIn(text, pt, w, !!bold) > h) continue;
      if (factors && widthIn(factors, pt, !!bold) > w * 0.97) continue;
      if (text.split(' ').every(word => !word.includes('\u00a0') || widthIn(word, pt, !!bold) <= w * 0.97)) return pt;
    }
    return list[list.length - 1];
  }
  function cfuChrome(s, sl, title) {
    s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: T.W, h: 0.75 * K, fill: { color: CFU_HEX }, line: { color: CFU_HEX, width: 0 } });
    s.addText(title, { x: 0.4 * K, y: 0, w: 6.9 * K, h: 0.75 * K, fontFace: CFG.font, fontSize: 32, bold: true, color: 'FFFFFF', margin: 0, valign: 'middle', fit: 'none' });
    const lab = CFG.phases[sl.phase].label.toUpperCase(), pw = widthIn(lab, 12, true) + 0.5, px = 8.55 * K - pw;
    s.addShape(pptx.ShapeType.rect, { x: px, y: 0.24 * K, w: pw, h: 0.28 * K, fill: { color: CFG.phases[sl.phase].hex }, line: { color: 'FFFFFF', width: 0 } });
    s.addText(lab, { x: px, y: 0.24 * K, w: pw, h: 0.28 * K, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 12, bold: true, color: onColour(CFG.phases[sl.phase].hex), margin: 0, charSpacing: 1.5 });
    s.addShape(pptx.ShapeType.octagon, { x: 8.85 * K, y: 0.06 * K, w: 0.65 * K, h: 0.65 * K, fill: { color: STOP_HEX }, line: { color: 'FFFFFF', width: 1 } });
    s.addText('STOP', { x: 8.85 * K, y: 0.06 * K, w: 0.65 * K, h: 0.65 * K, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 15, bold: true, color: 'FFFFFF', margin: 0 });
  }
  function cfuTimer(s, t, y, h) {
    s.addShape(pptx.ShapeType.roundRect, { x: 7.7 * K, y, w: 1.9 * K, h, rectRadius: 0.06, fill: { color: CFU_HEX }, line: { color: CFU_HEX, width: 0 } });
    s.addText(t.time, { x: 7.7 * K, y: y + 0.08, w: 1.9 * K, h: h * 0.58, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 32, bold: true, color: 'FFFFFF', margin: 0 });
    s.addText(t.label, { x: 7.7 * K, y: y + h * 0.6, w: 1.9 * K, h: h * 0.3, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 12, color: 'FFFFFF', margin: 0 });
  }
  // Part 2 of 2: why did you choose that?
  function cfuReasonSlide(s, sl) {
    const q = sl.cfu || {};
    // The reason banner only where the slide asks for the reason by its title or question; otherwise the check banner.
    cfuChrome(s, sl, /why did you choose that/i.test(`${sl.title || ''} ${q.question || ''}`) ? 'STOP – WHY DID YOU CHOOSE THAT?' : 'STOP – CHECK FOR UNDERSTANDING');
    footer(s);
    s.addText('PART 2 OF 2: REASON', { x: 0.4 * K, y: 0.92 * K, w: 4 * K, h: 0.25 * K, fontFace: CFG.font, fontSize: 13, bold: true, color: CFU_HEX, margin: 0, charSpacing: 1 });
    // the question recap sits in the template's grey box; a long question gets a taller box (up to 1.05 in) and a smaller size, never an overflow
    const qw = 6.8 * K, rq = checkText(q.question || '', qw, 19, false, true), pts = [19, 18, 17, 16, 15, 14, 13];
    const boxH = Math.min(1.05, Math.max(0.62 * K, heightIn(rq, 14, qw, false) + 0.16)), qh = boxH - 0.06;
    s.addShape(pptx.ShapeType.rect, { x: 0.4 * K, y: 1.22 * K, w: 7.0 * K, h: boxH, fill: { color: 'F1F2F4' }, line: { color: 'D9DCE1', width: 1 } });
    s.addText(rq, { x: 0.55 * K, y: 1.22 * K, w: qw, h: boxH, fontFace: CFG.font, fontSize: fitPt(rq, qw, qh, pts), italic: true, color: T.ink, margin: 0, valign: 'middle', fit: 'none' });
    cfuTimer(s, (sl.timers && sl.timers[0]) || { time: '2:30', label: 'Talk, share, show again' }, 0.95 * K, 0.89 * K);
    s.addText([{ text: 'I chose ', options: { color: T.ink } }, { text: '____', options: { color: CFU_HEX } }, { text: ' because ', options: { color: T.ink } }, { text: '_______________________', options: { color: CFU_HEX } }, { text: ' .', options: { color: T.ink } }],
      { x: 0.4 * K, y: 2.05 * K, w: 9.2 * K, h: 0.75 * K, fontFace: CFG.font, fontSize: 37, bold: true, margin: 0, valign: 'middle', fit: 'none' });
    const steps = [['1', 'Tell your partner', '1 min', 'Use the sentence. Say your reason, not just the letter.'], ['2', 'Share with the class', '1 min', 'Your teacher asks one person from each answer group.'], ['3', 'Show me again', '30 sec', 'Changed your mind? Show your new answer.']];
    steps.forEach((st, i) => {
      const x = [0.4, 3.5, 6.6][i] * K, y = 3.0 * K, w = 2.9 * K, h = 1.55 * K;
      s.addShape(pptx.ShapeType.rect, { x, y, w, h, fill: { color: 'F1F2F4' }, line: { color: 'D9DCE1', width: 1 } });
      s.addShape(pptx.ShapeType.ellipse, { x: x + 0.15 * K, y: y + 0.15 * K, w: 0.5 * K, h: 0.5 * K, fill: { color: CFU_HEX }, line: { color: CFU_HEX, width: 0 } });
      s.addText(st[0], { x: x + 0.15 * K, y: y + 0.15 * K, w: 0.5 * K, h: 0.5 * K, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 24, bold: true, color: 'FFFFFF', margin: 0 });
      s.addText(st[1], { x: x + 0.75 * K, y: y + 0.15 * K, w: 1.45 * K, h: 0.5 * K, fontFace: CFG.font, fontSize: 20, bold: true, color: T.ink, margin: 0, valign: 'middle', fit: 'none' });
      s.addText(st[2], { x: x + 2.15 * K, y: y + 0.15 * K, w: 0.65 * K, h: 0.5 * K, align: 'right', fontFace: CFG.font, fontSize: 13, bold: true, color: CFU_HEX, margin: 0, valign: 'top' });
      s.addText(st[3], { x: x + 0.15 * K, y: y + 0.75 * K, w: 2.6 * K, h: 0.7 * K, fontFace: CFG.font, fontSize: 19, color: T.ink, margin: 0, valign: 'top', fit: 'none' });
    });
  }
  // Part 1 of 2: answer (question, options A-D, timer, instruction line; no reason row)
  function cfuSlide(s, sl) {
    if (sl.cfu && sl.cfu.part === 2) return cfuReasonSlide(s, sl);
    const q = sl.cfu || {}, blk = (sl.blocks || []).find(b => b.type === 'text'), isPh = !q.question && !!blk && /^PLACEHOLDER CFU/i.test(blk.text || '');
    cfuChrome(s, sl, 'STOP – CHECK FOR UNDERSTANDING');
    const fb = footer(s);
    const qw = 7.0 * K, qh = 0.95 * K;
    const qText = isPh ? '[Question: write after pre/post is finished]' : checkText(q.question || '', qw, 27, true);
    s.addText(qText, { x: 0.4 * K, y: 0.95 * K, w: qw, h: qh, fontFace: CFG.font, fontSize: fitPt(qText, qw, qh, [27, 25, 23, 21, 20, 19, 18, 17, 16, 15], true), bold: true, color: isPh ? T.muted : T.ink, margin: 0, valign: 'top', fit: 'none' });
    cfuTimer(s, (sl.timers && sl.timers[0]) || { time: '1:30', label: 'Think, then show' }, 0.95 * K, 0.85 * K);
    s.addText('PART 1 OF 2: ANSWER', { x: 0.4 * K, y: 1.95 * K, w: 7.0 * K, h: 0.25 * K, fontFace: CFG.font, fontSize: 13, bold: true, color: CFU_HEX, margin: 0, charSpacing: 1 });
    const tw = 3.5 * K, th = 0.95 * K - 0.12;
    const opts = ['A', 'B', 'C', 'D'].map((L, i) => ({ L, text: isPh ? '[answer option]' : checkText((q.options || [])[i] || '', tw, 21) }));
    const optPt = Math.min(...opts.map(o => fitPt(o.text, tw, th, [21, 20, 19, 18, 17, 16, 15])));
    opts.forEach((o, i) => {
      const x = (i % 2 ? 5.1 : 0.4) * K, y = (i < 2 ? 2.3 : 3.4) * K;
      s.addShape(pptx.ShapeType.rect, { x, y, w: 4.5 * K, h: 0.95 * K, fill: { color: 'F1F2F4' }, line: { color: 'D9DCE1', width: 1 } });
      s.addShape(pptx.ShapeType.rect, { x, y, w: 0.75 * K, h: 0.95 * K, fill: { color: CFU_HEX }, line: { color: CFU_HEX, width: 0 } });
      s.addText(o.L, { x, y, w: 0.75 * K, h: 0.95 * K, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 37, bold: true, color: 'FFFFFF', margin: 0 });
      s.addText(o.text, { x: x + 0.9 * K, y, w: tw, h: 0.95 * K, fontFace: CFG.font, fontSize: optPt, color: isPh ? T.muted : T.ink, margin: 0, valign: 'middle', fit: 'none' });
    });
    s.addText("Think quietly. When I say 'show me', everyone shows at once.", { x: 0.4 * K, y: 4.55 * K, w: 9.2 * K, h: 0.35 * K, fontFace: CFG.font, fontSize: 21, italic: true, color: T.ink, margin: 0, valign: 'middle' });
    if (4.9 * K > fb) report.errors.push(`CFU slide content ends at ${(4.9 * K).toFixed(2)} in, footer starts at ${fb.toFixed(2)} in`);
  }
  function timerColumn(slide, timers, y) { timers.forEach((t, i) => timerPill(slide, t, T.W - T.MX - 2.3, y + i * 1.1, 2.3)); }
  // generated illustration (or a clearly marked placeholder if the art step has not produced it yet)
  function pngRatio(file) {
    const png = fs.readFileSync(file);
    return png.readUInt32BE(16) / png.readUInt32BE(20);
  }

  function artPanel(slide, id, alt, x, y, w, h, phaseHex, fallbackIcon) {
    if (id === 'guard_cell_inset_blank_panels' || id === 'nairobi_four_unconnected_tube_outlines') {
      drawWorksheet(pptx, slide, id, alt, x, y, w, h);
      return true;
    }
    if (id === 'micro_phloem_sieve_plates') {
      const size = Math.min(w, h);
      drawSievePlate(pptx, slide, x + (w - size) / 2, y + (h - size) / 2, size, alt);
      return true;
    }
    const mi = microInfo(id);
    if (mi) {   // a real light micrograph, kept in its own proportions, with its credit under it
      const capH = 0.42, ar = mi.w / mi.h; let iw = w, ih = iw / ar; if (ih > h - capH) { ih = h - capH; iw = ih * ar; }
      const ix = x + (w - iw) / 2, iy = y + (h - capH - ih) / 2;
      slide.addImage({ path: mi.path, objectName: ART_OBJECT, x: ix, y: iy, w: iw, h: ih, altText: alt || mi.alt });
      slide.addText(`Light micrograph · ${mi.credit}`, { x: ix, y: iy + ih + 0.04, w: iw, h: capH - 0.04, fontFace: CFG.font, fontSize: 11, color: T.muted, margin: 0, valign: 'top', fit: 'none' });
      return true;
    }
    const d = Math.min(w, h);
    if (id === 'maize_blank_outline_model_v1' || id === 'maize_blank_plant_outline') {
      drawMaizeOutline(pptx, slide, x + (w - d) / 2, y + (h - d) / 2, d, alt);
      return true;
    }
    if (id === 'echo_initial_model_two_panel_frame') {
      drawEchoFrame(pptx, slide, x + (w - d) / 2, y + (h - d) / 2, d, alt);
      return true;
    }
    if (id === 'university_of_nairobi_administration_block_clock_tower') {
      drawNoonClock(pptx, slide, x + (w - d) / 2, y + (h - d) / 2, d, alt);
      return true;
    }
    const p = artPath(id);
    if (p) {   // PNG dimensions keep the picture's own proportions
      const ratio = pngRatio(p), iw = Math.min(w, h * ratio), ih = iw / ratio;
      slide.addImage({ path: p, objectName: ART_OBJECT, x: x + (w - iw) / 2, y: y + (h - ih) / 2, w: iw, h: ih, altText: alt || id }); return true;
    }
    if (!process.env.DECK_ALLOW_MISSING_ART) report.errors.push(`illustration '${id}' has not been generated yet (run scripts/make_art.py)`);
    slide.addShape(pptx.ShapeType.roundRect, { x: x + (w - d) / 2, y: y + (h - d) / 2, w: d, h: d, rectRadius: 0.25, fill: { color: tint(phaseHex, 0.85) }, line: { color: phaseHex, width: 2, dashType: 'dash' } });
    if (iconPath(fallbackIcon)) slide.addImage({ path: iconPath(fallbackIcon), x: x + (w - 1.4) / 2, y: y + (h - 1.4) / 2 - 0.2, w: 1.4, h: 1.4, altText: alt || id });
    slide.addText(`[illustration: ${id}]`, { x: x + (w - d) / 2, y: y + (h + 1.4) / 2 - 0.1, w: d, h: 0.4, align: 'center', fontFace: CFG.font, fontSize: 12, color: T.muted, margin: 0 });
    return false;
  }

  // ===================== 1. Title slide =====================
  {
    const s = startSlide('title', { dark: true });
    const kickerItems = [`GRADE ${meta.grade} ${meta.subject.toUpperCase()}`,
      meta.substrand_name.toUpperCase(), `LESSON ${lessonNo} OF ${nLessons}`, `${lessonLen} MINUTES`];
    const hero = spec.hero || {};
    const showHero = hero.omit_art !== true;
    const lw = showHero ? 6.9 : T.contentW;
    const titleY = showHero ? 1.2 : 2.0;
    const kickerLines = [];
    let line = '';
    for (const item of kickerItems) {
      const joined = line ? `${line}  ·  ${item}` : item;
      if (line && widthIn(joined, 13, true) + joined.length * 1.2 / 72 > lw - 0.1) {
        kickerLines.push(line);
        line = item;
      } else line = joined;
    }
    kickerLines.push(line);
    s.addText(kickerLines.join('\n'), { x: T.MX, y: 0.6, w: lw, h: 0.55, fontFace: CFG.font, fontSize: 13, bold: true, color: CFG.phases.observe.hex, margin: 0, charSpacing: 1.2, valign: 'top', wrap: false, fit: 'none' });
    const shortTitle = spec.lesson_title_short || lesson.title;
    // shrink the title until the title, one-liner and the five phase rows all fit above the footer
    let pt = 52, th, dy, oh, py0; const rowh = 0.44;
    const phaseHeight = showHero ? 5 * rowh : 0.6;
    for (; pt >= 32; pt -= 4) {
      th = heightIn(shortTitle, pt, lw, true); dy = titleY + th + 0.25; oh = heightIn(spec.lesson_oneliner, 22, lw); py0 = dy + oh + 0.3;
      if (lineCount(shortTitle, pt, lw, true) <= 3 && py0 + 0.3 + phaseHeight <= T.H - 1.4) break;
    }
    s.addText(shortTitle, { x: T.MX, y: titleY, w: lw, h: th, fontFace: CFG.font, fontSize: pt, bold: true, color: 'FFFFFF', margin: 0, valign: 'top', fit: 'none' });
    s.addText(spec.lesson_oneliner, { x: T.MX, y: dy, w: lw, h: oh, fontFace: CFG.font, fontSize: 22, color: 'DDDDDD', margin: 0, valign: 'top', fit: 'none' });
    // the five phases, one row each, under the text
    s.addText("TODAY'S LESSON", { x: T.MX, y: py0 - 0.05, w: 4, h: 0.3, fontFace: CFG.font, fontSize: 12, bold: true, color: 'BBBBBB', margin: 0, charSpacing: 2 });
    const phaseWidth = T.contentW / PHASE_ORDER.length;
    PHASE_ORDER.forEach((k, i) => {
      const ph = CFG.phases[k], yy = py0 + 0.3 + (showHero ? i * rowh : 0);
      const xx = T.MX + (showHero ? 0 : i * phaseWidth);
      s.addShape(pptx.ShapeType.ellipse, { x: xx, y: yy + 0.06, w: 0.36, h: 0.36, fill: { color: ph.hex }, line: { color: ph.hex, width: 0 } });
      if (iconPath(PHASE_ICON[k])) s.addImage({ path: iconPath(PHASE_ICON[k]), x: xx + 0.05, y: yy + 0.11, w: 0.26, h: 0.26, altText: '' });
      s.addText(ph.label, { x: xx + (showHero ? 0.55 : 0.48), y: yy, w: showHero ? 4.5 : phaseWidth - 0.52, h: showHero ? rowh - 0.04 : 0.60, fontFace: CFG.font, fontSize: showHero ? 20 : 16, bold: true, color: 'FFFFFF', margin: 0, valign: 'middle' });
    });
    if (py0 + 0.3 + phaseHeight > T.H - 1.3) report.errors.push('title slide: title, one-liner and phase list do not fit above the footer (shorten the title or one-liner)');
    if (showHero) {
      const hx = T.MX + lw + 0.4, hw = T.W - T.MX - hx, hh = T.H - 0.6 - 1.5;
      artPanel(s, hero.art_id || 'hero_missing', hero.alt, hx, 0.5, hw, hh, CFG.phases.predict.hex, hero.icon || 'microscope');
    }
    footer(s, true);
    notesOf.push(composeNotes({}, { lead: { label: 'PURPOSE OF THIS LESSON', items: spec.purpose }, tail: null }) + '\n\n' + composeNotes({}, { lead: { label: 'BEFORE CLASS', items: spec.before_class } }) + (spec.do_not_show.length ? '\n\n' + composeNotes({}, { lead: { label: 'DO NOT SHOW YET', items: spec.do_not_show } }) : ''));
  }

  // ===================== 2. How these lessons work (hidden, same in every deck) =====================
  {
    const s = startSlide('how', { hidden: true });
    let y = header(s, { pillText: 'Teacher only · hidden', pillFill: '444444', title: 'How these lessons work: one routine, five phases' });
    const rows = [
      ['predict', 'Students write their own idea BEFORE anyone teaches. Writing first gives every student a starting point.'],
      ['observe', 'Students look at evidence: a story, pictures, diagrams, a practical. They record what they see.'],
      ['explain', 'You help students make sense of the evidence. Now you can name the idea, law or equation.'],
      ['dqb', 'Students add evidence and new questions to the class board. The board shows how thinking grows.'],
      ['model', 'Students keep ONE model and revise it in a new colour each lesson. They say what evidence changed it.'],
    ];
    rows.forEach(([k, t], i) => {
      const ph = CFG.phases[k], yy = y + i * 0.62;
      s.addShape(pptx.ShapeType.roundRect, { x: T.MX, y: yy, w: 2.9, h: 0.5, rectRadius: 0.1, fill: { color: ph.hex }, line: { color: ph.hex, width: 0 } });
      s.addText(ph.label, { x: T.MX, y: yy, w: 2.9, h: 0.5, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 16, bold: true, color: onColour(ph.hex), margin: 0 });
      s.addText(t, { x: T.MX + 3.1, y: yy, w: T.contentW - 3.1, h: 0.5, valign: 'middle', fontFace: CFG.font, fontSize: 16, color: T.ink, margin: 0 });
    });
    y += 5 * 0.62 + 0.2;
    s.addText('Three habits in every lesson', { x: T.MX, y, w: 6, h: 0.35, fontFace: CFG.font, fontSize: 18, bold: true, color: T.ink, margin: 0 });
    s.addText([
      { text: 'Wait time. ', options: { bold: true } }, { text: 'After you ask a question, stay silent. Count slowly to 10.', options: { breakLine: true } },
      { text: "Don't correct yet. ", options: { bold: true } }, { text: 'In Predict, every idea is welcome. We test the ideas later.', options: { breakLine: true } },
      { text: 'Call on everyone. ', options: { bold: true } }, { text: 'Choose students yourself, not only raised hands.' },
    ], { x: T.MX, y: y + 0.4, w: 7.4, h: 1.1, fontFace: CFG.font, fontSize: 16, color: T.ink, margin: 0, valign: 'top', paraSpaceAfter: 4 });
    s.addShape(pptx.ShapeType.roundRect, { x: 8.3, y: y + 0.05, w: T.W - T.MX - 8.3, h: 1.45, rectRadius: 0.1, fill: { color: T.panel }, line: { color: T.rule, width: 1 } });
    s.addText([{ text: 'CHECK FOR UNDERSTANDING', options: { bold: true, breakLine: true } }, { text: 'A slide with the purple STOP - CHECK FOR UNDERSTANDING banner is a quick whole-class check. Use LOOK FOR and IF… in the notes.' }], { x: 8.5, y: y + 0.1, w: T.W - T.MX - 8.7, h: 1.35, fontFace: CFG.font, fontSize: 16, color: T.ink, margin: 0, valign: 'middle' });
    footer(s);
    notesOf.push(['TEACHER ONLY — HIDDEN SLIDE', '', 'HOW TO USE THE NOTES', 'Every slide has notes written for you, in the same order:',
      '• TIME — how long to spend.', '• DO — what to do, step by step.', '• SAY — words you can read aloud. Change them to suit your class.', '• WAIT TIME — how long to stay silent after a question.',
      '• LOOK FOR — what to listen and look for.', '• IF… — what to do if students are stuck or equipment fails.', '• WHY THIS WORKS — the reason behind the strategy.', '• ANSWER KEY — a model answer for every student task.',
      '', 'Open Presenter View in Slide Show to see the notes while students see the slide.'].join('\n'));
  }

  // ===================== 3. Lesson at a glance (hidden) =====================
  {
    const s = startSlide('glance', { hidden: true });
    const fb = footer(s);
    let y = header(s, { pillText: 'Teacher only · hidden', pillFill: '444444', title: `Lesson ${lessonNo} at a glance` });
    const gl = spec.glance, groupLabel = g => (g === 'opening' ? 'Opening' : g === 'summary' ? 'Summary' : CFG.phases[g].label);
    const total = gl.rows.reduce((a, r) => a + r.minutes, 0);
    const tw = 8.0;
    const rows = [['Phase', 'Time', 'What students do'], ...gl.rows.map(r => [groupLabel(r.group), `${r.minutes} min`, r.what]), ['Total', `${total} min`, '']];
    const stops0 = [];
    { let at = spec.unit_map_minutes + spec.goals_minutes + (spec.safety.rules.length ? spec.safety.minutes : 0);
      for (const sl of spec.slides) { if (sl.check_for_understanding && !(sl.cfu && sl.cfu.part === 2)) stops0.push(`STOP at minute ${at} - check${sl.cfu_about ? ' on ' + sl.cfu_about : ''}`); at += sl.minutes; }
      if (spec.exit_ticket) stops0.push(`Exit ticket at the end (${spec.exit_ticket})`); }
    const gMats = gl.materials.map(m => '• ' + m).join('\n'), gIdeas = (gl.big_ideas || []).map((b, i) => `${i + 1}. ${b}`).join('\n'), gStops = stops0.map(x => '• ' + x).join('\n');
    const colW = [1.9, 0.9, tw - 2.8];
    // the glance slide must fit: take the largest text size (12 down to 9 pt) whose left and right columns end above the footer
    const glanceBottom = p => {
      const tbl = rows.reduce((a, r, i) => a + Math.max(0.3, heightIn(r[2] || ' ', p, colW[2] - 0.2, i === 0) + 0.1), 0), rw0 = T.W - T.MX - (T.MX + tw + 0.3);
      let ry = y + heightIn('Materials per group', 13, rw0, true) + heightIn(gMats || 'None', p, rw0) + 0.1 + 0.2;
      if (gIdeas) ry += heightIn('Big ideas', 13, rw0, true) + heightIn(gIdeas, p, rw0) + 0.1 + 0.2;
      if (gStops) ry += heightIn('Where the stops are', 13, rw0, true) + heightIn(gStops, p, rw0) + 0.1;
      return Math.max(ry, y + tbl + 0.2 + heightIn('If equipment is short', 13, tw, true) + heightIn(gl.fallback, p + 1, tw) + 0.1);
    };
    let hpt = 12; while (hpt > 9 && glanceBottom(hpt) > fb) hpt -= 1;
    const tg = { x: T.MX, y, w: tw };
    const rowH = rows.map((r, i) => Math.max(0.3, heightIn(r[2] || ' ', hpt, colW[2] - 0.2, i === 0) + 0.1));
    const cells = rows.map((r, i) => r.map((c, ci) => {
      const g = i > 0 && i < rows.length - 1 ? gl.rows[i - 1].group : null, fill = i === 0 ? '555555' : (g && g !== 'opening' && g !== 'summary' ? tint(CFG.phases[g].hex, 0.75) : 'F3F4F6');
      return { text: c, options: { bold: i === 0 || ci === 0 || i === rows.length - 1, color: i === 0 ? 'FFFFFF' : T.ink, fill: { color: ci < 2 || i === 0 ? fill : 'FFFFFF' } } };
    }));
    s.addTable(cells, { x: tg.x, y: tg.y, w: tw, colW, rowH, fontFace: CFG.font, fontSize: hpt, valign: 'middle', border: { type: 'solid', pt: 0.75, color: 'BBBBBB' }, margin: [0.03, 0.08, 0.03, 0.08] });
    const tblH = rowH.reduce((a, v) => a + v, 0);
    // right column: materials + fallback
    const rx = T.MX + tw + 0.3, rw = T.W - T.MX - rx;
    const mats = gl.materials.map(m => '• ' + m).join('\n');
    const mh = heightIn('Materials per group', 13, rw, true) + heightIn(mats || 'None', hpt, rw) + 0.1;
    s.addText([{ text: 'Materials per group', options: { bold: true, fontSize: 13, breakLine: true } }, { text: mats || 'None', options: { fontSize: hpt } }], { x: rx, y, w: rw, h: mh, fontFace: CFG.font, color: T.ink, margin: 0, valign: 'top', fit: 'none' });
    // big ideas and where the stops are (CFU rules, steps 1 and 7)
    let sideY = y + mh + 0.2;
    const bigIdeas = gl.big_ideas || [];
    if (bigIdeas.length) {
      const txt = bigIdeas.map((b, i) => `${i + 1}. ${b}`).join('\n'), bh = heightIn('Big ideas', 13, rw, true) + heightIn(txt, hpt, rw) + 0.1;
      s.addText([{ text: bigIdeas.length > 1 ? 'Big ideas' : 'Big idea', options: { bold: true, fontSize: 13, breakLine: true } }, { text: txt, options: { fontSize: hpt } }], { x: rx, y: sideY, w: rw, h: bh, fontFace: CFG.font, color: T.ink, margin: 0, valign: 'top', fit: 'none' });
      sideY += bh + 0.2;
    }
    {
      let at = spec.unit_map_minutes + spec.goals_minutes + (spec.safety.rules.length ? spec.safety.minutes : 0);
      const stops = [];
      for (const sl of spec.slides) { if (sl.check_for_understanding && !(sl.cfu && sl.cfu.part === 2)) stops.push(`STOP at minute ${at} - check${sl.cfu_about ? ' on ' + sl.cfu_about : ''}`); at += sl.minutes; }
      if (spec.exit_ticket) stops.push(`Exit ticket at the end (${spec.exit_ticket})`);
      if (stops.length) {
        const txt = stops.map(x => '• ' + x).join('\n'), sh = heightIn('Where the stops are', 13, rw, true) + heightIn(txt, hpt, rw) + 0.1;
        s.addText([{ text: 'Where the stops are', options: { bold: true, fontSize: 13, breakLine: true } }, { text: txt, options: { fontSize: hpt } }], { x: rx, y: sideY, w: rw, h: sh, fontFace: CFG.font, color: CFU_HEX, margin: 0, valign: 'top', fit: 'none' });
        sideY += sh;
      }
    }
    const fh = heightIn('If equipment is short', 13, tw, true) + heightIn(gl.fallback, hpt + 1, tw) + 0.1;
    s.addText([{ text: 'If equipment is short', options: { bold: true, fontSize: 13, breakLine: true } }, { text: gl.fallback, options: { fontSize: hpt + 1 } }], { x: T.MX, y: y + tblH + 0.2, w: tw, h: fh, fontFace: CFG.font, color: T.ink, margin: 0, valign: 'top', fit: 'none' });
    // fallback sits under the table (left), materials in the right column; resources get their own hidden slide
    const rightBottom = Math.max(y + mh, sideY), leftBottom = y + tblH + 0.2 + fh;
    if (Math.max(rightBottom, leftBottom) > fb) report.errors.push(`glance slide too tall: content ends at ${Math.max(rightBottom, leftBottom).toFixed(2)} in, footer starts at ${fb.toFixed(2)} in`);
    notesOf.push(['TEACHER ONLY — HIDDEN SLIDE', '', 'IF EQUIPMENT OR MATERIALS ARE MISSING', gl.fallback, ...(res.length ? ['', 'The ARES resources for this lesson, with a match note for each, are on the next hidden slide.'] : [])].join('\n'));
  }

  // ===================== 3b. ARES resources (hidden): icon, match tag, title, why =====================
  if (res.length) {
    const s = startSlide('resources', { hidden: true });
    const fb = footer(s);
    const y = header(s, { pillText: 'Teacher only · hidden', pillFill: '444444', title: `ARES resources for Lesson ${lessonNo}` });
    const tagColour = { best_match: '2E7D32', preview_first: 'B26A00', use_later: '1565C0', do_not_use: 'B71C1C' }, tagText = { best_match: 'BEST MATCH', preview_first: 'PREVIEW FIRST', use_later: 'USE LATER', do_not_use: 'DO NOT USE' };
    const ncol = res.length > 5 ? 2 : 1, gapx = 0.3, cw = (T.contentW - gapx * (ncol - 1)) / ncol, perCol = Math.ceil(res.length / ncol);
    const noteOf = r => (matchOf[r.key] || { match: 'preview_first', note: '' });
    let pt = 15, placed = null;
    for (; pt >= CFG.hidden_min_pt; pt--) {
      const hs = res.map(r => { const mn = noteOf(r); return Math.max(0.62, heightIn(`${tagText[mn.match]}  ${r.title}`, pt, cw - 0.75, true) + heightIn(`${r.source}. ${mn.note || ''}`, pt - 1, cw - 0.75) + 0.2); });
      const colH = c => hs.slice(c * perCol, (c + 1) * perCol).reduce((a, v) => a + v + 0.08, 0);
      if (Math.max(...Array.from({ length: ncol }, (_, c) => colH(c))) <= fb - y) { placed = hs; break; }
    }
    if (!placed) { placed = res.map(() => 0.62); report.errors.push('resources slide: the match notes do not fit even at the minimum size (shorten the notes)'); pt = CFG.hidden_min_pt; }
    const colY = Array(ncol).fill(y);
    res.forEach((r, i) => {
      const c = Math.floor(i / perCol), x = T.MX + c * (cw + gapx), h = placed[i], mn = noteOf(r), link = mn.match === 'do_not_use' ? undefined : { url: r.url, tooltip: r.title };
      s.addShape(pptx.ShapeType.roundRect, { x, y: colY[c], w: cw, h, rectRadius: 0.08, fill: { color: mn.match === 'do_not_use' ? 'FDECEA' : (mn.match === 'best_match' ? 'EAF6EC' : (mn.match === 'use_later' ? 'E8F0FB' : 'FFF6E5')) }, line: { color: tagColour[mn.match], width: 1 } });
      s.addImage({ path: r.iconPath, x: x + 0.12, y: colY[c] + (h - 0.42) / 2, w: 0.42, h: 0.42, hyperlink: link, altText: `${r.title} (${r.content_type}) - opens an ARES resource` });
      s.addText([{ text: tagText[mn.match] + '  ', options: { bold: true, color: tagColour[mn.match], fontSize: pt - 2 } }, { text: r.title, options: { bold: true, color: '1F4E79', fontSize: pt, hyperlink: link, breakLine: true } }, { text: `${r.source}. ${mn.note || ''}`, options: { color: T.ink, fontSize: pt - 1 } }], { x: x + 0.65, y: colY[c], w: cw - 0.75, h, fontFace: CFG.font, margin: 0, valign: 'middle', fit: 'none' });
      colY[c] += h + 0.08;
    });
    const resLines = gl_notes_lines();
    notesOf.push(['TEACHER ONLY — HIDDEN SLIDE', '', 'RESOURCE LINKS (plain URLs, for printed copies)', ...resLines.map(l => '• ' + l), '', 'Click an icon in Slide Show to open the resource in ARES. DO NOT USE resources are listed so you know why they were left out.'].join('\n'));
    function gl_notes_lines() { return spec.glance.resource_notes.map(rn => { const r = resMap[rn.key]; return r ? `${tagText[rn.match]}: ${r.title} (${r.source}, ${r.content_type}). ${rn.note}  ${r.url}` : `UNKNOWN KEY ${rn.key}`; }); }
  }

  // ===================== 4. Unit map =====================
  {
    const s = startSlide('unitmap');
    decor(s, CFG.phases.observe.hex);
    const fb = footer(s);
    let y = header(s, { pillText: 'Unit map', pillFill: '111111', title: 'Where we are in the unit' });
    const n = data.LESSONS.length;
    const mapTitle = i => ((spec.unit_map_titles || []).length === n && spec.unit_map_titles[i]) || data.LESSONS[i].title;
    // 'So far' and the driving question sit under the rows; measure them first so the rows get the real space left
    // 2026-12-12: a lesson with no 'So far' text (L1 decks) leaves the line out instead of printing a bare 'So far:'
    const hasSo = String(spec.so_far ?? '').trim() !== '';
    const so = `So far: ${spec.so_far}`, dq = `Driving question: ${drivingQuestion(data.UNIT)}`;
    const sh = hasSo ? heightIn(so, 18, T.contentW - 0.4) : 0, dh = heightIn(dq, 18, T.contentW - 0.5, true);
    const soGap = hasSo ? 0.15 : 0;
    const rowsRoom = fb - y - (0.15 + sh + soGap + dh + 0.3);
    // a layout: ncol columns, title pt, here-label pt, minimum row height, number-circle size, column gap
    const mk = (ncol, pt, herePt, minRow, dot, gap) => {
      const perCol = Math.ceil(n / ncol), colw = (T.contentW - gap * (ncol - 1)) / ncol;
      const hereW = ncol === 2 ? 1.5 : widthIn('YOU ARE HERE', herePt, true) + 0.1, textX = dot + 0.24;
      const textW = cur => colw - textX - 0.08 - (cur ? hereW + 0.05 : 0);
      // measure each row at the width it is really drawn at: the current lesson is bold and shares its row with 'YOU ARE HERE'
      const rowH = data.LESSONS.map((l, i) => { const cur = l.number === lessonNo; return Math.max(minRow, heightIn(mapTitle(i), pt, textW(cur) - 0.05, cur) + 0.14); });
      const colH = c => rowH.slice(c * perCol, (c + 1) * perCol).reduce((a, v) => a + v, 0);
      let tallest = 0; for (let c = 0; c < ncol; c++) tallest = Math.max(tallest, colH(c));
      return { ncol, pt, herePt, dot, gap, perCol, colw, hereW, textX, textW, rowH, tallest };
    };
    let L = null, tight = false;
    // two columns, 18 down to 14 pt (all units up to 16 lessons: unchanged from before 2026-12-12)
    // 2026-12-11 (Statistics I, 16 lessons): eight rows of 0.46 in ran 0.05 in into the footer at any font size; with 8+ rows a column may use 0.42 in rows
    const minRow2 = Math.ceil(n / 2) >= 8 ? 0.42 : 0.46;
    for (let pt = 18; pt >= 14 && !L; pt--) { const c = mk(2, pt, 12, minRow2, 0.38, 0.4); if (c.tallest <= fb - y - 1.9) L = c; }
    if (!L) { const c = mk(2, 14, 12, minRow2, 0.38, 0.4); if (c.tallest <= rowsRoom) L = c; }
    // 2026-12-12 (Periodicity, 34 lessons): two columns of 17 ran 3.8 in under the footer and the logos. Long units use
    // three, then four columns with smaller rows; the current row keeps its bold title, fill and 'YOU ARE HERE'.
    for (const ncol of [3, 4]) for (let pt = 14; pt >= 11 && !L; pt--) {
      const c = mk(ncol, pt, Math.min(12, pt), Math.max(0.3, pt * 0.025), Math.min(0.32, pt * 0.024), 0.3);
      if (c.tallest <= rowsRoom) L = c;
    }
    if (!L) { L = mk(4, 11, 11, 0.3, 0.27, 0.3); tight = true; }
    const { ncol, pt, herePt, perCol, colw, hereW, textX, textW, rowH } = L;
    const colY = Array(ncol).fill(y);
    data.LESSONS.forEach((l, i) => {
      const c = Math.floor(i / perCol), x = T.MX + c * (colw + L.gap), cur = l.number === lessonNo, done = l.number < lessonNo;
      const yy = colY[c], h = rowH[i];
      s.addShape(pptx.ShapeType.roundRect, { x, y: yy, w: colw, h: h - 0.06, rectRadius: 0.08, fill: { color: cur ? CFG.phases.observe.hex : (done ? 'E8EAED' : T.panel) }, line: { color: cur ? shade(CFG.phases.observe.hex, 0.4) : T.rule, width: cur ? 2 : 0.75 } });
      const dd = Math.min(L.dot, h - 0.1);
      s.addShape(pptx.ShapeType.ellipse, { x: x + 0.1, y: yy + (h - 0.06) / 2 - dd / 2, w: dd, h: dd, fill: { color: cur ? T.dark : (done ? '888888' : 'FFFFFF') }, line: { color: cur ? T.dark : '888888', width: 1 } });
      s.addText(String(l.number), { x: x + 0.1, y: yy + (h - 0.06) / 2 - dd / 2, w: dd, h: dd, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: ncol > 2 ? Math.min(12, pt - 1) : 12, bold: true, color: cur ? 'FFFFFF' : (done ? 'FFFFFF' : T.ink), margin: 0 });
      s.addText(mapTitle(i), { x: x + textX, y: yy, w: textW(cur), h: h - 0.06, valign: 'middle', fontFace: CFG.font, fontSize: pt, bold: cur, color: T.ink, margin: 0, fit: 'none' });
      if (cur) s.addText('YOU ARE HERE', { x: x + colw - hereW - 0.1, y: yy, w: hereW, h: h - 0.06, align: 'right', valign: 'middle', fontFace: CFG.font, fontSize: herePt, bold: true, color: T.dark, margin: 0 });
      colY[c] += h;
    });
    if (ncol > 2) report.warnings.push(`unit map: ${n} lessons drawn in ${ncol} columns at ${pt} pt`);
    const by = Math.max(...colY) + 0.15;
    if (hasSo) s.addText(so, { x: T.MX, y: by, w: T.contentW, h: sh, fontFace: CFG.font, fontSize: 18, color: T.ink, margin: 0, valign: 'top', fit: 'none' });
    const dy = by + sh + soGap;
    s.addShape(pptx.ShapeType.roundRect, { x: T.MX, y: dy, w: T.contentW, h: dh + 0.3, rectRadius: 0.1, fill: { color: T.dark }, line: { color: T.dark, width: 0 } });
    s.addText(dq, { x: T.MX + 0.25, y: dy + 0.05, w: T.contentW - 0.5, h: dh + 0.2, fontFace: CFG.font, fontSize: 18, bold: true, color: 'FFFFFF', margin: 0, valign: 'middle', fit: 'none' });
    if (dy + dh + 0.3 > fb) report.errors.push(`unit map: ${tight ? 'lesson titles do not fit: ' : ''}content ends at ${(dy + dh + 0.3).toFixed(2)} in, footer starts at ${fb.toFixed(2)} in`);
    notesOf.push(composeNotes(spec.unit_map_notes, { time: spec.unit_map_minutes, lead: null }));
  }

  // ===================== 5. Goals and key words =====================
  {
    const s = startSlide('goals');
    decor(s, CFG.phases.predict.hex);
    const fb = footer(s);
    let y = header(s, { pillText: 'Today', pillFill: '111111', title: 'By the end of this lesson you can…' });
    const gw = 7.0, goalCol = [CFG.phases.predict.hex, CFG.phases.observe.hex, CFG.phases.explain.hex];
    let pt = 26; const goalH = (p) => spec.goals.map(g => Math.max(0.75, heightIn(g, p, gw - 0.95) + 0.2));
    while (pt > 20 && goalH(pt).reduce((a, v) => a + v, 0) + 0.2 * 2 > fb - y) pt--;
    let gy = y;
    spec.goals.forEach((g, i) => {
      const h = goalH(pt)[i], c = goalCol[i % 3];
      s.addShape(pptx.ShapeType.ellipse, { x: T.MX, y: gy + h / 2 - 0.28, w: 0.56, h: 0.56, fill: { color: c }, line: { color: c, width: 0 } });
      s.addText(String(i + 1), { x: T.MX, y: gy + h / 2 - 0.28, w: 0.56, h: 0.56, align: 'center', valign: 'middle', fontFace: CFG.font, fontSize: 20, bold: true, color: onColour(c), margin: 0 });
      const [first, ...rest] = g.split(' ');
      s.addText([{ text: first + ' ', options: { bold: true } }, { text: rest.join(' ') }], { x: T.MX + 0.8, y: gy, w: gw - 0.8, h, valign: 'middle', fontFace: CFG.font, fontSize: pt, color: T.ink, margin: 0, fit: 'none' });
      gy += h + 0.2;
    });
    if (gy - 0.2 > fb) report.errors.push('goals do not fit');
    if (spec.goals_caption) {   // optional one-line student caption under the goals (hand-added in a spec, e.g. a home-safety line; Mark 2026-12-11)
      const cw = gw, ch = heightIn(spec.goals_caption, 16, cw) + 0.1;
      if (gy + ch > fb) report.errors.push('goals caption does not fit');
      s.addText(spec.goals_caption, { x: T.MX, y: gy, w: cw, h: ch, valign: 'top', fontFace: CFG.font, fontSize: 16, bold: true, color: 'B71C1C', margin: 0, fit: 'none' });
    }
    const kx = T.MX + gw + 0.4, kw = T.W - T.MX - kx;
    let kpt = 18; const kh = (p) => heightIn('Key words', p + 2, kw - 0.4, true) + 0.15 + spec.key_words.reduce((a, k) => a + heightIn(k.word, p, kw - 0.4, true) + heightIn(k.definition, p - 2, kw - 0.4) + 0.12, 0);
    while (kpt > 14 && kh(kpt) + 0.4 > fb - y) kpt--;
    if (kpt < CFG.min_pt) report.warnings.push(`key words set at ${kpt}pt (below ${CFG.min_pt}pt student minimum)`);
    if (kh(kpt) + 0.4 > fb - y) report.errors.push('key words do not fit');
    s.addShape(pptx.ShapeType.roundRect, { x: kx, y, w: kw, h: kh(kpt) + 0.4, rectRadius: 0.12, fill: { color: T.panel }, line: { color: T.rule, width: 1 } });
    const runs = [{ text: 'Key words', options: { bold: true, fontSize: kpt + 2, breakLine: true, paraSpaceAfter: 6 } }];
    spec.key_words.forEach((k, i) => { runs.push({ text: k.word, options: { bold: true, fontSize: kpt, breakLine: true } }); runs.push({ text: k.definition, options: { fontSize: kpt - 2, color: T.muted, breakLine: i < spec.key_words.length - 1, paraSpaceAfter: 6 } }); });
    s.addText(runs, { x: kx + 0.2, y: y + 0.2, w: kw - 0.4, h: kh(kpt), fontFace: CFG.font, color: T.ink, margin: 0, valign: 'top', fit: 'none' });
    notesOf.push(composeNotes(spec.goals_notes, { time: spec.goals_minutes }));
  }

  // ===================== 6. Safety (practicals and demonstrations only) =====================
  if (spec.safety.rules.length) {
    const s = startSlide('safety');
    const fb = footer(s);
    let y = header(s, { pillText: 'Safety first', pillFill: 'B71C1C', title: spec.safety.title });
    render(pptx, s, [{ type: 'numbered', items: spec.safety.rules }], { x: T.MX, y, w: T.contentW, h: fb - y }, { phaseHex: 'B71C1C', report });
    notesOf.push(composeNotes(spec.safety.notes, { time: spec.safety.minutes }));
  }

  // ===================== 7. Phase slides =====================
  const phaseMinutes = {};
  for (const sl of spec.slides) phaseMinutes[sl.phase] = (phaseMinutes[sl.phase] || 0) + sl.minutes;
  const seenPhase = new Set();
  // The lesson sequence is the master: a check that is not in the lesson sequence does not appear in the deck. Decks built from the CFU files
  // carry no quiz-question links (those were the old per-question checks).
  const quizPlan = Array.isArray(spec.cfu_expected) ? { unplaced: [], bySlide: new Map() } : quizLinks.plan(meta, lessonNo, spec.slides);
  if (quizPlan.unplaced.length) report.warnings.push(`quiz questions with no slide in their phase (no link placed): ${quizPlan.unplaced.join(', ')}`);
  for (const [slideIdx, sl] of spec.slides.entries()) {
    const ph = CFG.phases[sl.phase], s = startSlide('phase', { label: sl.phase });
    if (sl.check_for_understanding) {
      cfuSlide(s, sl);
      const first0 = !seenPhase.has(sl.phase); seenPhase.add(sl.phase);
      const ph0 = first0 ? `${ph.label.toUpperCase()}${sl.phase === 'dqb' ? '' : ' PHASE'} (${plural(phaseMinutes[sl.phase])} total)` : undefined;
      notesOf.push(composeNotes(sl.notes, { phaseHeader: ph0, time: sl.minutes, timeNote: sl.time_note, resourceLines: [] }));
      continue;
    }
    decor(s, ph.hex);
    const fb = footer(s);
    const y = header(s, { phase: sl.phase, pillText: ph.label, title: sl.title, subtitle: sl.subtitle,
      materialsCue: sl.materials_cue, badge: PHASE_ICON[sl.phase] });
    const art = sl.blocks.find(bk => bk.type === 'illustration');
    const hasTimers = sl.timers && sl.timers.length;
    const micro = art && art.items[0] !== 'micro_phloem_sieve_plates' && microInfo(art.items[0]), onlyArt = art && sl.blocks.every(bk => bk.type === 'illustration');
    const wideArt = art && art.style === 'emphasis' && artPath(art.items[0]);   // emphasis: large centred panel
    const landscape = art && !micro && artPath(art.items[0]) && pngRatio(artPath(art.items[0])) > 1.2;   // a wider column for a wide drawing
    const aw = art ? (micro ? (onlyArt ? T.contentW - 0.4 : 6.3) : landscape ? 6.3 : Math.min(4.6, fb - y)) : 0;
    let region = { x: T.MX, y, w: T.contentW - (art ? aw + 0.4 : 0), h: fb - y };
    if (wideArt) {
      // PNG dimensions retain the illustration's proportions in the wide panel.
      const ratio = pngRatio(wideArt);
      const ah = Math.min(T.contentW / ratio, fb - y - 0.65);
      const aw = ah * ratio;
      region.w = T.contentW;
      s.addImage({ path: wideArt, objectName: ART_OBJECT, x: (T.W - aw) / 2, y, w: aw, h: ah, altText: art.text });
      region = { ...region, y: y + ah + 0.12, h: fb - y - ah - 0.12 };
    } else if (art && onlyArt && !(sl.resources || []).length && !quizPlan.bySlide.get(slideIdx)) {
      // A slide that is only a picture: full height, centred, timers in a column beside it.
      artPanel(s, art.items[0], art.text, T.MX, y, T.contentW - (hasTimers ? 2.5 : 0), fb - y, ph.hex, PHASE_ICON[sl.phase]);
      if (hasTimers) timerColumn(s, sl.timers, y);
    } else if (art) {
      const ax = T.W - T.MX - aw;
      const timerGap = 0.12, timerHeight = 0.95;
      const timersPerRow = Math.max(1, Math.min(2, Math.floor(aw / 2)));
      const timerRows = hasTimers ? Math.ceil(sl.timers.length / timersPerRow) : 0;
      const timerSpace = timerRows * (timerHeight + timerGap);
      const pictureHeight = !hasTimers && !micro ? Math.min(aw, fb - y) : fb - y - timerSpace;
      if (pictureHeight < 1) report.errors.push(`slide '${sl.title}' leaves less than 1 in for the picture above its timers`);
      artPanel(s, art.items[0], art.text, ax, y, aw, Math.max(1, pictureHeight), ph.hex, PHASE_ICON[sl.phase]);
      if (hasTimers) {
        const timerWidth = Math.min(2.3, (aw - timerGap * (timersPerRow - 1)) / timersPerRow);
        sl.timers.forEach((t, i) => {
          const row = Math.floor(i / timersPerRow);
          const count = Math.min(timersPerRow, sl.timers.length - row * timersPerRow);
          const rowWidth = count * timerWidth + (count - 1) * timerGap;
          const tx = ax + (aw - rowWidth) / 2 + (i % timersPerRow) * (timerWidth + timerGap);
          const ty = fb - timerSpace + timerGap + row * (timerHeight + timerGap);
          timerPill(s, t, tx, ty, timerWidth);
        });
      }
    } else if (hasTimers) { region = { ...region, w: region.w - 2.5 }; timerColumn(s, sl.timers, y); }
    // resource icons referenced by the slide go in a final block
    const blocks = sl.blocks.filter(bk => bk.type !== 'illustration');
    if (sl.resources && sl.resources.length) {
      for (const k of sl.resources) { const m = matchOf[k]; if (m && m.match === 'do_not_use') report.errors.push(`slide '${sl.title}' shows resource ${k}, which the glance notes mark DO NOT USE`); }
      blocks.push({ type: 'resource', resource_keys: sl.resources });
    }
    const qlinks = quizPlan.bySlide.get(slideIdx) || [];
    if (qlinks.length) blocks.push({ type: 'quizlink', links: qlinks });
    render(pptx, s, blocks, region, { phaseHex: ph.hex, report, resources: resMap, label: sl.title });
    const first = !seenPhase.has(sl.phase); seenPhase.add(sl.phase);
    const phaseHeader = first ? `${ph.label.toUpperCase()}${sl.phase === 'dqb' ? '' : ' PHASE'} (${plural(phaseMinutes[sl.phase])} total)` : undefined;
    const resLines = (sl.resources || []).map(k => resMap[k] ? `${resMap[k].title} (${resMap[k].source}): ${resMap[k].url}` : null).filter(Boolean);
    qlinks.forEach(l => resLines.push(`Quiz question ${l.q} (opens in ARES; you start capture there): ${l.url}`));
    notesOf.push(composeNotes(sl.notes, { phaseHeader, time: sl.minutes, timeNote: sl.time_note, resourceLines: resLines }));
    if (qlinks.length) quizRows.push(...qlinks.map(l => ({ slide: report.slides.length, ...l })));
  }

  // ===================== 8. Summary table =====================
  {
    const sm = spec.summary;
    // An independent assessment may reserve its summary for the teacher's review after collection.
    const teacherOnly = sm.teacher_only === true;
    const s = startSlide('summary', { hidden: teacherOnly });
    decor(s, CFG.phases.model.hex);
    const fb = footer(s);
    const subtitle = teacherOnly ? 'Use after collecting all independent work.' : `Fill in the Lesson ${lessonNo} row of your Summary Table.`;
    const y = header(s, {
      phase: 'model', pillText: teacherOnly ? 'Teacher only · hidden' : 'Summary Table', pillFill: '111111',
      badge: 'memo', title: `Summary Table: Lesson ${lessonNo}`, subtitle,
    });
    const blocks = [{ type: 'columns', columns: [
      { icon: 'eyes', heading: 'What did I observe?', text: sm.observe_prompt }, { icon: 'books', heading: 'What did I learn?', text: sm.learn_prompt }, { icon: 'lightbulb', heading: 'How does this explain the phenomenon?', text: sm.explain_prompt },
    ] }];
    const nextLesson = String(sm.next_lesson || '').replace(/^\s*next lesson\s*:?\s*$/i, '')
      .replace(/^\s*next lesson:\s*/i, '').trim();
    if (nextLesson) blocks.push({ type: 'text', text: `Next lesson: ${nextLesson}`, style: 'emphasis' });
    render(pptx, s, blocks, { x: T.MX, y, w: T.contentW, h: fb - y }, { phaseHex: '777777', report });
    const ak = [`Observe: ${sm.answer_observe}`, `Learn: ${sm.answer_learn}`, `Explain: ${sm.answer_explain}`];
    const timeNote = teacherOnly ? 'teacher review after collection' : 'at the end, or as homework';
    notesOf.push(composeNotes({ ...(sm.notes || {}), answer_key: ak }, { time: sm.minutes, timeNote, tail: { label: 'TEACHER REFLECTION', items: sm.reflection } }));
  }

  // ---- minutes check (authoring repair loop reads this) ----
  const sum = (spec.unit_map_minutes + spec.goals_minutes + (spec.safety.rules.length ? spec.safety.minutes : 0) + spec.slides.reduce((a, s) => a + s.minutes, 0) + spec.summary.minutes);
  if (sum !== lessonLen) report.errors.push(`slide minutes add up to ${sum}, lesson is ${lessonLen} minutes`);
  const gsum = spec.glance.rows.reduce((a, r) => a + r.minutes, 0);
  if (gsum !== lessonLen) report.errors.push(`glance rows add up to ${gsum}, lesson is ${lessonLen} minutes`);

  const shown = footers.filter(f => !f.slide.hidden);
  for (const f of new Set([shown[0], shown.at(-1)])) f.draw();

  report.notes_count = notesOf.length;
  return pptx.write({ outputType: 'nodebuffer' }).then(async buf => {
    const out = await withNotes(buf, notesOf, ids, specIdentity(spec, 'Presentation'), attr.slideLines);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, out);
    fs.writeFileSync(outPath.replace(/\.pptx$/, '.layout.json'), JSON.stringify(report, null, 1));
    const qp = outPath.replace(/\.pptx$/, '.quizlinks.csv');
    if (quizRows.length) fs.writeFileSync(qp, ['slide,quiz_id,version,question_id,url,phase,placement,status', ...quizRows.map(r => [r.slide, r.quiz, r.version, r.q, r.url, r.phase, JSON.stringify(r.placement), 'auto: spread across the phase; confirm the transition'].join(','))].join('\n') + '\n');
    else if (fs.existsSync(qp)) fs.unlinkSync(qp);
    return report;
  });
}

// pptxgenjs writes a notes string as ONE text run, so line breaks are lost in PowerPoint. Rewrite each
// notes body as real paragraphs with the labels in bold.
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const LABEL = /^(BIG IDEA BEING CHECKED$|WHAT EACH WRONG ANSWER MEANS$|NEXT$|PURPOSE$|PURPOSE OF THIS LESSON|BEFORE CLASS|DO NOT SHOW YET|TIME:|DO$|SAY$|WAIT TIME$|LOOK FOR$|IF…$|WHY THIS WORKS$|ANSWER KEY$|SCIENCE NOTE FOR YOU$|TEACHER REFLECTION$|RESOURCE LINKS|RESOURCES FROM|IF EQUIPMENT|HOW TO USE|TEACHER ONLY|[A-Z][A-Z ]+ PHASE \(|DRIVING QUESTION BOARD \()/;
// pptxgenjs embeds a separate copy of an image for every use (the logos on every slide, each icon...). Collapse identical
// media files to one and repoint the slide relationships: a deck drops from ~12 MB to a few MB.
async function dedupeMedia(zip) {
  const crypto = require('crypto');
  const canon = new Map(), remap = new Map();
  for (const name of Object.keys(zip.files).filter(n => /^ppt\/media\/./.test(n) && !zip.files[n].dir)) {
    const h = crypto.createHash('sha1').update(await zip.file(name).async('nodebuffer')).digest('hex') + path.extname(name);
    if (canon.has(h)) remap.set(path.basename(name), path.basename(canon.get(h))); else canon.set(h, name);
  }
  for (const n of Object.keys(zip.files).filter(n => /^ppt\/(slides|notesSlides|slideLayouts|slideMasters)\/_rels\/.+\.rels$/.test(n))) {
    let x = await zip.file(n).async('string'), changed = false;
    x = x.replace(/Target="\.\.\/media\/([^"]+)"/g, (m, f) => { if (remap.has(f)) { changed = true; return `Target="../media/${remap.get(f)}"`; } return m; });
    if (changed) zip.file(n, x);
  }
  for (const f of remap.keys()) zip.remove('ppt/media/' + f);
  return remap.size;
}
function notesFooter(lines) {
  // The notes page is 7.5 x 13 1/3 in. Put a fixed footer below the notes body.
  return '<p:sp><p:nvSpPr><p:cNvPr id="50" name="File attribution"/>' +
    '<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>' +
    '<p:spPr><a:xfrm><a:off x="457200" y="11430000"/><a:ext cx="5943600" cy="457200"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>' +
    '<p:txBody><a:bodyPr wrap="square" lIns="0" rIns="0" tIns="0" bIns="0"/><a:lstStyle/>' +
    lines.map(line => '<a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-GB" sz="1200"><a:latin typeface="Calibri"/>' +
      '</a:rPr><a:t>' + esc(line.map(run => run.text).join('')) + '</a:t></a:r></a:p>').join('') +
    '</p:txBody></p:sp>';
}
async function withNotes(buf, notesOf, ids, identity, footerLines) {
  const zip = await JSZip.loadAsync(buf);
  for (let i = 0; i < notesOf.length; i++) {
    const p = `ppt/notesSlides/notesSlide${i + 1}.xml`;
    let xml = await zip.file(p).async('string');
    xml = notesPage(xml, notesOf[i], LABEL);
    xml = xml.replace('</p:spTree>', notesFooter(footerLines) + '</p:spTree>');
    zip.file(p, xml);
    const slidePath = `ppt/slides/slide${i + 1}.xml`;
    const slideXml = await zip.file(slidePath).async('string');
    // Match the 64 px radius of the original 1024 px illustrations, including on square source images.
    const rounded = slideXml.replace(/<p:pic>[\s\S]*?<\/p:pic>/g, picture => picture.includes(`name="${ART_OBJECT}"`)
      ? picture.replace('<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
        '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 6250"/></a:avLst></a:prstGeom>')
      : picture);
    const grouped = await require('./lib/svg_picture').embedPictures(zip, i + 1, criticalTemperature(groupColumns(rounded)));
    if (grouped !== slideXml) zip.file(slidePath, grouped);
  }
  await dedupeMedia(zip);
  await require('./lib/normalise').normaliseOfficeZip(zip, { keywords: `${ids.unitId} ${ids.lessonId}` });   // IDs in docProps keywords; fixed dates: same content, same bytes (issue 30)
  await stampOfficeZip(zip, identity);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', platform: 'UNIX' });
}

if (require.main === module) {
  const [dataPath, no, specPath, out] = process.argv.slice(2);
  if (!out) { console.error('usage: build_deck.js <data.json> <lessonNo> <spec.json> <out.pptx>'); process.exit(2); }
  build(dataPath, +no, specPath, out).then(r => {
    console.log(`built ${out}: ${r.slides.length} slides, ${r.errors.length} layout error(s), ${r.warnings.length} warning(s)`);
    r.errors.forEach(e => console.log('  ERROR ' + e)); r.warnings.forEach(w => console.log('  warn  ' + w));
    process.exit(r.errors.length ? 1 : 0);
  }).catch(e => { console.error(e.stack || e.message); process.exit(2); });
}
module.exports = { build, lessonLength, composeNotes, checkIds, ledgerPath };
