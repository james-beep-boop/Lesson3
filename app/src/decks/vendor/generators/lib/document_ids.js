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
 * PRESENTATION_KINDS are the lesson documents built from L<n>.spec.json and L<n>.aids.json (coordination issue 356).
 * Their IDs live in those files: spec.documents ({kind: documentId}) and aids[].documentId. build_deck.js and
 * build_aids.js stamp them with specIdentity / aidIdentity + identityOptions (docx library) or stampOfficeZip (a pptx
 * opened with JSZip). A lesson can have many handouts, also with the same kind and title, so a Handout is known only
 * by its documentId. Files without the fields build byte-identical to before.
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
const SPEC_KINDS = ['Presentation', 'TeacherNotes', 'ReferenceFigures'];   // one per lesson, in spec.documents
const PRESENTATION_KINDS = [...SPEC_KINDS, 'Handout'];                      // Handout: any number per lesson
const LESSON_KINDS = ['QuickCheck', 'QuickCheckAnswerKey', 'PracticalWorksheet', ...PRESENTATION_KINDS];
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
  return identityOptions({ documentId, kind, unitId: META.unitId, docPropsVersion: DOC_PROPS_VERSION });
}

const keywordsOf = identity => [identity.documentId, identity.unitId, identity.lessonId].filter(Boolean).join(' ');

/** Options to spread into `new Document({...})` (docx library) for an identity; {} for null. */
function identityOptions(identity) {
  if (!identity) return {};
  return {
    keywords: keywordsOf(identity),
    customProperties: PROPERTY_NAMES.filter(n => identity[n]).map(name => ({ name, value: identity[name] })),
  };
}

function lessonIdentity(json, kind, documentId, where) {
  if (typeof documentId !== 'string' || !DOCUMENT_RE.test(documentId)) throw new Error(`${where} is missing or malformed (${JSON.stringify(documentId)})`);
  if (!/^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/.test(json.unitId || '')) throw new Error(`unitId is needed to stamp ${kind}, got ${JSON.stringify(json.unitId)}`);
  if (!/^ARES-L-[0-9A-HJKMNP-TV-Z]{8}$/.test(json.lessonId || '')) throw new Error(`lessonId is needed to stamp ${kind}, got ${JSON.stringify(json.lessonId)}`);
  return { documentId, kind, unitId: json.unitId, lessonId: json.lessonId, docPropsVersion: DOC_PROPS_VERSION };
}

/** Identity of a presentation, its teacher notes or its reference figures, from L<n>.spec.json. null when the spec has no `documents`. */
function specIdentity(spec, kind) {
  if (!SPEC_KINDS.includes(kind)) throw new Error(`specIdentity: ${kind} is not one of ${SPEC_KINDS.join(', ')}`);
  if (!spec || spec.documents == null) return null;
  return lessonIdentity(spec, kind, spec.documents[kind], `spec documents.${kind}`);
}

/**
 * Identity of one handout: `aid` is its entry in `aids.aids` (L<n>.aids.json). null when neither the spec nor any
 * entry has IDs. Throws when only some of them do, when two entries share an ID, or when the two files are not of one lesson.
 */
function aidIdentity(spec, aids, aid) {
  const all = aids.aids.map(a => a.documentId);
  if ((!spec || spec.documents == null) && all.every(id => id == null)) return null;
  if (!spec || spec.documents == null) throw new Error('the aids have document IDs but the spec has no documents');
  if (spec.unitId !== aids.unitId || spec.lessonId !== aids.lessonId) throw new Error(`the spec is of lesson ${spec.lessonId}, the aids are of lesson ${aids.lessonId}`);
  const identity = lessonIdentity(aids, 'Handout', aid.documentId, `documentId of handout "${aid.title}"`);
  if (all.filter(id => id === aid.documentId).length > 1 || Object.values(spec.documents).includes(aid.documentId)) throw new Error(`${aid.documentId} is used by two documents of this lesson`);
  return identity;
}

/**
 * Write an identity into an opened Office file (a loaded JSZip; for pptxgenjs, which has no custom properties):
 * docProps/custom.xml, and our IDs as the Keywords. Same text as stamp_office in scripts/document_ids.py. Call it
 * after the dates are fixed; the parts it writes get the same fixed date. A null identity changes nothing.
 */
async function stampOfficeZip(zip, identity) {
  if (!identity) return zip;
  const CUSTOM = 'docProps/custom.xml', CORE = 'docProps/core.xml';
  if (zip.file(CUSTOM)) throw new Error(`${CUSTOM} exists already`);
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const put = (name, text) => zip.file(name, text, { date: new Date(Date.UTC(2026, 0, 1)), createFolders: false });
  const insert = async (name, before, text) => {
    const xml = await zip.file(name).async('string');
    if (xml.split(before).length !== 2) throw new Error(`${name}: expected one ${before}`);
    put(name, xml.replace(before, () => text + before));
  };
  const core = await zip.file(CORE).async('string');
  const old = /<cp:keywords[^>]*\/>|<cp:keywords[^>]*>([^<]*)<\/cp:keywords>/.exec(core);
  const rest = ((old && old[1]) || '').replace(/ARES-[DUL]-[0-9A-HJKMNP-TV-Z]{8},?/g, ' ').split(/\s+/).filter(Boolean);   // still XML-escaped
  const tag = `<cp:keywords>${[keywordsOf(identity), ...rest].join(' ')}</cp:keywords>`;
  if (old) put(CORE, core.replace(old[0], () => tag)); else await insert(CORE, '</cp:coreProperties>', tag);
  await insert('[Content_Types].xml', '</Types>', `<Override PartName="/${CUSTOM}" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>`);
  await insert('_rels/.rels', '</Relationships>', `<Relationship Id="rIdAresIds" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="${CUSTOM}"/>`);
  const rows = PROPERTY_NAMES.filter(n => identity[n]).map((n, i) =>
    `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${n}"><vt:lpwstr>${esc(identity[n])}</vt:lpwstr></property>`);
  put(CUSTOM, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + `${rows.join('')}</Properties>`);
  return zip;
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
                   SPEC_KINDS, PRESENTATION_KINDS, PROPERTY_NAMES, documentOptions, checkDocuments,
                   specIdentity, aidIdentity, identityOptions, stampOfficeZip };
