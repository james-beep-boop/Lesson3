/** Text as a regular expression that matches exactly that text. Backslashes are escaped too. */
export const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
