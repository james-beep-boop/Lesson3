// A ZIP sent in parts is read from disk one file at a time, so it can hold a whole grade. The
// synthetic 728-lesson grade (`scripts/make-full-grade.ts --units 67 --lessons 728`) has 5,891
// files, 4,368 of them pictures, and about 1.7 GB of pictures. These leave at least 50% headroom.
export const MAX_ARES_FILES = 9_000
export const MAX_ARES_JSON_FILES = 5_000
export const MAX_ARES_ZIP_ENTRIES = 12_000
export const MAX_ARES_ZIP_BYTES = 4 * 1024 ** 3
export const MAX_ARES_EXPANDED_BYTES = 8 * 1024 ** 3

// Direct uploads, and ZIPs checked in one request, are read into memory and keep the older limits.
export const MAX_ARES_MEMORY_ZIP_BYTES = 256 * 1024 * 1024
export const MAX_ARES_MEMORY_EXPANDED_BYTES = 512 * 1024 * 1024
// One file other than a lesson plan or picture, such as a Word or PDF document.
export const MAX_ARES_FILE_BYTES = 512 * 1024 * 1024
// What checking one unit holds in memory. Pictures and Word or PDF documents stay on disk until
// they are written, so this counts lesson plans, presentations and files of other kinds.
export const MAX_ARES_UNIT_BYTES = 256 * 1024 * 1024
// Parsed JSON counts as this many times its text. The densest JSON measured, a list of empty
// objects, took 21 times. A synthetic 11-lesson unit has about 1 MB of JSON, so a unit may hold
// about 10 MB, ten times that.
export const JSON_MEMORY_FACTOR = 24
// Deflate expands at most 1032 times. With the expanded size unknown, a ZIP is assumed to do so.
export const MAX_DEFLATE_RATIO = 1032

// Leave room for multipart fields below the public site's request limit.
export const MAX_ARES_DIRECT_BYTES = 64 * 1024 * 1024
export const MAX_ARES_REQUEST_BYTES = MAX_ARES_DIRECT_BYTES + 4 * 1024 * 1024
export const ARES_PART_BYTES = 8 * 1024 * 1024

// Free space kept on the server's disks beyond what an upload needs.
export const ARES_FREE_SPACE_MARGIN_BYTES = 5 * 1024 ** 3

export const aresZipTooLarge = 'This ZIP is larger than 4 GB.'
export const aresExpandedTooLarge = 'The files expand to more than 8 GB.'
export const aresMemoryZipTooLarge = 'This ZIP is larger than 256 MB.'
export const aresMemoryExpandedTooLarge = 'The files expand to more than 512 MB.'
export const aresDirectTooLarge = 'For an upload larger than 64 MB, choose one ZIP file.'
export const aresTooManyFiles = `Choose up to ${MAX_ARES_FILES} files at a time.`
export const aresTooManyJson = (limit = MAX_ARES_JSON_FILES) =>
  `Choose up to ${limit} JSON files at a time.`

export const aresZipLimits = {
  maxEntries: MAX_ARES_ZIP_ENTRIES,
  maxFiles: MAX_ARES_FILES,
  maxExpandedBytes: MAX_ARES_EXPANDED_BYTES,
  tooManyFiles: aresTooManyFiles,
  expandedTooLarge: aresExpandedTooLarge,
}
