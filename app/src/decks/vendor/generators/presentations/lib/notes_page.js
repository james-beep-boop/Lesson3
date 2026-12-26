'use strict';

const { widthIn } = require('./measure');
const escapeText = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const emu = x => Math.round(x * 914400);
const BODY_WIDTH = 6.85;
const BODY_END = 12.30; // footer begins at 12.50 on the 7.5 × 13⅓ in notes sheet
const TOP = 0.42;
const GAP = 0.18;
const MAX_PICTURE = 6 * 9 / 16;
const MIN_PICTURE = 0.95;
const font = '<a:latin typeface="Calibri"/>';

function transform(x, y, w, h) {
  return `<p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm></p:spPr>`;
}

// Measure once in points at a large size. Cache individual words so long
// notes can be tried at several sizes without re-shaping whole paragraphs.
const widths = [new Map(), new Map()];
function wordWidth(text, bold) {
  const cache = widths[Number(bold)];
  if (!cache.has(text)) cache.set(text, widthIn(text, 100, bold) * 72 / 100);
  return cache.get(text);
}
function lines(text, pt, bold) {
  const max = BODY_WIDTH * 72 * 0.94 / pt;
  const space = wordWidth(' ', bold);
  let n = 1, used = 0;
  for (const word of text.split(/[^\S\u00a0]/)) {
    const w = wordWidth(word, bold);
    if (used && used + space + w > max) { n++; used = 0; }
    // A URL can span several lines even without any spaces.
    if (w > max) {
      for (const ch of word) {
        const advance = wordWidth(ch, bold);
        if (used + advance > max) { n++; used = 0; }
        used += advance;
      }
    } else used += (used ? space : 0) + w;
  }
  return n;
}

function fitNotes(text, label) {
  const paragraphs = text.split('\n').map(value => ({ value, bold: label.test(value) }));
  for (const pt of [12, 11, 10, 9]) {
    const pitch = Math.ceil(pt * (pt === 9 ? 1.16 : 1.23) * 10) / 10;
    const height = (paragraphs.reduce((h, p) => h + (p.value ? lines(p.value, pt, p.bold) * pitch : 4), 0) + 6) / 72;
    const available = BODY_END - TOP - GAP - height;
    if (pt > 9 && available < MAX_PICTURE) continue;
    if (available < MIN_PICTURE) throw new Error('Notes page too long even at 9 pt with a reduced slide image');
    const picture = Math.min(available, MAX_PICTURE);
    const y = TOP + picture + GAP;
    return { paragraphs, pt, pitch, picture, y, height, body: BODY_END - y };
  }
}

// Use proper subscript runs in both slide text and printed notes. Never
// touch attributes, hyperlinks, or the IDs of relationships.
function criticalTemperature(xml) {
  if (!xml.includes('T₍c₎')) return xml;
  return xml.replace(/<a:r>(?:(?!<\/a:r>)[\s\S])*?<\/a:r>/g, run => {
    if (!run.includes('T₍c₎')) return run;
    const props = run.match(/<a:rPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:rPr>)/)?.[0];
    if (!props) return run;
    const sub = props.replace('<a:rPr', '<a:rPr baseline="-25000"');
    return run.replaceAll('T₍c₎', `T</a:t></a:r><a:r>${sub}<a:t>c</a:t></a:r><a:r>${props}<a:t>`);
  });
}

function notesPage(xml, text, label) {
  const layout = fitNotes(text, label);
  const { paragraphs, pt, pitch, picture, y, body } = layout;
  const paras = paragraphs.map(({ value, bold }) => {
    const size = pt * 100;
    const spacing = value ? Math.round(100 * pitch) : 400;
    const pPr = `<a:pPr marL="0" indent="0" algn="l"><a:lnSpc><a:spcPts val="${spacing}"/></a:lnSpc>` +
      '<a:spcBef><a:spcPts val="0"/></a:spcBef><a:spcAft><a:spcPts val="0"/></a:spcAft><a:buNone/></a:pPr>';
    return `<a:p>${pPr}<a:r><a:rPr lang="en-GB" sz="${size}" b="${bold ? 1 : 0}">${font}</a:rPr>` +
      `<a:t>${escapeText(value)}</a:t></a:r><a:endParaRPr sz="${size}"/></a:p>`;
  }).join('');
  const w = picture * 16 / 9;
  const boxes = {
    sldImg: transform((7.5 - w) / 2, TOP, w, picture),
    body: transform((7.5 - BODY_WIDTH) / 2, y, BODY_WIDTH, body),
    sldNum: transform(6.65, 0.08, 0.6, 0.3),
  };
  const seen = new Set();
  xml = xml.replace(/<p:sp>[\s\S]*?<\/p:sp>/g, shape => {
    const kind = shape.match(/<p:ph\b[^>]*type="(body|sldImg|sldNum)"/)?.[1];
    if (!kind) return shape;
    if (!shape.includes('<p:spPr/>')) throw new Error('Unexpected notes placeholder ' + kind);
    seen.add(kind);
    shape = shape.replace('<p:spPr/>', boxes[kind]);
    if (kind !== 'body') return shape;
    return shape.replace(/<p:txBody>[\s\S]*?<\/p:txBody>/, () =>
      '<p:txBody><a:bodyPr wrap="square" anchor="t" lIns="0" rIns="0" tIns="0" bIns="0"><a:noAutofit/></a:bodyPr>' +
      '<a:lstStyle/>' + paras + '</p:txBody>');
  });
  if (seen.size !== 3 || !xml.includes(paras)) throw new Error('Notes XML shape not recognised');
  return criticalTemperature(xml);
}

module.exports = { notesPage, fitNotes, criticalTemperature };
