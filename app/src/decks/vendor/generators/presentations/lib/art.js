'use strict';
// Generated illustrations (scripts/make_art.py): final, ready-to-place PNGs with rounded corners, one per art id.
// Ids are semantic slugs (e.g. ugali_kitchen) and are REUSED across the 12 lessons of a sub-strand so scenes
// and characters stay consistent. catalogue.json records the prompt, seed and model of every image.
const fs = require('fs');
const path = require('path');
const { ROOT } = require('./theme');
const DIR = process.env.DECK_ART_DIR || path.join(ROOT, 'data', 'presentations_art_v5');
function artPath(id) { const mi = microInfo(id); if (mi) return mi.path; const p = path.join(DIR, 'final', `${String(id).replace(/[^a-z0-9_]/gi, '')}.png`); return fs.existsSync(p) ? p : null; }
// Real micrographs (rural schools have no microscopes): ids starting 'micro_', files in data/micrographs/final, credits in used.json
const MICRO = path.join(ROOT, 'data', 'micrographs');
function microInfo(id) {
  if (!/^micro_/.test(String(id))) return null;
  const f = path.join(MICRO, 'final', `${String(id).replace(/[^a-z0-9_]/gi, '')}.jpg`), j = path.join(MICRO, 'used.json');
  if (!fs.existsSync(f) || !fs.existsSync(j)) return null;
  const m = JSON.parse(fs.readFileSync(j, 'utf8'))[id]; return m ? { path: f, ...m } : null;
}
function catalogue() { const p = path.join(DIR, 'catalogue.json'); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; }
module.exports = { microInfo, artPath, catalogue, DIR };
