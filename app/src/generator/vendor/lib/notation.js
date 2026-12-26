'use strict';
/**
 * notation.js - what Unicode cannot write is typed in one form and set as real raised or lowered text when a file is written:
 *   2^(1/2), 10^(0.8), a^(m/n)  -> 2 with "1/2" raised        x_A, P_atm, Area_ring -> x with "A" lowered
 * scripts/notation.py brings every source text into that form; everything else is plain Unicode there (10⁻², H₂O, →, √).
 * Raised and lowered Unicode characters (⁻⁴, ⁿ, ₂) are not in Arial. LibreOffice takes them from other fonts and sometimes prints a box or a
 * wrong character (aᵐ⁺ⁿ came out as "a m0n", 25 Dec 2026). In a file they are therefore ordinary characters, raised or lowered. Only ¹ ² ³ standing alone stay.
 * Used by normalise.js (every Word and PowerPoint file of the JavaScript builders) and build_quiz.js (HTML keys).
 * scripts/notation_office.py is the same step for the Python builders; scripts/test_notation.py compares the two.
 * Link addresses, field codes and names with several underscores are not touched. (P0 20261225T111221Z-P1, part A)
 */
const TYPED = /\^\(((?:[^()<>]|\([^()<>]*\))+)\)|(?<![\w\/.\-])([A-Za-zα]|Area)_([A-Za-z]{1,9})(?![\w.]*_|\w|\.\w)/g;

const UP = Object.fromEntries([...'⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿᵐᵃᵇᵏᵖᵗˣʳⁱᵘᶜʸᵈᵉᵛᵀ'].map((c, i) => [c, [...'0123456789+−()nmabkptxriucydevT'][i]]));
const DOWN = Object.fromEntries([...'₀₁₂₃₄₅₆₇₈₉ᵣₙ₋ₓᵢ₊'].map((c, i) => [c, [...'0123456789rn−xi+'][i]]));
const CHARS = /([⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿᵐᵃᵇᵏᵖᵗˣʳⁱᵘᶜʸᵈᵉᵛᵀ]+)|([₀-₉ᵣₙ₋ₓᵢ₊]+)/g;
const plainOnly = s => /^[¹²³]+$/.test(s), low = (s, map) => [...s].map(c => map[c] || c).join('');
/** One stretch of text without typed forms -> pieces; inside a raised piece everything stays raised. */
function split(text, set) {
  if (set) return [{ text: low(low(text, UP), DOWN), set }];
  const out = []; let at = 0;
  for (const m of text.matchAll(CHARS)) {
    if (m[1] && plainOnly(m[1])) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index), set: '' });
    out.push(m[1] ? { text: low(m[1], UP), set: 'sup' } : { text: low(m[2], DOWN), set: 'sub' }); at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), set: '' });
  return out;
}

/** [{text, set: '' | 'sup' | 'sub'}], or null when there is nothing to set. */
function pieces(text) {
  const out = []; let at = 0;
  for (const m of text.matchAll(TYPED)) {
    const lead = m[1] === undefined ? m[2] : '';
    if (m.index > at || lead) out.push({ text: text.slice(at, m.index) + lead, set: '' });
    out.push({ text: m[1] === undefined ? m[3] : m[1], set: m[1] === undefined ? 'sub' : 'sup' });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), set: '' });
  const all = out.flatMap(x => split(x.text, x.set));
  return all.some(x => x.set) ? all : null;
}

const html = s => { const p = pieces(s); return p ? p.map(x => (x.set ? `<${x.set}>${x.text}</${x.set}>` : x.text)).join('') : s; };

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
    return p.map(x => `<w:r>${inner || x.set ? `<w:rPr>${set(inner, x.set)}</w:rPr>` : ''}<w:t xml:space="preserve">${x.text}</w:t></w:r>`).join('');
  });
  return xml.replace(/<a:r>(<a:rPr[^>]*?(?:\/>|>(?:(?!<\/a:rPr>)[\s\S])*<\/a:rPr>))?<a:t>([^<]*)<\/a:t><\/a:r>/g, (all, pr, text) => {
    const p = pieces(text); if (!p) return all;
    const base = (pr || '<a:rPr/>').replace(/ baseline="[^"]*"/, '');
    return p.map(x => `<a:r>${x.set ? base.replace('<a:rPr', `<a:rPr baseline="${x.set === 'sup' ? 30000 : -25000}"`) : pr || ''}<a:t>${x.text}</a:t></a:r>`).join('');
  });
}
// w:vertAlign must stand before these siblings (order of the Word schema).
function set(inner, v) {
  if (!v) return inner;
  const tag = `<w:vertAlign w:val="${v === 'sup' ? 'superscript' : 'subscript'}"/>`, at = inner.search(/<w:(?:rtl|cs|em|lang|eastAsianLayout|specVanish|oMath)\b[ \/>]/);
  return at < 0 ? inner + tag : inner.slice(0, at) + tag + inner.slice(at);
}

const PART = /^(?:word\/(?:document|header\d*|footer\d*|footnotes)|ppt\/(?:slides|notesSlides)\/[^/]+)\.xml$/;
module.exports = { pieces, html, officeXml, PART };
