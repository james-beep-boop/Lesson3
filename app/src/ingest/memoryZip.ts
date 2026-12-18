/** Bounded ZIP readers shared by the ARES upload and import paths. */
import JSZip from 'jszip'
import type { Readable } from 'node:stream'

import { IngestError } from './errors'

/**
 * ⚑ SIZED FROM A REAL EXPORT (2026-10-11). The current ARES archive is 7.4 MB holding 95 JSON lesson plans,
 * 33.3 MB expanded (average 359 KB, largest 588 KB): about 4.7× compression. The operator expects archives
 * of up to ~20 MB, i.e. roughly 255 files and 90 MB expanded. The first limits (50 JSON files per upload)
 * rejected even today's archive outright. These leave about 2× headroom over a 20 MB archive:
 */
/** One lesson plan's JSON, expanded (the largest real one is 588 KB). */
export const MAX_FILE_BYTES = 5 * 1024 * 1024
/** One archive, compressed (20 MB expected). */
export const MAX_ZIP_BYTES = 50 * 1024 * 1024
/** All JSON in one upload, expanded (~90 MB expected at 20 MB). Bounds what is parsed and held at once. */
export const MAX_EXPANDED_BYTES = 200 * 1024 * 1024
const MAX_ZIP_ENTRIES = 1000

/** The expanded-byte budget shared across the files in one upload. */
interface ZipBudget {
  limit: number
  remaining: number
}

const EOCD = 0x06054b50 // end of central directory
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL_FILE_HEADER = 0x02014b50

/**
 * How many central-directory records JSZip WILL read from this archive, counted without building them —
 * stopping as soon as the count passes `limit`. Null when the directory cannot be located (JSZip would
 * reject the archive too, so it is refused as unreadable without calling JSZip at all).
 *
 * ⚑ COUNT THE RECORDS, NOT THE DECLARATION, AND NOT THE PARSED KEYS (review of #382, GPT 2026-10-11).
 * loadAsync builds an object for every record before any limit can be applied, so the count must come
 * first. The end-of-directory record's own count is a CLAIM: an archive declaring 1 entry and carrying
 * 1,001 passed a declared-count check, and because JSZip keys entries by normalized name, duplicates
 * also collapsed below the post-parse `zip.files` count. JSZip reads records for as long as their
 * signatures match, ignoring the declared count (`zipEntries.js` `readCentralDir`), so this does the same.
 *
 * It locates the directory exactly as JSZip 3.10 does (`readEndOfCentral`): the LAST end-of-directory
 * signature in the whole buffer, the ZIP64 locator and record when any field is saturated, and a
 * "zero" shift by any bytes found between the directory's declared end and the record.
 *
 * ⚑ ONLY NUMBERS BOTH PARSERS READ ALIKE (GPT review 2026-10-11). JSZip reads integers with 32-bit
 * arithmetic (`DataReader.readInt`: `(result << 8) + byte`), so an 8-byte ZIP64 field over 2³¹ is
 * truncated, even turned negative, and a 4-byte one over 2³¹ goes negative. Reading the full value here
 * let a crafted ZIP64 locator send this count and JSZip to DIFFERENT directories: a 186 KB archive of
 * 1,001 entries counted as zero. Any offset or size field at or above 2³¹ (other than the ZIP64
 * sentinel) is refused as unreadable — an archive within the upload limits never needs one — and below it the two
 * readings are identical.
 */
export function zipDirectoryEntries(bytes: Uint8Array, limit: number): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const SAFE = 0x80000000 // 2³¹: below this, JSZip's 32-bit readInt and an exact read agree
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  /** A 64-bit field, or NaN when it is too large for JSZip to read the same way. */
  const u64 = (at: number) => {
    const value = view.getBigUint64(at, true)
    return value < BigInt(SAFE) ? Number(value) : Number.NaN
  }
  const isSig = (at: number, sig: number) =>
    at >= 0 && at + 4 <= bytes.byteLength && u32(at) === sig
  const lastIndexOf = (sig: number) => {
    for (let at = bytes.byteLength - 4; at >= 0; at--) if (u32(at) === sig) return at
    return -1
  }

  const eocd = lastIndexOf(EOCD)
  if (eocd < 0 || eocd + 22 > bytes.byteLength) return null
  let cdSize = u32(eocd + 12)
  let cdOffset = u32(eocd + 16)
  const zip64 =
    [u16(eocd + 4), u16(eocd + 6), u16(eocd + 8), u16(eocd + 10)].includes(0xffff) ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  let zip64Tail = 0
  if (zip64) {
    const locator = lastIndexOf(ZIP64_LOCATOR)
    if (locator < 0 || locator + 20 > bytes.byteLength) return null
    let record = u64(locator + 8)
    // Out of range: JSZip would read a truncated offset this count cannot follow. Refuse, no fallback.
    if (Number.isNaN(record)) return null
    if (!isSig(record, ZIP64_EOCD)) record = lastIndexOf(ZIP64_EOCD)
    if (record < 0 || record + 56 > bytes.byteLength) return null
    cdSize = u64(record + 40)
    cdOffset = u64(record + 48)
    zip64Tail = 20 + 12 + u64(record + 4)
  }
  if (![cdSize, cdOffset, zip64Tail].every((n) => Number.isFinite(n) && n < SAFE)) return null
  const extra = eocd - (cdOffset + cdSize + zip64Tail)
  if (extra < 0) return null
  let at = cdOffset + extra
  let count = 0
  while (at + 46 <= bytes.byteLength && u32(at) === CENTRAL_FILE_HEADER) {
    if (++count > limit) return count
    at += 46 + u16(at + 28) + u16(at + 30) + u16(at + 32)
  }
  return count
}

/** Inspect the directory before JSZip allocates objects for its entries. */
export async function openUploadZip(
  file: Pick<File, 'size' | 'arrayBuffer'>,
  {
    bytes,
    maxBytes = MAX_ZIP_BYTES,
    maxEntries = MAX_ZIP_ENTRIES,
    uniquePaths = false,
  }: {
    bytes?: Uint8Array
    maxBytes?: number
    maxEntries?: number
    uniquePaths?: boolean
  } = {},
): Promise<JSZip> {
  if (file.size > maxBytes) throw new IngestError(`Exceeds the ${maxBytes}-byte ZIP limit`)
  bytes ??= new Uint8Array(await file.arrayBuffer())
  const records = zipDirectoryEntries(bytes, maxEntries)
  if (records != null && records > maxEntries) {
    throw new IngestError(`Too many ZIP entries (max ${maxEntries})`)
  }
  const unreadable = () =>
    new IngestError('Cannot read ZIP archive (invalid, corrupt, or encrypted)')
  if (records == null) throw unreadable()
  try {
    // CRC validation would inflate all entries before the byte limits apply.
    const zip = await JSZip.loadAsync(bytes)
    if (uniquePaths && Object.keys(zip.files).length !== records) throw unreadable()
    return zip
  } catch {
    throw unreadable()
  }
}

/** Check actual inflated bytes as they arrive, independent of the ZIP size metadata. */
function readZipEntry(
  entry: JSZip.JSZipObject,
  checkSize: (size: number, chunkBytes: number) => void,
): Promise<Buffer> {
  // JSZip uses readable-stream 2, whose streams do not support async iteration.
  const stream = entry.nodeStream('nodebuffer') as Readable
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length
      try {
        checkSize(size, chunk.length)
      } catch (error) {
        // JSZip's adapter pauses its inflater once the stream stops accepting data.
        stream.destroy()
        chunks.length = 0
        reject(error)
        return
      }
      chunks.push(chunk)
    })
    stream.on('error', reject)
    stream.on('end', () => resolve(Buffer.concat(chunks)))
  })
}

/** Apply a per-file limit and debit the upload's shared expanded-byte budget. */
export function readBoundedZipEntry(
  entry: JSZip.JSZipObject,
  budget: ZipBudget,
  maxBytes = MAX_FILE_BYTES,
  label = 'JSON',
): Promise<Buffer> {
  return readZipEntry(entry, (size, chunkBytes) => {
    budget.remaining -= chunkBytes
    if (size > maxBytes) {
      throw new IngestError(`Exceeds the ${maxBytes}-byte ${label} limit`)
    }
    if (budget.remaining < 0) {
      throw new IngestError(
        `The upload expands to more than ${budget.limit} bytes. Upload it in parts.`,
      )
    }
  })
}
