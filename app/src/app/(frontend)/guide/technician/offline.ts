/**
 * The Technician guide on an Offline school (issue 897), which shows no internet features:
 *
 * - The step that uses the Internet update source is left out: the Update page does not offer it,
 *   so the guide must not tell the technician to tap **Check the internet**.
 * - The links to the manual on GitHub need the internet. The sentence around each one already names
 *   the manual and the section in plain text ("follow Update from the terminal in DEPLOYMENT.md in
 *   the installation folder"), so a link in brackets is left out, and any other GitHub link keeps
 *   only its text.
 */
export function withoutInternetLinks(html: string): string {
  return html
    .replace(/<li><strong>Internet<\/strong>[\s\S]*?<\/li>\n?/g, '')
    .replace(/\s*\(<a href="https:\/\/github\.com\/[^"]*">[^<]*<\/a>\)/g, '')
    .replace(/<a href="https:\/\/github\.com\/[^"]*">([^<]*)<\/a>/g, '$1')
}
