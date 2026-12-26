'use strict';
// Teacher aids as Word files (System-A style package): node build_aids.js DATA.json LESSON SPEC.json AIDS.json OUTDIR
//   TeacherNotes.docx  - everything a teacher needs beside the deck: preparation, per-slide notes, handout answer keys (no model call)
//   <NN>_<Kind>_<Title>.docx - each handout the model authored (student-facing, no answers)
const fs = require('fs');
const JSZip = require('jszip');
const { normaliseBuffer } = require('./lib/normalise');   // fixed dates: same content, same bytes (issue 30)
const path = require('path');
const D = require('docx');
const { deckAttribution } = require('./lib/attr');
const { wordFigure } = require('./lib/word_figures');
const { typeset } = require('./lib/typeset');
const { specIdentity, aidIdentity, identityOptions } = require('../lib/document_ids');   // document IDs (issue 356)
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType, AlignmentType, PageBreak, Footer, ExternalHyperlink } = D;
const [dataPath, lessonNo, specPath, aidsPath, outDir] = process.argv.slice(2);
const data = JSON.parse(fs.readFileSync(dataPath, 'utf8'));
const lesson = data.LESSONS.find(l => l.number === Number(lessonNo));
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
// Normalise personal fields in legacy inputs without changing scientific names or prompts.
function personalField(key, value) {
  if (typeof value !== 'string') return value;
  if (key === 'heading' && /^\s*(?:your )?names?\s*$/i.test(value)) return 'Student number';
  return value.replace(/^(\s*(?:(?:student|learner|pupil|observer|runner|collector|partner|group member)(?:['’]s)? |your )?)(?:full )?(?:name(?:s|\(s\))?|initials)(?=\s*[:_])/gim,
    (_, prefix) => prefix.trim() ? prefix + 'student number' : 'Student number');
}
const aids = fs.existsSync(aidsPath) ? JSON.parse(fs.readFileSync(aidsPath, 'utf8'), personalField) : { aids: [] };
const FONT = 'Calibri', INK = '1B2733';
const PHASE = { predict: '47C6E4', observe: 'D7DF23', explain: 'CF128C', dqb: 'FCBA63', model: 'E44145' };
const NAME = { predict: 'Predict', observe: 'Observe', explain: 'Explain', dqb: 'Driving Question Board', model: 'Model Building' };

const run = (t, o = {}) => new TextRun({ text: String(t), font: FONT, color: INK, ...o });
const runs = (t, o = {}) => typeset(t).map(([text, how]) => run(text, { ...o, ...how }));
const para = (t, o = {}) => new Paragraph({ spacing: { after: 100 }, ...o, children: [].concat(typeof t === 'string' ? runs(t, o.run || {}) : t) });
const h1 = t => new Paragraph({ spacing: { before: 120, after: 160 }, children: [run(t, { bold: true, size: 36 })] });
const h2 = (t, color, keep) => new Paragraph({ keepNext: keep, spacing: { before: 260, after: 100 }, border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: color || 'BBBBBB', space: 2 } }, children: [run(t, { bold: true, size: 26 })] });
const label = (l, t) => new Paragraph({ spacing: { after: 60 }, children: [run(l + ' ', { bold: true }), ...runs(t)] });
const bullet = t => new Paragraph({ bullet: { level: 0 }, spacing: { after: 50 }, children: runs(t) });
const bd = { style: BorderStyle.SINGLE, size: 6, color: '888888' };
const borders = { top: bd, bottom: bd, left: bd, right: bd };
const W = 9900; // A4 portrait content width (DXA) with 0.75in margins ~ 9900
let figureId = 0;
function table(rows, followed) {
  const n = Math.max(...rows.map(r => r.length)), cw = Math.floor(W / n);
  // A short table stays on one page and every table repeats its header row. Without this,
  // LibreOffice could print the header at the foot of a page and drop the rows altogether.
  const whole = rows.length <= 14;
  return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: Array(n).fill(cw), rows: rows.map((r, i) => new TableRow({ cantSplit: true, tableHeader: i === 0, children: Array.from({ length: n }, (_, c) => new TableCell({ borders, width: { size: cw, type: WidthType.DXA }, margins: { top: 80, bottom: i ? 260 : 80, left: 100, right: 100 }, shading: i === 0 ? { type: ShadingType.CLEAR, fill: 'E8EEF4' } : undefined, children: r[c]?.figure ? [wordFigure(r[c].figure, ++figureId, cw / 20 - 12)] :
    String(r[c] || '').split('\n').map((line, j, all) => new Paragraph({ keepNext: j < all.length - 1 || (whole && (i < rows.length - 1 || followed)), children: runs(line, { bold: i === 0 }) })) })) })) });
}
// A card's first line is its title when more text follows it.
// A card is its text, or {text, figure} for a drawing card (the drawing sits under the text).
function cardParagraphs(card) {
  if (card && card.figure) return [new Paragraph({ alignment: AlignmentType.CENTER, children: runs(card.text || '', { size: 28, bold: true }) }),
    wordFigure(card.figure, ++figureId, W / 40 - 20)];
  const lines = String(card).split('\n').filter(Boolean), titled = lines.length > 1 && lines[0].length <= 100;
  return (lines.length ? lines : ['']).map((line, i) => new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: titled && i === 0 ? 120 : 40 },
    children: runs(line, { size: titled && i === 0 ? 28 : 26, bold: titled && i === 0 }) }));
}
function cardGrid(cards) {
  const cw = Math.floor(W / 2), dash = { style: BorderStyle.DASHED, size: 8, color: '555555' }, b = { top: dash, bottom: dash, left: dash, right: dash };
  const rows = []; for (let i = 0; i < cards.length; i += 2) rows.push(cards.slice(i, i + 2));
  return new Table({ width: { size: W, type: WidthType.DXA }, columnWidths: [cw, cw], rows: rows.map(r => new TableRow({ cantSplit: true, height: { value: 1500, rule: 'atLeast' }, children: [0, 1].map(c => new TableCell({ borders: b, width: { size: cw, type: WidthType.DXA }, margins: { top: 140, bottom: 140, left: 160, right: 160 }, verticalAlign: 'center', children: cardParagraphs(r[c] || '') })) })) });
}
const sectionKids = s => {
  const k = [];
  // A heading and its lead-in stay on the same page as the drawing or writing lines
  // below them, so that a single ruled line cannot spill alone onto a new page.
  const keep = Boolean(s.figure || s.lines || (s.table && s.table.length) || (s.cards && s.cards.length));
  if (s.heading) k.push(h2(s.heading, undefined, keep));
  if (s.text) s.text.split('\n').forEach(t => k.push(para(t, { keepNext: keep })));
  if (s.figure) k.push(wordFigure(s.figure, ++figureId, undefined, s.lines > 0));
  if (s.after_figure) s.after_figure.split('\n').forEach(t => k.push(para(t)));
  // A writing line already leaves room above itself, so it needs no spacer after a table.
  if (s.table && s.table.length) { k.push(table(s.table, s.lines > 0)); if (!s.lines) k.push(para('')); }
  if (s.cards && s.cards.length) { k.push(cardGrid(s.cards)); k.push(para('')); }
  for (let i = 0; i < (s.lines || 0); i++) k.push(new Paragraph({ keepNext: i < s.lines - 1, spacing: { before: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: '999999', space: 1 } }, children: [run(' ')] }));
  return k;
};
const footer = `${data.META.subject} Grade ${data.META.grade} · ${data.META.substrand_name} · Lesson ${lessonNo} · ${lesson.title}`;
const attribution = deckAttribution();
// The lesson caption sits in the page footer: in the body it could spill alone onto a second page.
const pageFooter = caption => new Footer({ children: [
  ...(caption ? [para(caption, { spacing: { after: 40 }, run: { size: 16, color: '777777' } })] : []),
  new Paragraph({ children: attribution.segments.map(({ text, url }) => url
    ? new ExternalHyperlink({ link: url, children: [run(text, { size: 18, color: '145878', underline: { type: 'single' } })] })
    : run(text, { size: 18, color: '444444' })) }),
] });
const mk = (children, identity, caption) => new Document({
  ...identityOptions(identity),
  styles: { default: { document: { run: { font: FONT, size: 22 } } } },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1080, bottom: 1080, left: 1000, right: 1000, footer: 540 } } },
    footers: { default: pageFooter(caption) },
    children,
  }],
});
const slug = s => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  // ---------------- teacher notes
  const t = [h1(`Lesson ${lessonNo} · Teacher notes`), para(lesson.title, { run: { size: 28, bold: true } }), para('Teacher only. Do not project. Slide notes below follow the order of the deck; hidden slides 2–4 of the deck are the teacher orientation and are not repeated here.', { run: { color: '555555' } })];
  t.push(h2('Purpose of this lesson')); spec.purpose.forEach(x => t.push(bullet(x)));
  t.push(h2('Before class')); spec.before_class.forEach(x => t.push(bullet(x)));
  if (spec.glance && spec.glance.materials && spec.glance.materials.length) {
    t.push(h2('Materials')); spec.glance.materials.forEach(m => t.push(bullet(typeof m === 'string' ? m : [m.group, m.items ? [].concat(m.items).join('; ') : m.text].filter(Boolean).join(': '))));
  }
  if (spec.do_not_show && spec.do_not_show.length) { t.push(h2('Do not show students yet')); spec.do_not_show.forEach(x => t.push(bullet(x))); }
  if (aids.aids.length) { t.push(h2('Handouts for this lesson')); aids.aids.forEach((a, i) => t.push(bullet(`${a.title} (${a.kind.replace(/_/g, ' ')}), used at “${a.slide}”`))); }
  spec.slides.forEach((s, i) => {
    const n = s.notes, c = PHASE[s.phase];
    t.push(h2(`${NAME[s.phase]} · ${s.title}${s.minutes ? ` (${s.minutes} min)` : ''}`, c));
    if (s.check_for_understanding) t.push(para('Check for understanding', { run: { bold: true, color: 'B00020' } }));
    const L = (name, v) => { if (!v || (Array.isArray(v) && !v.length)) return; t.push(para(name, { run: { bold: true } })); [].concat(v).forEach(x => t.push(bullet(x))); };
    if (n.ordered) { n.ordered.forEach(([name, v]) => L(name, v)); return; }   // CFU slides: the fixed order of the approved template
    L('DO', n.do); L('SAY', n.say); if (n.wait_time) t.push(label('WAIT TIME', n.wait_time));
    L('LOOK FOR', n.look_for); L('IF…', n.if_then); if (n.why_this_works) t.push(label('WHY THIS WORKS', n.why_this_works));
    L('ANSWER KEY', n.answer_key); if (n.science_note) t.push(label('SCIENCE NOTE', n.science_note));
  });
  if (aids.aids.some(a => a.answers && a.answers.length)) {
    t.push(new Paragraph({ children: [new PageBreak()] })); t.push(h1('Answer keys for the handouts'));
    aids.aids.filter(a => a.answers && a.answers.length).forEach(a => { t.push(h2(a.title)); a.answers.forEach((x, i) => t.push(para(`${i + 1}. ${x}`))); });
  }
  const tp = path.join(outDir, `Lesson${lessonNo}_TeacherNotes.docx`);
  fs.writeFileSync(tp, await normaliseBuffer(await Packer.toBuffer(mk(t, specIdentity(spec, 'TeacherNotes'))), JSZip)); written.push(path.basename(tp));
  // ---------------- handouts
  let i = 0;
  for (const a of aids.aids) {
    i++;
    const intro = (a.intro ? String(a.intro).split('\n') : []).map(line => para(line, { run: { color: '555555' } }));
    const k = [h1(a.title), ...intro, ...a.sections.flatMap(sectionKids)];
    // An authored field may be a heading, a table column or part of a multi-line introduction.
    const numbered = [a.intro, ...a.sections.flatMap(x => [x.heading, x.text, x.after_figure, ...(x.table || []).flat()])]
      .some(value => /^\s*(?:your |[\w]+[’']s )?student numbers?\s*(?:$|:|_|and group\b)/im.test(value || ''));
    if (a.kind !== 'matching_cards' && !numbered) k.splice(1 + intro.length, 0, para('Student number: ____________________    Date: ____________', { run: { size: 20 } }));
    const fp = path.join(outDir, `Lesson${lessonNo}_${String(i).padStart(2, '0')}_${slug(a.kind)}_${slug(a.title)}.docx`);
    fs.writeFileSync(fp, await normaliseBuffer(await Packer.toBuffer(mk(k, aidIdentity(spec, aids, a), footer)), JSZip)); written.push(path.basename(fp));
  }
  console.log(`Lesson ${lessonNo}: ${written.length} aid file(s): ${written.join(', ')}`);
})();
