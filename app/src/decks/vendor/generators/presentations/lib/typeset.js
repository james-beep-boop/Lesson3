'use strict';

// Split handout text into runs so that powers, ion charges and formula numbers print raised or lowered,
// not as typed carets and flat digits.  Returns [[text, {superScript|subScript}], ...].
// Formulae are a fixed list on purpose: activity codes such as C2, CF3, CB10 or B1 must stay as they are.
const FORMULAE = ['H2O2', 'H2SO4', 'HNO3', 'H2CO3', 'NaHCO3', 'Na2CO3', 'CaCO3', 'Ca(OH)2', 'Mg(OH)2', 'Al(OH)3', 'MgCl2', 'CaCl2', 'ZnCl2',
  'FeCl2', 'FeCl3', 'AlCl3', 'CuSO4', 'MgSO4', 'ZnSO4', 'FeSO4', 'CaSO4', 'Na2SO4', 'KNO3', 'NaNO3', 'NH4Cl', 'Na2O2', 'Na2O', 'K2O', 'Al2O3',
  'Fe2O3', 'Fe3O4', 'SiO2', 'SO2', 'SO3', 'NO2', 'N2O', 'CO2', 'CH4', 'C2H5OH', 'C6H12O6', 'NH3', 'H2O', 'H2S', 'H2', 'O2', 'N2', 'Cl2', 'F2', 'Br2', 'I2'];
const esc = s => s.replace(/[()]/g, '\\$&');
const POWER = '\\^(\\((?:[^()]|\\([^()]*\\))*\\)|[−-]?\\d+|[a-z])';
const CHARGED = '(?<![A-Za-z])(NH4|SO4|CO3|NO3|Mg|Ca|Zn|Cu|Fe|Al|Na|Li|Cl|Br|OH|SO3|PO4|K|H|O|S|N|F|I)\\^?([23]?[+−])(?![A-Za-z0-9])';
const FORMULA = `(?<![A-Za-z])(${FORMULAE.map(esc).join('|')})(?![a-z])`;
const RULES = new RegExp(`${POWER}|${CHARGED}|${FORMULA}`, 'g');
// "O2+" and similar are sums or codes, not ions: single-letter ions that take a number need a real superscript charge.
const UNSIGNED = new Set(['H', 'K', 'F', 'I', 'O', 'S', 'N']);

function formulaRuns(f) {
  return f.split(/((?<=[A-Za-z)])\d+)/).filter(Boolean).map(part => (/^\d+$/.test(part) ? [part, { subScript: true }] : [part, {}]));
}

function typeset(value) {
  const text = String(value), out = [];
  if (text.includes('T₍c₎')) return text.split('T₍c₎').flatMap((part, i) =>
    [...(i ? [['T', {}], ['c', { subScript: true }]] : []), ...(part ? typeset(part) : [])]);
  let last = 0;
  for (const m of text.matchAll(RULES)) {
    const [whole, power, ion, charge, formula] = m;
    if (ion && UNSIGNED.has(ion) && charge.length === 1 && !['H', 'K', 'F'].includes(ion)) continue;
    if (m.index > last) out.push([text.slice(last, m.index), {}]);
    if (power) out.push([power.startsWith('(') ? power.slice(1, -1) : power, { superScript: true }]);
    else if (ion) out.push(...formulaRuns(ion), [charge, { superScript: true }]);
    else out.push(...formulaRuns(formula));
    last = m.index + whole.length;
  }
  if (last < text.length) out.push([text.slice(last), {}]);
  return out.length ? out : [['', {}]];
}

// Keep a short calculation, a number with its unit and a coordinate pair on one line.
const UNITS = '(?:mm|cm|km|m/s|m|mg|kg|g|ms|s|min|h|N|kN|J|kJ|W|kW|V|A|Ω|°C|K|Pa|kPa|mol|mL|L)(?:[²³])?(?![A-Za-z0-9])';
const NUMBER_UNIT = new RegExp(`(\\d) (?=${UNITS})`, 'g');
const MATHS = /[0-9²³°|)\]]|^[(\[−-]*[A-Za-z]′?[)\]?.,;:]*$/;
function keepTogether(value) {
  let text = String(value).replace(NUMBER_UNIT, '$1\u00a0').replace(/(\([−-]?\d+(?:\.\d+)?), (?=[−-]?\d+(?:\.\d+)?\))/g, '$1,\u00a0');
  // Join across =, +, −, × and ÷ only between short mathematical terms, never between words.
  const term = t => t.length <= 9 && MATHS.test(t);
  const words = text.split(' ');
  let out = words[0];
  for (let i = 1; i < words.length; i++) {
    const operator = w => /^[=+−×÷]$/.test(w);
    const last = out.split(/[ \n\u00a0]/).at(-1);
    const join = (operator(words[i]) && term(last) && term(words[i + 1] || ''))
      || (operator(last) && term(words[i]) && term(out.split(/[ \n\u00a0]/).at(-2) || ''));
    out += (join ? '\u00a0' : ' ') + words[i];
  }
  // Chart keys pair an element with its value, ordinal or group.
  if (out.includes(' · ')) out = out.replace(/\b([A-Z][a-z]?) (\d+(?:\.\d+)?)\b/g, '$1\u00a0$2')
    .replace(/\b(\d+|[IVX]+) ([A-Z][a-z]?)\b/g, '$1\u00a0$2');
  return out;
}

// Check slides keep the source strings verbatim in the spec and teacher notes.
// Only protect an expression when it could cross the edge of a line. Leave
// room for differences between Carlito and Calibri at the same point size.
function checkText(text, width, pt, bold = false, italic = false) {
  const { widthIn } = require('./measure');
  const measure = s => widthIn(s, pt, bold, italic);
  if (measure(text) < width * 0.94) return text;
  const atom = /^[([]?[−-]?(?:[\d.,/]+[a-zA-Zπ]?|[a-zπ¼½¾⅓⅔⅛⅜⅝⅞]|\d*[A-Z][A-Za-z₀-₉()]*)(?:\)\([a-z]|\)|\])?[⁰¹²³⁴⁵⁶⁷⁸⁹]*[?:;,!.]?$/;
  const words = text.replace(NUMBER_UNIT, '$1\u00a0')
    .replace(/\b(sin|cos|tan) (?=\d+°|[A-Z]\b)/g, '$1\u00a0')
    .replace(/(\dπ) (?=(?:mm|cm|m|km)[²³]?\b)/g, '$1\u00a0')
    .replace(/(\([−-]?\d+(?:\.\d+)?), (?=[−-]?\d+(?:\.\d+)?\))/g, '$1,\u00a0')
    .replace(/(\d) (?=(?:ohms?|Hz|kHz|dm³|nm|μm|MPa|eV|kWh)(?!\w))/g, '$1\u00a0')
    .split(' ');
  const term = word => word && (atom.test(word.split('\u00a0')[0]) || /^(sin|cos|tan)\u00a0/.test(word));
  const join = new Set();
  words.forEach((word, i) => {
    if (/^[=+−×÷→]$/.test(word) && term(words[i - 1]) && term(words[i + 1])) {
      join.add(i);
      join.add(i + 1);
    }
  });
  const chunks = [];
  words.forEach((word, i) => {
    const prev = chunks.at(-1);
    if (join.has(i) && measure(prev + ' ' + word) <= width * pt / 15 * 0.94) {
      chunks[chunks.length - 1] += '\u00a0' + word;
    } else chunks.push(word);
  });
  return chunks.join(' ');
}

module.exports = { typeset, keepTogether, checkText };
