'use strict';
/**
 * document_ids.js — permanent document IDs (coordination issue 261, contract R3).
 *
 * Every document a unit or lesson owns has one ID, ARES-D-XXXXXXXX, minted once in data/id_ledger.json
 * (section `documents`) and shared by all its file formats (docx/pptx, pdf, html). It fills one slot:
 * (unitId, kind, lessonId, variant, stage). A rebuild or correction keeps the ID.
 *
 * GENERATOR_KINDS are the six documents Lesson3 also builds itself, from *_data.json. Their IDs live in
 * META.documents ({kind: documentId}) and are stamped from there, NEVER from the ledger: everything these
 * builders write comes from the JSON. Without META.documents the builders get no extra options, so their
 * output is byte-identical to a build made before this file existed.
 * All other kinds are stamped after their build by scripts/document_ids.py, from the ledger.
 *
 * This file has no dependencies: it is vendored by Lesson3 together with build_docs.js and lesson_contract.js.
 * scripts/document_ids.py carries the same kinds and property names; scripts/test_document_ids.py compares them.
 */

const DOCUMENT_RE = /^ARES-D-[0-9A-HJKMNP-TV-Z]{8}$/;
const DOC_PROPS_VERSION = '1';
const DOCUMENTS_SCHEMA_VERSION = '1.3.0';   // first contract version that carries META.documents

const GENERATOR_KINDS = ['LessonSequence', 'FinalExplanation', 'FinalExplanationTeacherKey',
                         'SummaryTable', 'StudentSummaryTable', 'CompactTeacherGuide'];
const LESSON_KINDS = ['QuickCheck', 'QuickCheckAnswerKey', 'PracticalWorksheet'];
const KINDS = [...GENERATOR_KINDS, ...LESSON_KINDS,
               'StudentMaterials', 'MaterialsTeacherKey', 'AssessmentMaterials',
               'PrePostQuestionBooklet', 'PrePostAnswerSheet', 'PrePostTeacherGuide', 'PrePostCaptureSheet',
               'CFUSheet'];
/** Property names, in the order they are written. */
const PROPERTY_NAMES = ['documentId', 'kind', 'unitId', 'lessonId', 'variant', 'stage', 'quizId',
                        'replacesDocumentId', 'docPropsVersion'];

/**
 * Options to spread into `new Document({...})` for one of the GENERATOR_KINDS: the custom properties and the
 * Keywords fallback. {} when META has no documents (older data). Throws when documents exist but this kind
 * has no usable ID, so a file is never written half-identified.
 */
function documentOptions(META, kind) {
  if (!META || META.documents == null) return {};
  if (!GENERATOR_KINDS.includes(kind)) throw new Error(`documentOptions: ${kind} is not a generator kind`);
  const documentId = META.documents[kind];
  if (!DOCUMENT_RE.test(documentId || '')) throw new Error(`META.documents.${kind} is missing or malformed (${JSON.stringify(documentId)})`);
  if (!/^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/.test(META.unitId || '')) throw new Error(`META.unitId is needed to stamp ${kind}, got ${JSON.stringify(META.unitId)}`);
  const values = { documentId, kind, unitId: META.unitId, docPropsVersion: DOC_PROPS_VERSION };
  return {
    keywords: `${documentId} ${META.unitId}`,
    customProperties: PROPERTY_NAMES.filter(n => values[n]).map(name => ({ name, value: values[name] })),
  };
}

/**
 * Contract errors for META.documents ([] = fine). schemaVersion 1.3.0 requires it, with an ID for every
 * document the module renders; an older version must not carry it (its schema does not know the field).
 */
function checkDocuments(mod) {
  const { schemaVersion, META, FINAL_EXPLANATION: FE, SUMMARY_TABLE: ST } = mod || {};
  const docs = META && META.documents;
  const current = schemaVersion === DOCUMENTS_SCHEMA_VERSION;
  if (docs === undefined) return current ? [`META.documents is missing (required by schemaVersion ${DOCUMENTS_SCHEMA_VERSION})`] : [];
  if (!current) return [`META.documents needs schemaVersion ${DOCUMENTS_SCHEMA_VERSION}, this module says ${JSON.stringify(schemaVersion)}`];
  if (typeof docs !== 'object' || docs === null || Array.isArray(docs)) return ['META.documents is not an object'];
  const errs = [], seen = new Map();
  for (const [kind, id] of Object.entries(docs)) {
    if (!GENERATOR_KINDS.includes(kind)) { errs.push(`META.documents has unknown kind "${kind}"`); continue; }
    if (typeof id !== 'string' || !DOCUMENT_RE.test(id)) { errs.push(`META.documents.${kind} is malformed (${JSON.stringify(id)}); expected ARES-D- plus 8 characters`); continue; }
    if (seen.has(id)) errs.push(`META.documents: ${id} is used for both ${seen.get(id)} and ${kind}`);
    seen.set(id, kind);
  }
  const need = ['LessonSequence', ...(FE ? ['FinalExplanation', 'FinalExplanationTeacherKey'] : []), ...(ST ? ['SummaryTable'] : [])];
  for (const kind of need) if (!(kind in docs)) errs.push(`META.documents.${kind} is missing`);
  return errs;
}

module.exports = { DOCUMENT_RE, DOC_PROPS_VERSION, DOCUMENTS_SCHEMA_VERSION, GENERATOR_KINDS, LESSON_KINDS, KINDS,
                   PROPERTY_NAMES, documentOptions, checkDocuments };
