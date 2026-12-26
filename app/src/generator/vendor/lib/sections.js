/**
 * sections.js — Section builders for CBE lesson plan documents
 * =============================================================
 * Builds each named section of a lesson plan document.
 * Requires docx_kit for primitives and aresResources for Resource column.
 *
 * All section builders accept a lesson data object.
 * sectionC also accepts a config object for per-subject variations.
 *
 * Exports:
 *   titleBlock(title, subtitle)
 *   subStrandOverview(unit)
 *   sectionA(lesson)
 *   sectionB(lesson)
 *   sectionC(lesson, config)   config: { subject, col3Label, col5Label }
 *   sectionD(lesson)
 *   sectionE(lesson)
 *   differentiationTable(rows)
 */
'use strict';

const { TableRow } = require('docx');
const {
  W, C, SZ, SZ_H, SZ_T, PHASE_COLOUR,
  para, cell, richCell, stripTables, fullHeader, headRow, row, labelRow, makeTable,
} = require('./docx_kit');

// ARES integration. Not optional: this used to fall back to `() => ({})`,
// which wrote empty resourceLinks (a partner-contract violation) and blank
// Resource cells without any error. A missing DB is handled in sectionC().
const fs = require('fs');
const { getAllPhaseResources, buildResourceParagraphs, resourceBlocks, attachRatings, DB_PATH: ARES_DB_PATH } = require('../aresResources');

// ── Title block ───────────────────────────────────────────────────────────────

function titleBlock(title, subtitle) {
  return [
    para(title,    { bold: true, size: SZ_T, color: C.darkBlue, align: 'center', after: 30 }),
    para(subtitle, { italic: true, size: SZ_H, color: C.teal,   align: 'center', after: 60 }),
  ];
}

// ── Sub-Strand Overview ───────────────────────────────────────────────────────

function subStrandOverview(unit) {
  const LW = 3000;

  // Helper: accept both naming conventions (old generator names | new schema names)
  const get = (a, b) => unit[a] || unit[b] || '';

  const rows = [
    fullHeader('SUB-STRAND OVERVIEW', C.darkBlue, 'FFFFFF', SZ_H, 2),
    labelRow('Grade Level',    get('gradeLevel',  'gradeLevel'), LW),
    labelRow('Subject',        unit.subject,                     LW),
    labelRow('Strand',         unit.strand,                      LW),
    labelRow('Sub-Strand',     unit.substrand,                   LW),
    labelRow('Total Duration', get('totalDuration', 'duration'), LW),
  ];

  if (get('content', 'subStrandContent')) {
    rows.push(labelRow('Sub-Strand Content', get('content', 'subStrandContent'), LW));
  }

  const outcomes = get('learningOutcomes', 'outcomes');
  if (outcomes) rows.push(labelRow('Learning Outcomes', outcomes, LW));

  const competencies = get('coreCompetencies', 'competencies');
  if (competencies) rows.push(labelRow('Core Competencies', competencies, LW, { labelFill: C.lightBlue }));

  if (unit.values) rows.push(labelRow('Core Values', unit.values, LW, { labelFill: C.lightGreen }));

  if (unit.sep) rows.push(labelRow('Science & Engineering Practices', unit.sep, LW, { labelFill: C.lightBlue }));

  if (unit.pcis) rows.push(labelRow('Pertinent & Contemporary Issues (PCIs)', unit.pcis, LW, { labelFill: C.lightOrange }));

  const careers = get('careers', 'careerConnections');
  if (careers) rows.push(labelRow('Career Connections', careers, LW, { labelFill: C.lightTeal }));

  const focus = get('focus', 'focusForLessons');
  if (focus) rows.push(labelRow('Focus for Lessons', focus, LW, { labelFill: C.lightBlue }));

  const kiq = get('keyInquiryQuestions', 'drivingQuestion');
  if (kiq) rows.push(labelRow('Driving Question / Key Inquiry Questions', kiq, LW, { labelFill: C.lightPurple }));

  if (unit.phenomenon) rows.push(labelRow('Anchoring Phenomenon', unit.phenomenon, LW, { labelFill: C.lightPurple }));

  const storyline = get('storyline', 'storylineThread');
  if (storyline) rows.push(labelRow('Storyline Thread', storyline, LW, { labelFill: C.lightTeal }));

  if (unit.supportingPhenomena) rows.push(labelRow('Supporting Phenomena', unit.supportingPhenomena, LW, { labelFill: C.lightPurple }));

  return makeTable(rows, [LW, W - LW]);
}

// ── Lesson sections ───────────────────────────────────────────────────────────

function sectionA(lesson) {
  const LW = 2400;
  // A long duration holds the time plan of the phases: the heading shows the time, the plan gets a row of its own.
  const time = String(lesson.duration), short = time.length > 45 ? time.split(/ \(|: | taught as /)[0] : time;
  const rows = [
    fullHeader(
      `LESSON ${lesson.number} (${short}): ${lesson.title}`,
      C.darkBlue, 'FFFFFF', SZ_H, 2,
    ),
    fullHeader('A. SPECIFIC LEARNING OUTCOMES', C.teal, 'FFFFFF', SZ_H, 2),
    headRow([
      cell('Category',                   { fill: C.medBlue, bold: true, color: 'FFFFFF', w: LW, size: SZ }),
      cell('Specific Learning Outcomes', { fill: C.medBlue, bold: true, color: 'FFFFFF', w: W - LW, size: SZ }),
    ]),
    ...(short === time ? [] : [labelRow('Time plan', time, LW, { labelFill: C.lightBlue })]),
    labelRow('Purpose',               lesson.slo.purpose,           LW, { labelFill: C.lightBlue }),
    labelRow('Knowledge',             lesson.slo.knowledge,          LW, { labelFill: C.lightBlue }),
    labelRow('Skills',                lesson.slo.skills,             LW, { labelFill: C.lightBlue }),
    labelRow('Attitudes',             lesson.slo.attitudes,          LW, { labelFill: C.lightGreen }),
    labelRow('Key Inquiry Question',  lesson.slo.keyInquiry,         LW, { labelFill: C.lightPurple }),
    labelRow('Purpose in Storyline',  lesson.slo.purposeInStoryline, LW, { labelFill: C.lightTeal }),
    labelRow('Safety Notes',          lesson.slo.safetyNotes,        LW, { labelFill: C.lightOrange }),
  ];
  return makeTable(rows, [LW, W - LW]);
}

function sectionB(lesson) {
  return makeTable([
    fullHeader('B. LESSON OVERVIEW', C.teal, 'FFFFFF', SZ_H, 1),
    new TableRow({ children: [richCell(lesson.overview, { fill: C.white, w: W, size: SZ })] }),
  ], [W]);
}

/**
 * sectionC — Lesson Implementation Framework
 * @param {object} lesson
 * @param {object} config
 *   subject   {string}  'Biology' | 'Mathematics' | 'Chemistry' | 'Physics'
 *   col3Label {string}  default 'Teacher Moves'
 *   col5Label {string}  default 'Formative Assessment Strategy'
 */
function sectionC(lesson, config = {}) {
  const subject   = config.subject   || 'Biology';
  const col3Label = config.col3Label || 'Teacher Moves';
  const col5Label = config.col5Label || 'Formative Assessment Strategy';

  // 5-column layout (DXA, sums to W = 13680):
  //   [0] Phase + ARES resources stacked beneath the phase label  — 1.056" (~half a content col)
  //   [1] Learner Experience                                      — 2.111"
  //   [2] Teacher Moves (col3Label)                               — 2.111"
  //   [3] Sensemaking Strategy                                    — 2.111"
  //   [4] Formative Assessment Strategy (col5Label)               — 2.111"
  const cw = [1520, 3040, 3040, 3040, 3040];

  const aresTopic = lesson.aresKeywords || lesson.title || '';
  let aresRes;
  if (fs.existsSync(ARES_DB_PATH)) {
    aresRes = getAllPhaseResources({
      substrand: lesson.substrand || '',
      topic:     aresTopic,
      title:     lesson.title || '',
      subject,
    });
  } else if (lesson.resourceLinks) {
    // No ARES content DB on this machine (e.g. re-rendering an edited JSON
    // off jhm-spark): keep the links already in the data rather than blank them.
    console.warn(`  [sectionC] ARES DB not found (${ARES_DB_PATH}); keeping existing resourceLinks for L${lesson.number}`);
    attachRatings(lesson);
    aresRes = lesson.resourceLinks;
  } else {
    throw new Error(`ARES content DB not found at ${ARES_DB_PATH} and lesson ${lesson.number} has no existing resourceLinks`);
  }

  lesson.resourceLinks = aresRes;   // Added 2026-07: makes resource links reach the JSON export
  const PHASE_KEY = {
    'Predict Phase':                          'predict',
    'Observe Phase':                          'observe',
    'Explain Phase':                          'explain',
    'Driving Question Board (DQB) Creation':  'dqb',
    'Model Building Phase':                   'model',
  };

  // The Phase cell: phase label on top, then the resource links stacked below. Where the links need clearly more lines than the text of
  // the phase, they go into a full-width row under it (video left, reading right): in the narrow column they made tall, mostly empty rows
  // (P0 brief 20261225T200155Z, step 2). The words are the same in both places.
  // An unknown label used to fall back to the 'observe' resources and grey
  // shading without a word; now it stops the render (run() checks first).
  const phaseLabel = (ph, keepNext = false) => {
    if (!PHASE_KEY[ph.phase] || !PHASE_COLOUR[ph.phase]) {
      throw new Error(`L${lesson.number}: unknown phase label ${JSON.stringify(ph.phase)}`);
    }
    return para(ph.phase, { bold: true, size: SZ, after: 40, keepLines: true, keepNext });
  };
  const linesOf = (text, perLine) => String(text || '').split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
  const itemLines = r => (r ? 3 + linesOf(r.title, 17) + (r._fit && r._fit !== 'fits' ? 3 : 0) + (r.source ? linesOf(`Source: ${r.source}`, 15) : 0) : 1);
  const COLS = ['learnerExperience', 'teacherMoves', 'sensemakingStrategy', 'formativeAssessment'];
  const phaseLines = ph => Math.max(...COLS.map((k, i) => linesOf(stripTables(ph[k])[0], (cw[i + 1] - 240) / 88)));
  // Only in lessons with short phases (Core, Essential, General Science); the long science lessons keep their layout and page count.
  const SHORT = 24, WHOLE = 12;   // printed lines of a phase
  const shortLesson = lesson.framework.every(ph => phaseLines(ph) <= SHORT);

  return makeTable([
    fullHeader('C. LESSON IMPLEMENTATION FRAMEWORK', C.teal, 'FFFFFF', SZ_H, 5),
    headRow([
      cell('Phase',                { fill: C.darkBlue, bold: true, color: 'FFFFFF', w: cw[0], size: SZ }),
      cell('Learner Experience',   { fill: C.medBlue,  bold: true, color: 'FFFFFF', w: cw[1], size: SZ }),
      cell(col3Label,              { fill: C.medBlue,  bold: true, color: 'FFFFFF', w: cw[2], size: SZ }),
      cell('Sensemaking Strategy', { fill: C.teal,     bold: true, color: 'FFFFFF', w: cw[3], size: SZ }),
      cell(col5Label,              { fill: C.medBlue,  bold: true, color: 'FFFFFF', w: cw[4], size: SZ }),
    ]),
    ...lesson.framework.flatMap(ph => {
      // Tables do not fit the narrow columns: keep a pointer in the cell and
      // print the table full-width in a row of its own under the phase.
      const txt = {}, tabs = [];
      for (const k of COLS) {
        const [t2, tb] = stripTables(ph[k]);
        txt[k] = t2;
        if (tb) tabs.push(tb);
      }
      const res = aresRes[PHASE_KEY[ph.phase]] || {}, any = !!(res.video || res.reading);
      const textLines = phaseLines(ph);
      const below = shortLesson && any && 1 + itemLines(res.video) + itemLines(res.reading) > textLines + 3;
      const cells = [
        cell([phaseLabel(ph, below), ...(below ? [] : buildResourceParagraphs(res))], { fill: PHASE_COLOUR[ph.phase], w: cw[0] }),
        cell(txt.learnerExperience,   { fill: C.white, w: cw[1], size: SZ }),
        cell(txt.teacherMoves,        { fill: C.grey,  w: cw[2], size: SZ }),
        cell(txt.sensemakingStrategy, { fill: C.white, w: cw[3], size: SZ }),
        cell(txt.formativeAssessment, { fill: C.grey,  w: cw[4], size: SZ }),
      ];
      // A short row stays whole: no single line of it alone on the next page.
      const rows = [new TableRow({ children: cells, cantSplit: shortLesson && (below || !any) && textLines <= WHOLE })];
      if (below) {
        const [video, reading] = resourceBlocks(res);
        rows.push(new TableRow({ cantSplit: true, children: [
          cell(video,   { fill: PHASE_COLOUR[ph.phase], w: cw[0] + cw[1] + cw[2], span: 3 }),
          cell(reading, { fill: PHASE_COLOUR[ph.phase], w: cw[3] + cw[4], span: 2 }),
        ]}));
      }
      if (tabs.length) {
        rows.push(new TableRow({ children: [
          richCell(tabs.join('\n\n'), { fill: C.white, w: W, size: SZ, span: 5 }),
        ]}));
      }
      return rows;
    }),
  ], cw);
}

function sectionD(lesson) {
  return makeTable([
    fullHeader('D. TEACHER REFLECTION', C.orange, 'FFFFFF', SZ_H, 1),
    row([
      cell(lesson.teacherReflection, { fill: C.lightOrange, w: W, size: SZ }),
    ], [lesson.teacherReflection], [W]),
  ], [W]);
}

function sectionE(lesson) {
  const LW = 3000;   // keepNext: the three rows move to the next page together, never the last one alone
  return makeTable([
    fullHeader('E. SUMMARY TABLE PROMPT  (pre-filled example for this lesson)', C.purple, 'FFFFFF', SZ_H, 2),
    row([
      cell('What did I observe?',                   { fill: C.lightPurple, bold: true, w: LW, size: SZ, keepNext: true }),
      cell(lesson.summaryTablePrompt.observed,      { fill: C.white, w: W - LW, size: SZ, keepNext: true }),
    ], [lesson.summaryTablePrompt.observed], [W - LW]),
    row([
      cell('What did I learn?',                     { fill: C.lightPurple, bold: true, w: LW, size: SZ, keepNext: true }),
      cell(lesson.summaryTablePrompt.learned,       { fill: C.white, w: W - LW, size: SZ, keepNext: true }),
    ], [lesson.summaryTablePrompt.learned], [W - LW]),
    row([
      cell('How does this explain the phenomenon?', { fill: C.lightPurple, bold: true, w: LW, size: SZ }),
      cell(lesson.summaryTablePrompt.explained,     { fill: C.white, w: W - LW, size: SZ }),
    ], [lesson.summaryTablePrompt.explained], [W - LW]),
  ], [LW, W - LW]);
}

/**
 * differentiationTable — end-of-document Differentiation & Inclusion table
 * @param {Array} rows  array of { need, support, extension } objects
 *                      defaults to 3 blank rows if omitted
 */
function differentiationTable(rows = []) {
  const LW = 3000;
  const HW = Math.floor((W - LW) / 2);
  const HWr = W - LW - HW;  // remainder column to avoid rounding gap

  const defaultRows = rows.length > 0 ? rows : [
    { need: 'English Language Learners',
      support: 'Provide bilingual glossaries; allow use of first language for initial model drawing.',
      extension: 'Write extended explanations of observations; lead group discussions in English.' },
    { need: 'Students with learning difficulties',
      support: 'Provide structured note frames; pair with a supportive partner during investigations.',
      extension: 'Mentor peers; create additional visual models to explain concepts.' },
    { need: 'Gifted and advanced learners',
      support: 'Access to additional reading materials; challenge questions during DQB.',
      extension: 'Lead model-building discussions; research and present extension topics to class.' },
  ];

  return makeTable([
    fullHeader('DIFFERENTIATION AND INCLUSION', C.darkBlue, 'FFFFFF', SZ_H, 3),
    headRow([
      cell('Learner Need',         { fill: C.medBlue, bold: true, color: 'FFFFFF', w: LW, size: SZ }),
      cell('Support Strategies',   { fill: C.teal,    bold: true, color: 'FFFFFF', w: HW, size: SZ }),
      cell('Extension Strategies', { fill: C.medBlue, bold: true, color: 'FFFFFF', w: HWr, size: SZ }),
    ]),
    ...defaultRows.map(r => row([
      cell(r.need,      { fill: C.lightBlue,  w: LW,  size: SZ }),
      cell(r.support,   { fill: C.white,      w: HW,  size: SZ }),
      cell(r.extension, { fill: C.grey,       w: HWr, size: SZ }),
    ], [r.support, r.extension], [HW, HWr])),
  ], [LW, HW, HWr]);
}

module.exports = {
  titleBlock, subStrandOverview,
  sectionA, sectionB, sectionC, sectionD, sectionE,
  differentiationTable,
};
