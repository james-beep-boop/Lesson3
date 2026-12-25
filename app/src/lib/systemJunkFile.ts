/** macOS and Windows housekeeping files that should not be treated as uploaded content. */
export function isSystemJunkFile(path: string) {
  const segments = path.split(/[\\/]/)
  const basename = segments.at(-1) ?? ''
  const name = basename.toLowerCase()
  return (
    segments.includes('__MACOSX') ||
    basename.startsWith('._') ||
    name === '.ds_store' ||
    name === 'thumbs.db' ||
    name === 'desktop.ini'
  )
}
