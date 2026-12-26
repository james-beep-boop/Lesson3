/**
 * build_docs.js — Universal document builders
 * =============================================
 * Exports three async functions that produce the three deliverable docx files
 * for any CBE sub-strand, given structured data objects.
 *
 * Usage:
 *   const { buildSoW, buildFinalExplanation, buildSummaryTable } = require('./lib/build_docs');
 *   const doc = await buildSoW(META, UNIT, LESSONS);
 *   const buffer = await Packer.toBuffer(doc);
 *
 * META object:
 *   {
 *     subject:     'Biology',
 *     outputDir:   'Grade 10 Bio/Bio 1.3',
 *     filePrefix:  'Biology_CellStructure',
 *     titleDoc:    'BIOLOGY GRADE 10: CELL STRUCTURE AND SPECIALISATION',
 *     subtitleDoc: 'CBE Phenomenon-Driven Lesson Sequence — Sub-Strand 1.3 (8 Lessons)',
 *     // Optional Section C column label overrides:
 *     col3Label:   'Teacher Moves',              // default
 *     col5Label:   'Formative Assessment Strategy', // default
 *   }
 */
'use strict';

const path     = require('path');
const fs       = require('fs');
const { Document, Packer, PageOrientation } = require('docx');
const { writeOffice } = require('./normalise');  // fixed build date, issue #30
const { W, C, SZ, SZ_H, SPACE, PAGE_BREAK, para, cell, richCell, fullHeader, headRow, row, labelRow, makeTable } = require('./docx_kit');
const { TableRow } = require('docx');
const { takeDiagnostics } = require('../aresResources');
const { checkModule } = require('./lesson_contract');
const { documentOptions } = require('./document_ids');  // document IDs from META.documents, issue #261
const { substrandHeaderParas, fileFooter } = require('./attribution');
const { HELP } = require('./ares_links');
const {
  titleBlock, subStrandOverview,
  sectionA, sectionB, sectionC, sectionD, sectionE,
  differentiationTable,
} = require('./sections');

// ── Page setup (landscape US Letter, 0.75" margins) ───────────────────────────
const TIGHT = new Set(require('../../config/tight_pages.json').documents);   // their last page held only a few lines
function pageProps(stem) {
  const tight = TIGHT.has(stem);
  return {
    page: {
      size: { width: 12240, height: 15840, orientation: PageOrientation.LANDSCAPE },
      margin: { top: tight ? 700 : 1080, right: 1080, bottom: tight ? 860 : 1080, left: 1080, ...(tight ? { footer: 420 } : {}) },
    },
  };
}

// ── SoW (Lesson Sequence) ─────────────────────────────────────────────────────

async function buildSoW(META, UNIT, LESSONS) {
  const sectionCConfig = {
    subject:   META.subject,
    col3Label: META.col3Label || 'Teacher Moves',
    col5Label: META.col5Label || 'Formative Assessment Strategy',
  };

  const body = [
    ...titleBlock(META.titleDoc, META.subtitleDoc),
    // Level 2 sub-strand header at the top, under the title (attribution levels,
    // 2026-12-15). It replaces the full block and the per-lesson footer line.
    ...substrandHeaderParas(),
    para(HELP, { italic: true, size: 17, color: '333333', after: 120 }),   // once per document that has ARES links
    SPACE(),
    subStrandOverview(UNIT),
    SPACE(),
  ];

  for (const lesson of LESSONS) {
    body.push(
      PAGE_BREAK(),
      sectionA(lesson),
      SPACE(),
      sectionB(lesson),
      SPACE(),
      sectionC(lesson, sectionCConfig),
      SPACE(),
      sectionD(lesson),
      SPACE(),
      sectionE(lesson),
    );
  }

  body.push(PAGE_BREAK(), differentiationTable(META.differentiationRows));

  // Level 3 file footer on every page of the Lesson Sequence too (24 Dec 2026).
  return new Document({
    ...documentOptions(META, 'LessonSequence'),
    sections: [{ properties: pageProps(), footers: { default: fileFooter() }, children: body }],
  });
}

// ── Final Explanation ─────────────────────────────────────────────────────────


// ── Markdown tables inside Final Explanation text ─────────────────────────────
// mode 'student': prompts + blank answer space + rubric (what learners write on).
// mode 'teacher': prompts beside the exemplar answers + rubric (marking key).
// Both come from the same FINAL_EXPLANATION data, so they cannot disagree.
async function buildFinalExplanation(META, FE, mode = 'student') {
  if (mode !== 'student' && mode !== 'teacher') {
    throw new Error(`buildFinalExplanation: mode must be 'student' or 'teacher', got '${mode}'`);
  }
  const isTeacher = mode === 'teacher';
  if (META.grade == null) {
    throw new Error('buildFinalExplanation: META.grade is required but missing');
  }
  const FLW = 3000;
  const FCW = W - FLW;
  const RW3 = Math.floor(FCW / 4);        // four rubric level columns (contract revision R1)
  const RW3r = FCW - RW3 * 3;

  const body = [
    ...titleBlock(
      `FINAL EXPLANATION: ${META.subject.toUpperCase()} GRADE ${META.grade}`,
      isTeacher ? `Teacher Key: Exemplar Answers and Marking Guide` : `Student Assessment Document`,
    ),
    SPACE(),
  ];

  // Student info header
  body.push(makeTable([
    fullHeader(`FINAL EXPLANATION: ${(FE.subjectLabel || META.subject).replace(/[\s:–|,-]*\(?final explanation(?: to the phenomenon)?\)?\s*$/i, '').toUpperCase()}`, C.darkBlue, 'FFFFFF', SZ_H, 2),
    fullHeader(isTeacher ? 'Teacher Key: Exemplar Answers (do not give to students)' : 'Student Assessment Document',
               isTeacher ? C.teal : C.medBlue, 'FFFFFF', SZ, 2),
    ...(isTeacher ? [] : [
      labelRow('Student number', '_____________________________________________', FLW),
      labelRow('Class',        '_____________________________________________', FLW),
      labelRow('Date',         '_____________________________________________', FLW),
    ]),
  ], [FLW, FCW]));

  body.push(SPACE());

  // Instructions
  if (FE.instructions) {
    body.push(makeTable([
      fullHeader(isTeacher ? 'INSTRUCTIONS GIVEN TO STUDENTS' : 'INSTRUCTIONS FOR STUDENTS', C.teal, 'FFFFFF', SZ_H, 2),
      new TableRow({ children: [
        richCell(FE.instructions, { fill: C.lightBlue, w: W, size: SZ }),
      ]}),
    ], [W]));
    body.push(SPACE());
  }

  // Sections
  for (const sec of FE.sections) {
    if (isTeacher) {
      if (/^\s*\|/m.test(sec.prompt)) {   // a data table does not fit the narrow question column: question above, answer below
        body.push(makeTable([
          fullHeader(sec.title, C.darkBlue, 'FFFFFF', SZ_H, 1, true),
          row([richCell(sec.prompt,   { fill: C.lightTeal, bold: true, w: W, size: SZ })], [sec.prompt], [W]),
          row([richCell(sec.exemplar, { fill: C.white,     w: W, size: SZ })], [sec.exemplar], [W]),
        ], [W]));
        body.push(SPACE());
        continue;
      }
      body.push(makeTable([
        fullHeader(sec.title, C.darkBlue, 'FFFFFF', SZ_H, 2, true),
        row([                                  // a short question stays on one page with its answer
          richCell(sec.prompt,   { fill: C.lightTeal,  bold: true, w: FLW, size: SZ }),
          richCell(sec.exemplar, { fill: C.white,      w: FCW, size: SZ }),
        ], [sec.prompt, sec.exemplar], [FLW, FCW]),
      ], [FLW, FCW]));
    } else {
      // Full-width prompt, then a ruled blank area to write in. No exemplar.
      body.push(makeTable([
        fullHeader(sec.title, C.darkBlue, 'FFFFFF', SZ_H, 1, true),
        new TableRow({ children: [
          richCell(sec.prompt, { fill: C.lightTeal, bold: true, w: W, size: SZ, keepNext: true }),
        ]}),
        new TableRow({ height: { value: 4200, rule: 'atLeast' }, children: [
          cell('Write your answer here:', { fill: C.white, w: W, size: SZ, italic: true, color: '808080' }),
        ]}),
      ], [W]));
    }
    body.push(SPACE());
  }

  // Rubric
  if (FE.rubric && FE.rubric.length > 0) {
    const rubricRows = [
      fullHeader('RUBRIC', C.darkBlue, 'FFFFFF', SZ_H, 4),
      headRow([
        cell('Criterion',      { fill: C.medBlue, bold: true, color: 'FFFFFF', w: FLW,  size: SZ }),
        cell('Exceeds Expectations (4)',   { fill: C.teal,    bold: true, color: 'FFFFFF', w: RW3,  size: SZ }),
        cell('Meets Expectations (3)',     { fill: C.medBlue, bold: true, color: 'FFFFFF', w: RW3,  size: SZ }),
        cell('Approaches Expectations (2)',{ fill: C.teal,    bold: true, color: 'FFFFFF', w: RW3,  size: SZ }),
        cell('Below Expectations (1)',     { fill: C.medBlue, bold: true, color: 'FFFFFF', w: RW3r, size: SZ }),
      ]),
      ...FE.rubric.map((r, i) => { const keepNext = i < FE.rubric.length - 1; return row([   // the rubric stays on one page
        cell(r.criterion,  { fill: C.lightBlue,  w: FLW,  size: SZ, keepNext }),
        cell(r.excellent,  { fill: C.white,      w: RW3,  size: SZ, keepNext }),
        cell(r.proficient, { fill: C.grey,       w: RW3,  size: SZ, keepNext }),
        cell(r.developing, { fill: C.white,      w: RW3,  size: SZ, keepNext }),
        cell(r.belowExpectations || '', { fill: C.grey, w: RW3r, size: SZ, keepNext }),   // '' only possible under CBE_LEGACY_RUBRIC=1 (baseline render)
      ], [r.excellent, r.proficient, r.developing, r.belowExpectations], [RW3, RW3, RW3, RW3r]); }),
    ];
    body.push(makeTable(rubricRows, [FLW, RW3, RW3, RW3, RW3r]));
  }

  // Level 3 file footer on every page (attribution levels, 2026-12-15).
  return new Document({
    ...documentOptions(META, isTeacher ? 'FinalExplanationTeacherKey' : 'FinalExplanation'),
    sections: [{ properties: pageProps(), footers: { default: fileFooter() }, children: body }],
  });
}

// ── Summary Table ─────────────────────────────────────────────────────────────

async function buildSummaryTable(META, ST) {
  if (META.grade == null) {
    throw new Error('buildSummaryTable: META.grade is required but missing');
  }
  const SLW  = 2400;
  const SC3  = Math.floor((W - SLW) / 3);
  const SC3r = W - SLW - SC3 * 2;

  const body = [
    ...titleBlock(
      `SUMMARY TABLE: ${META.subject.toUpperCase()} GRADE ${META.grade}`,
      `${ST.subStrand} — Teacher Reference (Pre-filled)`,
    ),
    SPACE(),
  ];

  // Header info
  body.push(makeTable([
    fullHeader(`SUMMARY TABLE: ${META.subject.toUpperCase()} GRADE ${META.grade}`, C.darkBlue, 'FFFFFF', SZ_H, 2),
    labelRow('Sub-Strand',       ST.subStrand,       SLW),
    labelRow('Driving Question', ST.drivingQuestion, SLW),
  ], [SLW, W - SLW]));

  body.push(SPACE());

  // Instructions
  body.push(makeTable([
    fullHeader('INSTRUCTIONS', C.teal, 'FFFFFF', SZ_H, 2),
    new TableRow({ children: [
      cell(
        'FOR TEACHERS: This is the teacher reference version — each row is pre-filled with expected student responses. ' +
        'Use it to assess student Summary Tables, identify gaps, and prepare discussion questions. ' +
        (/^(?:General Science|Core Mathematics|Essential Mathematics)$/.test(META.subject)
          ? 'The Student Summary Table has blank cells for students to complete after each lesson.'
          : 'Students copy the four column headings into their notebooks and fill in one row after each lesson.'),
        { fill: C.lightTeal, w: W, size: SZ },
      ),
    ]}),
  ], [W]));

  body.push(SPACE());

  // Lesson rows
  const tableRows = [
    headRow([
      cell('Lesson # and Title',                        { fill: C.darkBlue, bold: true, color: 'FFFFFF', w: SLW,  size: SZ }),
      cell('What did I observe?',                       { fill: C.medBlue,  bold: true, color: 'FFFFFF', w: SC3,  size: SZ }),
      cell('What did I learn?',                         { fill: C.teal,     bold: true, color: 'FFFFFF', w: SC3,  size: SZ }),
      cell('How does this explain the phenomenon?',     { fill: C.medBlue,  bold: true, color: 'FFFFFF', w: SC3r, size: SZ }),
    ]),
    ...ST.lessons.map((l, i) => { const keepNext = i === ST.lessons.length - 2; return row([   // the last row is never alone on a page
      cell(`Lesson ${l.number}\n${l.title}`, { fill: C.lightBlue,   bold: true, w: SLW,  size: SZ, keepNext }),
      cell(l.observed,                       { fill: C.white,                   w: SC3,  size: SZ, keepNext }),
      cell(l.learned,                        { fill: C.grey,                    w: SC3,  size: SZ, keepNext }),
      cell(l.explained,                      { fill: C.white,                   w: SC3r, size: SZ, keepNext }),
    ], [l.observed, l.learned, l.explained], [SC3, SC3, SC3r]); }),
  ];

  body.push(makeTable(tableRows, [SLW, SC3, SC3, SC3r]));

  // Level 3 file footer on every page (attribution levels, 2026-12-15).
  return new Document({
    ...documentOptions(META, 'SummaryTable'),
    sections: [{ properties: pageProps(`${META.filePrefix}_SummaryTable`), footers: { default: fileFooter() }, children: body }],
  });
}

// ── Runner — generates and saves all three files ──────────────────────────────

async function run(dataModule) {
  const { schemaVersion, META, UNIT, LESSONS, FINAL_EXPLANATION, SUMMARY_TABLE } = dataModule;

  // Fail loudly, before writing anything: a missing or misnamed field used to
  // render as a silently empty cell (2026-10-26). Same contract as
  // scripts/validate_corpus.js and scripts/patch_lesson.js.
  const contractErrors = checkModule(dataModule);
  if (contractErrors.length) {
    throw new Error(`data module breaks the contract (${contractErrors.length} problem(s)); nothing rendered:\n`
                    + contractErrors.map(e => `    - ${e}`).join('\n'));
  }

  // CBE_OUTPUT_ROOT redirects all output (used for the revised-corpus build, which must never touch data/outputs)
  const outRoot = process.env.CBE_OUTPUT_ROOT || path.join(__dirname, '..', '..', 'data', 'outputs');
  const outBase = path.join(outRoot, META.outputDir);
  if (!fs.existsSync(outBase)) fs.mkdirSync(outBase, { recursive: true });

  const files = [];

  // 1. SoW
  const sowDoc = await buildSoW(META, UNIT, LESSONS);
  const sowPath = path.join(outBase, `${META.filePrefix}_CBE_LessonSequence.docx`);
  await Packer.toBuffer(sowDoc).then(buf => writeOffice(sowPath, buf));
  files.push(sowPath);
  console.log(`    Saved: ${sowPath}  (${Math.round(fs.statSync(sowPath).size / 1024)} KB)`);

  // Link-matching diagnostics (scores, gate reasons, runners-up) — kept out of
  // the contract JSON, mirrored under logs/link_matching/<outputDir>/.
  const diag = takeDiagnostics();
  if (diag.length) {
    const diagDir = process.env.CBE_OUTPUT_ROOT
      ? path.join(outRoot, '_link_matching', META.outputDir)
      : path.join(__dirname, '..', '..', 'logs', 'link_matching', META.outputDir);
    fs.mkdirSync(diagDir, { recursive: true });
    fs.writeFileSync(path.join(diagDir, `${META.filePrefix}.json`), JSON.stringify(diag, null, 2));
  }

  // 2. Final Explanation: student version (blank answer space) and teacher
  //    key (exemplars). Same data, so the two cannot drift apart.
  //    The contract allows null ("not authored yet"): then no FE document, said out loud.
  if (FINAL_EXPLANATION) {
    for (const [mode, suffix] of [['student', 'FinalExplanation'], ['teacher', 'FinalExplanation_TeacherKey']]) {
      const feDoc  = await buildFinalExplanation(META, FINAL_EXPLANATION, mode);
      const fePath = path.join(outBase, `${META.filePrefix}_${suffix}.docx`);
      await Packer.toBuffer(feDoc).then(buf => writeOffice(fePath, buf));
      files.push(fePath);
      console.log(`    Saved: ${fePath}  (${Math.round(fs.statSync(fePath).size / 1024)} KB)`);
    }
  } else {
    console.warn('    FINAL_EXPLANATION is null: Final Explanation documents NOT produced');
  }

  // 3. Summary Table (same rule)
  if (SUMMARY_TABLE) {
    const stDoc  = await buildSummaryTable(META, SUMMARY_TABLE);
    const stPath = path.join(outBase, `${META.filePrefix}_SummaryTable.docx`);
    await Packer.toBuffer(stDoc).then(buf => writeOffice(stPath, buf));
    files.push(stPath);
    console.log(`    Saved: ${stPath}  (${Math.round(fs.statSync(stPath).size / 1024)} KB)`);
  } else {
    console.warn('    SUMMARY_TABLE is null: Summary Table document NOT produced');
  }

  // 4. JSON export — canonical structured data for downstream tools
  const jsonPath = path.join(outBase, `${META.filePrefix}_data.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(
    { schemaVersion, META, UNIT, LESSONS, FINAL_EXPLANATION, SUMMARY_TABLE },
    null, 2
  ));
  files.push(jsonPath);
  console.log(`    Saved: ${jsonPath}  (${Math.round(fs.statSync(jsonPath).size / 1024)} KB)`);

  return files;
}

module.exports = { buildSoW, buildFinalExplanation, buildSummaryTable, run };
