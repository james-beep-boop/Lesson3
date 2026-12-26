'use strict';
/**
 * The ONE place where an ARES address gets the form printed in a document (Mark, 24 Dec 2026).
 * The lesson data keeps its own link values (Lesson3 reads them); the change happens when a document is made.
 * Form: http://ares.local/<path>, small letters, no port, no https, no ares.edu, no IP address.
 *   Kolibri item    http://ares.local/go/?k=<id>      Kolibri folder  http://ares.local/go/?t=<id>
 *   ARES search     http://ares.local/go/?s=<words>   Files           http://ares.local/modules/...
 * Same rules as scripts/doclinks/links.py canon(url, short=True); scripts/test_ares_links.py compares the two.
 */
const AGREED = 'http://ares.local';
const HELP = 'To open the links, connect to your school\u2019s ARES network. If a link does not open, go to the ARES home page and search for the title of the resource.';
const OURS = new Set(['ares.local', 'ares.edu', 'www.ares.edu', 'tsavo3.local', 'localhost']);
const SOURCES = ('kha kicd khak wiki wikig wikih wikiSp wikiq wikic wikip wikia wikim ted ted11 tedin g4st g4e g5st g5e dlc bg te phet '
  + 'mg gdl ck12 tess uk kol edu sea bound cbc').split(' ').map(s => `&sources[]=${s}`).join('');
const isIp = h => h.startsWith('[') || /^([0-9.]+|0x[0-9a-f.x]+)$/.test(h);

/** The document form of a link. Links to other sites come back unchanged; an ARES link with no agreed form is an error. */
function documentLink(url) {
  const m = /^\s*https?:\/\/([^/?#\\]*)([\s\S]*)$/i.exec(url);
  if (!m) throw new Error(`not a web link: ${JSON.stringify(url)}`);
  const a = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(m[1].split('@').pop());
  if (!a) return url;
  const host = a[1].toLowerCase().replace(/\.+$/, ''), port = a[2];
  if (!(OURS.has(host) || isIp(host) || host.endsWith('.aresedu.dev'))) return url;
  let rest = m[2];
  if (port === '8069') rest = '/kolibri' + (rest || '/');
  else if (port && port !== '80') throw new Error(`no agreed path for this port: ${url}`);
  if (!rest.startsWith('/')) rest = '/' + rest;
  const k = /^\/kolibri\/en\/learn\/?#\/topics\/([ct])\/([0-9a-f]{32})$/.exec(rest);
  if (k) return `${AGREED}/go/?${k[1] === 'c' ? 'k' : 't'}=${k[2]}`;
  const s = /^\/www2\/search\.php\?searchstring=([^&#]*)(&.*)$/.exec(rest);
  if (s && s[2] === SOURCES) return `${AGREED}/go/?s=${s[1]}`;
  if (rest.startsWith('/modules/') || rest.startsWith('/go/?')) return AGREED + rest;
  throw new Error(`ARES link without an agreed form (generators/lib/ares_links.js): ${url}`);
}

module.exports = { documentLink, HELP, AGREED };
