'use strict';
/**
 * lesson_ids.js — permanent unit / lesson IDs (coordination issue 23, contract R2).
 *
 * Identity of a lesson plan is a permanent ID minted once by P1:
 *   unit   (sub-strand): META.unitId     = ARES-U-XXXXXXXX
 *   lesson             : LESSONS[].lessonId = ARES-L-XXXXXXXX
 * X is one of 0123456789ABCDEFGHJKMNPQRSTVWXYZ, chosen at random. The characters
 * carry no meaning; subject / grade / sub-strand id / lesson number say where a
 * lesson sits TODAY and may change, the ID never does. An ID is never changed and
 * never reused: it is retired in the ledger, never deleted.
 *
 * The ledger (data/id_ledger.json, committed) records every ID ever minted, so the
 * checks can tell "a known lesson came back without its ID or with a different one"
 * from "a new lesson". Rules enforced by checkModuleIds():
 *   - every module has a well-formed META.unitId that is in the ledger and active;
 *   - every lesson has a well-formed, unique lessonId that is in the ledger, belongs
 *     to this unit and is not retired;
 *   - every ACTIVE ledger lesson of this unit appears in the module. Dropping one
 *     needs an explicit `node scripts/ids.js retire <id> --reason "..."`.
 * Corpus-wide uniqueness (no ID in two modules) is checked by checkCorpusIds().
 *
 * Document IDs (coordination issue 261): the ledger section `documents` records every ARES-D- ID with the slot
 * it fills: {unitId, kind, lessonId?, variant?, stage?, module, minted, status, replaces?, retired?}.
 * `builtBy: "Lesson3"` marks a companion document that only Lesson3 builds: P1 ships no file for it. Only a record
 * without the mark must have a file (the packaging check). Handouts have no slot: a lesson may have any number of them.
 * One active ID per slot; checkLedgerDocuments() checks the section, checkModuleIds() checks META.documents
 * against it. Names and kinds: document_ids.js. Minting: scripts/ids.js mint-documents.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const UNIT_RE = /^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/;
const LESSON_RE = /^ARES-L-[0-9A-HJKMNP-TV-Z]{8}$/;
const { DOCUMENT_RE, GENERATOR_KINDS, LESSON_KINDS, KINDS } = require('./document_ids');
const COMPANION_KINDS = ['StudentSummaryTable', 'CompactTeacherGuide'];   // Lesson3 builds these two for every unit
const LEDGER_PATH = path.join(__dirname, '..', '..', 'data', 'id_ledger.json');

function randomSuffix() {
  // 32 symbols => 5 bits per symbol; rejection-free because 256 % 32 === 0.
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[bytes[i] % 32];
  return s;
}

function loadLedger(p = process.env.ARES_ID_LEDGER || LEDGER_PATH) {   // ARES_ID_LEDGER: tests only
  if (!fs.existsSync(p)) return { ledgerVersion: 1, units: {}, lessons: {} };
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function saveLedger(ledger, p = process.env.ARES_ID_LEDGER || LEDGER_PATH) {
  const sortObj = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
  const out = { ledgerVersion: ledger.ledgerVersion || 1, units: sortObj(ledger.units), lessons: sortObj(ledger.lessons),
                ...(ledger.documents ? { documents: sortObj(ledger.documents) } : {}) };
  fs.writeFileSync(p, JSON.stringify(out, null, 2) + '\n');
}

/** A fresh ID of the given kind ('U' | 'L' | 'D') that is not in the ledger or in `extra` (a Set). */
function newId(kind, ledger, extra = new Set()) {
  const table = { U: ledger.units, L: ledger.lessons, D: ledger.documents || {} }[kind];
  for (;;) {
    const id = `ARES-${kind}-${randomSuffix()}`;
    if (!table[id] && !extra.has(id)) return id;
  }
}

/** The slot a document fills, as a string key. Works on ledger records and on planned slots. */
const slotKey = r => [r.unitId, r.kind, r.lessonId || '', r.variant || '', r.stage || ''].join('|');

/** Errors in the ledger's `documents` section ([] = fine). */
function checkLedgerDocuments(ledger) {
  const errs = [], slots = new Map();
  for (const [id, r] of Object.entries(ledger.documents || {})) {
    if (!DOCUMENT_RE.test(id)) errs.push(`${id}: malformed document ID`);
    if (!KINDS.includes(r.kind)) errs.push(`${id}: unknown kind ${JSON.stringify(r.kind)}`);
    const lessonKind = LESSON_KINDS.includes(r.kind);
    if (lessonKind !== Boolean(r.lessonId)) errs.push(`${id}: ${r.kind} ${lessonKind ? 'needs a lessonId' : 'must not have a lessonId'}`);
    if (r.builtBy !== undefined && !(r.builtBy === 'Lesson3' && COMPANION_KINDS.includes(r.kind))) errs.push(`${id}: builtBy ${JSON.stringify(r.builtBy)} is not allowed on ${r.kind}`);
    if (r.replaces && (ledger.documents[r.replaces] || {}).status !== 'retired') errs.push(`${id}: replaces ${r.replaces}, which is not a retired document`);
    if (r.status !== 'active') continue;
    if ((ledger.units[r.unitId] || {}).status !== 'active') errs.push(`${id}: unit ${r.unitId} is not active`);
    if (r.lessonId) {
      const l = ledger.lessons[r.lessonId];
      if (!l || l.status !== 'active') errs.push(`${id}: lesson ${r.lessonId} is not active; retire or move its documents`);
      else if (l.unitId !== r.unitId) errs.push(`${id}: lesson ${r.lessonId} belongs to ${l.unitId}, not ${r.unitId}`);
    }
    if (r.kind === 'Handout') continue;
    const k = slotKey(r);
    if (slots.has(k)) errs.push(`${id}: slot ${k} is already filled by ${slots.get(k)}`);
    slots.set(k, id);
  }
  return errs;
}

/** META.documents against the ledger. A module without the field is not an error here (checkDocuments decides by version). */
function checkModuleDocuments(META, ledger) {
  const docs = META.documents;
  if (docs == null || typeof docs !== 'object') return [];
  const errs = [], table = ledger.documents || {};
  for (const [kind, id] of Object.entries(docs)) {
    const r = table[id];
    if (!r) errs.push(`META.documents.${kind}: ${id} is not in the ID ledger; IDs are only minted by scripts/ids.js mint-documents`);
    else if (r.status !== 'active') errs.push(`META.documents.${kind}: ${id} is retired and cannot be reused`);
    else if (r.unitId !== META.unitId || r.kind !== kind) errs.push(`META.documents.${kind}: ${id} belongs to ${r.kind} of ${r.unitId} in the ledger`);
  }
  for (const [id, r] of Object.entries(table)) {
    if (r.status === 'active' && r.unitId === META.unitId && GENERATOR_KINDS.includes(r.kind) && !(r.kind in docs)) {
      errs.push(`META.documents.${r.kind} is missing: the ledger has ${id} for it (node scripts/ids.js sync-documents)`);
    }
  }
  return errs;
}

/** ID errors for one module ([] = fine). `stem` is the data file name without _data.js. */
function checkModuleIds(mod, stem, ledger) {
  const errs = [];
  const META = (mod && mod.META) || {};
  const LESSONS = Array.isArray(mod && mod.LESSONS) ? mod.LESSONS : [];
  const uid = META.unitId;
  if (typeof uid !== 'string' || !UNIT_RE.test(uid)) {
    errs.push(`META.unitId is missing or malformed (${JSON.stringify(uid)}); expected ARES-U- plus 8 characters. Mint with: node scripts/ids.js mint ${stem} --write`);
  } else if (!ledger.units[uid]) {
    errs.push(`META.unitId ${uid} is not in the ID ledger (data/id_ledger.json); IDs are only minted by scripts/ids.js`);
  } else if (ledger.units[uid].status !== 'active') {
    errs.push(`META.unitId ${uid} is retired in the ledger and cannot be reused`);
  }

  const seen = new Set();
  LESSONS.forEach((l, i) => {
    const at = `L${l && l.number !== undefined ? l.number : `@${i}`}`;
    const id = l && l.lessonId;
    if (typeof id !== 'string' || !LESSON_RE.test(id)) {
      errs.push(`${at}: lessonId is missing or malformed (${JSON.stringify(id)}). A new lesson gets one with: node scripts/ids.js mint ${stem} --write`);
      return;
    }
    if (seen.has(id)) { errs.push(`${at}: lessonId ${id} appears twice in this module`); return; }
    seen.add(id);
    const rec = ledger.lessons[id];
    if (!rec) errs.push(`${at}: lessonId ${id} is not in the ID ledger; IDs are only minted by scripts/ids.js`);
    else if (rec.status !== 'active') errs.push(`${at}: lessonId ${id} is retired and cannot be reused`);
    else if (uid && rec.unitId !== uid) errs.push(`${at}: lessonId ${id} belongs to unit ${rec.unitId} in the ledger, not ${uid}`);
  });

  if (typeof uid === 'string' && ledger.units[uid]) {
    for (const [id, rec] of Object.entries(ledger.lessons)) {
      if (rec.unitId === uid && rec.status === 'active' && !seen.has(id)) {
        errs.push(`known lesson ${id} (minted as L${rec.number} "${rec.title}") is missing from this module. Restore its lessonId, or retire it deliberately: node scripts/ids.js retire ${id} --reason "..." [--into <lessonId>]`);
      }
    }
  }
  errs.push(...checkModuleDocuments(META, ledger));
  return errs;
}

/** Corpus-wide: no unitId or lessonId in two modules. `mods` = [{stem, mod}]. */
function checkCorpusIds(mods) {
  const errs = [];
  const units = new Map(), lessons = new Map();
  for (const { stem, mod } of mods) {
    const u = mod && mod.META && mod.META.unitId;
    if (u) {
      if (units.has(u)) errs.push(`unitId ${u} is used by both ${units.get(u)} and ${stem}`);
      else units.set(u, stem);
    }
    for (const l of (mod && mod.LESSONS) || []) {
      if (l && l.lessonId) {
        if (lessons.has(l.lessonId)) errs.push(`lessonId ${l.lessonId} is used by both ${lessons.get(l.lessonId)} and ${stem}`);
        else lessons.set(l.lessonId, stem);
      }
    }
  }
  return errs;
}

module.exports = { ALPHABET, UNIT_RE, LESSON_RE, LEDGER_PATH, loadLedger, saveLedger, newId, slotKey, COMPANION_KINDS,
                   checkModuleIds, checkCorpusIds, checkLedgerDocuments, checkModuleDocuments };
