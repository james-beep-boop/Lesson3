/**
 * GitHub's heading slug: lower case, punctuation dropped, each space a hyphen. Shared by the
 * Technician guide's section ids and the links to them, so both always follow the same rule.
 */
export const headingSlug = (heading: string): string =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replace(/ /g, '-')
