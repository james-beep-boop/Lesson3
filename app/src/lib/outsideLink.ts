/**
 * Links that need the internet (issue 897). On an Offline school, a link in a lesson or a discussion
 * that points away from this server gets a small "needs internet" label in the web view, so a
 * teacher knows before class that it will not open at school. Word and PDF output never change.
 *
 * Inside: a relative link, a link to this server (any port), and `ares.local` (the ARES content
 * server many schools have, any port). Outside: any other http(s) address. Other schemes (mailto:,
 * a page anchor) are not web pages and get no label.
 */

/** The ARES content server on the school network. */
const ARES_LOCAL = 'ares.local'

/** The host name of a Host header or address ("ares.local:8069" → "ares.local"), lower case. */
function hostName(value: string): string | null {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

/**
 * True when `href` is an http(s) address on another machine than this server or `ares.local`.
 * `thisServer` holds this server's own addresses: the Host header the reader used, `SERVER_URL`.
 */
export function isOutsideAddress(href: string, thisServer: (string | null | undefined)[]): boolean {
  let url: URL
  try {
    // A relative link resolves against a placeholder that is never outside.
    url = new URL(href.trim(), 'relative://inside/')
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  if (host === ARES_LOCAL) return false
  const own = thisServer.flatMap((value) => (value ? [hostName(value)] : []))
  return !own.includes(host)
}

/** The label's markup: fixed text, so nothing from the lesson can reach it. */
export const NEEDS_INTERNET_HTML = '<span class="needs-internet">needs internet</span>'

const decodeAttribute = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/**
 * The lesson view's HTML (mammoth's rendering of the real DOCX) with the label after each outside
 * link. Only the page's copy changes: the cached HTML and the documents are untouched.
 */
export function labelOutsideLinks(html: string, thisServer: (string | null | undefined)[]): string {
  return html.replace(/<a\b[^>]*?\bhref="([^"]*)"[^>]*>[\s\S]*?<\/a>/g, (link, href: string) =>
    isOutsideAddress(decodeAttribute(href), thisServer) ? `${link} ${NEEDS_INTERNET_HTML}` : link,
  )
}
