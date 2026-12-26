'use strict';
/**
 * notation.js - what Unicode cannot write is typed in one form and set as real raised or lowered text when a file is written:
 *   2^(1/2), 10^(0.8), a^(m/n)  -> 2 with "1/2" raised        x_A, P_atm, Area_ring -> x with "A" lowered
 * scripts/notation.py brings every source text into that form; everything else is plain Unicode there (10⁻², H₂O, →, √).
 * Raised and lowered Unicode characters (⁻⁴, ⁿ, ₂) are not in Arial. LibreOffice takes them from other fonts and sometimes prints a box or a
 * wrong character (aᵐ⁺ⁿ came out as "a m0n", 25 Dec 2026). In a file they are therefore ordinary characters, raised or lowered. ¹ ² ³ too: beside
 * a raised 4 they were bigger (P0 20261226T023541Z-P1, step 0).
 * A digit with a bar (1̄.9119, set 'bar'): Arial puts the bar beside the digit. Word gets a formula with a bar on top (right in Word and in the
 * PDF), slides the font DejaVu Sans, HTML a line over the digit. The sign ≅ (set 'font') is not in Arial: DejaVu Sans.
 * Used by normalise.js (every Word and PowerPoint file of the JavaScript builders) and build_quiz.js (HTML keys).
 * scripts/notation_office.py is the same step for the Python builders; scripts/test_notation.py compares the two.
 * Link addresses, field codes and names with several underscores are not touched. (P0 20261225T111221Z-P1, part A)
 */
const TYPED = /\^\(((?:[^()<>]|\([^()<>]*\))+)\)|(?<![\w\/.\-])([A-Za-zα]|Area)_([A-Za-z]{1,9})(?![\w.]*_|\w|\.\w)/g;

const UP = Object.fromEntries([...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿᵐᵃᵇᵏᵖᵗˣʳⁱᵘᶜʸᵈᵉᵛᵀ'].map((c, i) => [c, [...'0123456789+−()nmabkptxriucydevT'][i]]));
const DOWN = Object.fromEntries([...'₀₁₂₃₄₅₆₇₈₉ᵣₙ₋ₓᵢ₊'].map((c, i) => [c, [...'0123456789rn−xi+'][i]]));
const CHARS = /([⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿᵐᵃᵇᵏᵖᵗˣʳⁱᵘᶜʸᵈᵉᵛᵀ]+)|([₀-₉ᵣₙ₋ₓᵢ₊]+)/g;
const SPECIAL = /([0-9])\u0304|≅/g, FACE = 'DejaVu Sans';
const low = (s, map) => [...s].map(c => map[c] || c).join('');
const special = x => { // bar digits and ≅ inside a piece of ordinary text
  if (x.set) return [x];
  const out = []; let at = 0;
  for (const m of x.text.matchAll(SPECIAL)) {
    if (m.index > at) out.push({ text: x.text.slice(at, m.index), set: '' });
    out.push({ text: m[0], set: m[1] ? 'bar' : 'font' }); at = m.index + m[0].length;
  }
  if (at < x.text.length) out.push({ text: x.text.slice(at), set: '' });
  return out;
};
/** One stretch of text without typed forms -> pieces; inside a raised piece everything stays raised. */
function split(text, set) {
  if (set) return [{ text: low(low(text, UP), DOWN), set }];
  const out = []; let at = 0;
  for (const m of text.matchAll(CHARS)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), set: '' });
    out.push(m[1] ? { text: low(m[1], UP), set: 'sup' } : { text: low(m[2], DOWN), set: 'sub' }); at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), set: '' });
  return out;
}

/** [{text, set: '' | 'sup' | 'sub' | 'bar' | 'font'}], or null when there is nothing to set. */
function pieces(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(TYPED)) {
    const lead = m[1] === undefined ? m[2] : '';
    if (m.index > at || lead) out.push({ text: text.slice(at, m.index) + lead, set: '' });
    out.push({ text: m[1] === undefined ? m[3] : m[1], set: m[1] === undefined ? 'sub' : 'sup' });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), set: '' });
  const all = out.flatMap(x => split(x.text, x.set)).flatMap(special);
  return all.some(x => x.set) ? all : null;
}

const html = s => { const p = pieces(s); return p ? p.map(x => (x.set === 'bar' ? `<span style="text-decoration:overline">${x.text[0]}</span>` : x.set === 'sup' || x.set === 'sub' ? `<${x.set}>${x.text}</${x.set}>` : x.text)).join('') : s; };

/** Word (w:) and PowerPoint (a:) XML: a run that holds typed notation becomes several runs with the same properties. */
function officeXml(xml) {
  // a run with line breaks becomes one run for each piece, if a piece needs setting
  xml = xml.replace(/<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>|<w:rPr\/>)?((?:<w:t(?: [^>]*)?>[^<]*<\/w:t>|<w:t\/>|<w:br\/>|<w:tab\/>|<w:cr\/>){2,})<\/w:r>/g, (all, pr, body) => {
    const parts = body.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>|<w:t\/>|<w:br\/>|<w:tab\/>|<w:cr\/>/g);
    return parts.some(p => pieces(p.replace(/<[^>]*>/g, ''))) ? parts.map(p => `<w:r>${pr || ''}${p}</w:r>`).join('') : all;
  });
  xml = xml.replace(/<w:r(?: [^>]*)?>(<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>|<w:rPr\/>)?<w:t(?: [^>]*)?>([^<]*)<\/w:t><\/w:r>/g, (all, pr, text) => {
    const p = pieces(text); if (!p) return all;
    const inner = (pr || '').replace(/^<w:rPr>|<\/w:rPr>$|<w:rPr\/>/g, '').replace(/<w:vertAlign [^>]*\/>/g, '');
    return p.map(x => x.set === 'bar' ? `<m:oMath xmlns:m="${MATH}"><m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e><m:r><m:rPr><m:nor/></m:rPr>${inner ? `<w:rPr>${inner}</w:rPr>` : ''}<m:t>${x.text[0]}</m:t></m:r></m:e></m:bar></m:oMath>`
      : `<w:r>${inner || x.set ? `<w:rPr>${set(inner, x.set)}</w:rPr>` : ''}<w:t xml:space="preserve">${x.text}</w:t></w:r>`).join('');
  });
  return xml.replace(/<a:r>(<a:rPr[^>]*?(?:\/>|>(?:(?!<\/a:rPr>)[\s\S])*<\/a:rPr>))?<a:t>([^<]*)<\/a:t><\/a:r>/g, (all, pr, text) => {
    const p = pieces(text); if (!p) return all;
    const base = (pr || '<a:rPr/>').replace(/ baseline="[^"]*"/, '');
    return p.map(x => `<a:r>${x.set === 'bar' || x.set === 'font' ? face(base) : x.set ? base.replace('<a:rPr', `<a:rPr baseline="${x.set === 'sup' ? 30000 : -25000}"`) : pr || ''}<a:t>${x.text}</a:t></a:r>`).join('');
  });
}
const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
/** Slide run properties with the font FACE (a:latin stands before a:ea, a:cs, a:sym and the link). */
function face(pr) {
  if (/<a:latin [^>]*\/>/.test(pr)) return pr.replace(/<a:latin [^>]*\/>/, `<a:latin typeface="${FACE}"/>`);
  if (/\/>$/.test(pr) && !/<\/a:rPr>$/.test(pr)) return pr.replace(/\/>$/, `><a:latin typeface="${FACE}"/></a:rPr>`);
  const at = pr.search(/<a:(?:ea|cs|sym|hlinkClick|hlinkMouseOver|rtl|extLst)\b|<\/a:rPr>/);
  return `${pr.slice(0, at)}<a:latin typeface="${FACE}"/>${pr.slice(at)}`;
}
// w:vertAlign must stand before these siblings (order of the Word schema).
function set(inner, v) {
  if (!v) return inner;
  if (v === 'font') {   // w:rFonts is the first property (after a style)
    const f = `<w:rFonts w:ascii="${FACE}" w:hAnsi="${FACE}" w:eastAsia="${FACE}" w:cs="${FACE}"/>`, rest = inner.replace(/<w:rFonts [^>]*\/>/, ''), st = /^<w:rStyle [^>]*\/>/.exec(rest);
    return st ? st[0] + f + rest.slice(st[0].length) : f + rest;
  }
  const tag = `<w:vertAlign w:val="${v === 'sup' ? 'superscript' : 'subscript'}"/>`, at = inner.search(/<w:(?:rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b[ \/>]/);
  return at < 0 ? inner + tag : inner.slice(0, at) + tag + inner.slice(at);
}

const PART = /^(?:word\/(?:document|header\d*|footer\d*|footnotes)|ppt\/(?:slides|notesSlides)\/[^/]+)\.xml$/;
module.exports = { pieces, html, officeXml, PART };
