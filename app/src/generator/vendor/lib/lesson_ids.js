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
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const UNIT_RE = /^ARES-U-[0-9A-HJKMNP-TV-Z]{8}$/;
const LESSON_RE = /^ARES-L-[0-9A-HJKMNP-TV-Z]{8}$/;
const LEDGER_PATH = path.join(__dirname, '..', '..', 'data', 'id_ledger.json');

function randomSuffix() {
  // 32 symbols => 5 bits per symbol; rejection-free because 256 % 32 === 0.
  const bytes = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[bytes[i] % 32];
  return s;
}

function loadLedger(p = LEDGER_PATH) {
  if (!fs.existsSync(p)) return { ledgerVersion: 1, units: {}, lessons: {} };
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function saveLedger(ledger, p = LEDGER_PATH) {
  const sortObj = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
  const out = { ledgerVersion: ledger.ledgerVersion || 1, units: sortObj(ledger.units), lessons: sortObj(ledger.lessons) };
  fs.writeFileSync(p, JSON.stringify(out, null, 2) + '\n');
}

/** A fresh ID of the given kind ('U' | 'L') that is not in the ledger or in `extra` (a Set). */
function newId(kind, ledger, extra = new Set()) {
  const table = kind === 'U' ? ledger.units : ledger.lessons;
  for (;;) {
    const id = `ARES-${kind}-${randomSuffix()}`;
    if (!table[id] && !extra.has(id)) return id;
  }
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

module.exports = { ALPHABET, UNIT_RE, LESSON_RE, LEDGER_PATH, loadLedger, saveLedger, newId, checkModuleIds, checkCorpusIds };
