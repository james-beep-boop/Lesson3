/**
 * The Technician guide on an Offline school (issue 897). Its links to the manual on GitHub need the
 * internet. The sentence around each one already names the manual and the section in plain text
 * ("follow Update from the terminal in DEPLOYMENT.md in the installation folder"), so a link in
 * brackets is left out, and any other GitHub link keeps only its text.
 */
export function withoutInternetLinks(html: string): string {
  return html
    .replace(/\s*\(<a href="https:\/\/github\.com\/[^"]*">[^<]*<\/a>\)/g, '')
    .replace(/<a href="https:\/\/github\.com\/[^"]*">([^<]*)<\/a>/g, '$1')
}
