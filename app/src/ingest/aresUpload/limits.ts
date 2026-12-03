// The combined upload includes documents and deck pictures as well as several JSON files per lesson.
export const MAX_ARES_FILES = 8_000
export const MAX_ARES_JSON_FILES = 5_000
export const MAX_ARES_ZIP_ENTRIES = 10_000
export const MAX_ARES_ZIP_BYTES = 256 * 1024 * 1024
export const MAX_ARES_EXPANDED_BYTES = 512 * 1024 * 1024

// Leave room for multipart fields below the public site's request limit.
export const MAX_ARES_DIRECT_BYTES = 64 * 1024 * 1024
export const MAX_ARES_REQUEST_BYTES = MAX_ARES_DIRECT_BYTES + 4 * 1024 * 1024
export const ARES_PART_BYTES = 8 * 1024 * 1024

export const aresZipTooLarge = 'This ZIP is larger than 256 MB.'
export const aresExpandedTooLarge = 'The files expand to more than 512 MB.'
export const aresDirectTooLarge = 'For an upload larger than 64 MB, choose one ZIP file.'
