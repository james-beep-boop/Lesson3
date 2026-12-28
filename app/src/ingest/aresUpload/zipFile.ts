/**
 * Reads a ZIP on disk one file at a time. Nothing is extracted to disk, and only the file being
 * read is held in memory. Used for ZIPs sent in parts, which can hold a whole grade.
 */
import { createHash } from 'node:crypto'
import { unlink, type FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'

import { IngestError } from '../errors'
import { openImportFile, readExact } from '../fileReads'
import { isSystemJunkFile } from '../../lib/systemJunkFile'

export type ZipFileEntry = {
  name: string
  date?: string
  /** Declared expanded size. Reading stops if the data is any longer. */
  size: number
  compressedSize: number
  method: number
  crc: number
  offset: number
}

export type ZipFileLimits = {
  maxBytes?: number
  zipTooLarge?: string
  maxEntries: number
  maxFiles: number
  maxExpandedBytes: number
  tooManyFiles: string
  expandedTooLarge: string
}

const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024
const CHUNK_BYTES = 1024 * 1024

const unreadableZip = () =>
  new IngestError('Cannot read ZIP archive (invalid, corrupt, or encrypted)')

const readAt = (handle: FileHandle, position: number, length: number) =>
  readExact(handle, position, length, unreadableZip)

function readEntries(directory: Buffer, dataEnd: number, limits: ZipFileLimits) {
  const entries: ZipFileEntry[] = []
  const names = new Set<string>()
  const decoder = new TextDecoder()
  let records = 0
  let fileCount = 0
  let expanded = 0
  for (let at = 0; at < directory.length;) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw unreadableZip()
    if (++records > limits.maxEntries)
      throw new IngestError(`Too many ZIP entries (max ${limits.maxEntries})`)
    const flags = directory.readUInt16LE(at + 8)
    const method = directory.readUInt16LE(at + 10)
    const dosDate = directory.readUInt16LE(at + 14)
    const crc = directory.readUInt32LE(at + 16)
    let compressedSize = directory.readUInt32LE(at + 20)
    let size = directory.readUInt32LE(at + 24)
    const nameLength = directory.readUInt16LE(at + 28)
    const extraLength = directory.readUInt16LE(at + 30)
    const commentLength = directory.readUInt16LE(at + 32)
    const external = directory.readUInt32LE(at + 38)
    let offset = directory.readUInt32LE(at + 42)
    const nameStart = at + 46
    const extraStart = nameStart + nameLength
    const next = extraStart + extraLength + commentLength
    if (next > directory.length) throw unreadableZip()
    // ZIP64 sizes and offset follow in this order, each only where the 32-bit field is saturated.
    for (let field = extraStart; field + 4 <= extraStart + extraLength;) {
      const id = directory.readUInt16LE(field)
      const length = directory.readUInt16LE(field + 2)
      if (id === 1) {
        let value = field + 4
        const take = () => {
          if (value + 8 > field + 4 + length) throw unreadableZip()
          const result = Number(directory.readBigUInt64LE(value))
          value += 8
          return result
        }
        if (size === 0xffffffff) size = take()
        if (compressedSize === 0xffffffff) compressedSize = take()
        if (offset === 0xffffffff) offset = take()
      }
      field += 4 + length
    }
    const name = decoder.decode(directory.subarray(nameStart, extraStart))
    at = next
    if (name.endsWith('/') || ((external & 0x10) !== 0 && size === 0)) continue
    // Encrypted entries and other compression methods are refused, as the in-memory reader does.
    if (flags & 1 || (method !== 0 && method !== 8) || names.has(name)) throw unreadableZip()
    if (!Number.isSafeInteger(size) || offset + 30 + compressedSize > dataEnd) throw unreadableZip()
    names.add(name)
    if (!isSystemJunkFile(name)) {
      if (++fileCount > limits.maxFiles) throw new IngestError(limits.tooManyFiles)
      expanded += size
      if (expanded > limits.maxExpandedBytes) throw new IngestError(limits.expandedTooLarge)
    }
    const year = 1980 + (dosDate >> 9)
    const month = (dosDate >> 5) & 15
    const day = dosDate & 31
    const timestamp = new Date(Date.UTC(year, month - 1, day))
    const date =
      timestamp.getUTCMonth() === month - 1 && timestamp.getUTCDate() === day
        ? timestamp.toISOString().slice(0, 10)
        : undefined
    entries.push({ name, date, size, compressedSize, method, crc, offset })
  }
  return { entries, expandedBytes: expanded }
}

async function* compressedBytes(handle: FileHandle, start: number, length: number) {
  for (let done = 0; done < length;) {
    const chunk = await readAt(handle, start + done, Math.min(CHUNK_BYTES, length - done))
    done += chunk.length
    yield chunk
  }
}

export async function openZipFile(
  path: string,
  limits: ZipFileLimits,
  { detachPrivateCopy = false } = {},
) {
  const handle = await openImportFile(path)
  try {
    // Setup passes an exclusive private copy. Unlink it before verification and keep only
    // this read-only handle, so no later write or path replacement can change what we read.
    if (detachPrivateCopy) await unlink(path)
    const original = await handle.stat()
    const { size } = original
    if (!original.isFile()) throw unreadableZip()
    if (limits.maxBytes !== undefined && size > limits.maxBytes)
      throw new IngestError(limits.zipTooLarge ?? 'This ZIP is too large.')
    const tailLength = Math.min(size, 22 + 0xffff)
    const tailStart = size - tailLength
    const tail = await readAt(handle, tailStart, tailLength)
    let eocd = -1
    for (let at = tail.length - 22; at >= 0; at--) {
      if (tail.readUInt32LE(at) === EOCD) {
        eocd = at
        break
      }
    }
    if (eocd < 0) throw unreadableZip()
    let directoryEnd = tailStart + eocd
    let directorySize = tail.readUInt32LE(eocd + 12)
    let directoryStart = tail.readUInt32LE(eocd + 16)
    if (
      tail.readUInt16LE(eocd + 10) === 0xffff ||
      directorySize === 0xffffffff ||
      directoryStart === 0xffffffff
    ) {
      const locatorAt = directoryEnd - 20
      if (locatorAt < 0) throw unreadableZip()
      const locator = await readAt(handle, locatorAt, 20)
      if (locator.readUInt32LE(0) !== ZIP64_LOCATOR) throw unreadableZip()
      const recordAt = Number(locator.readBigUInt64LE(8))
      if (recordAt + 56 > locatorAt) throw unreadableZip()
      const record = await readAt(handle, recordAt, 56)
      if (record.readUInt32LE(0) !== ZIP64_EOCD) throw unreadableZip()
      directorySize = Number(record.readBigUInt64LE(40))
      directoryStart = Number(record.readBigUInt64LE(48))
      directoryEnd = recordAt
    }
    if (directorySize > MAX_DIRECTORY_BYTES || directoryStart + directorySize > directoryEnd)
      throw unreadableZip()
    const directory = await readAt(handle, directoryStart, directorySize)
    const { entries, expandedBytes } = readEntries(directory, directoryStart, limits)

    async function read(entry: ZipFileEntry, max: number, sourceHandle = handle) {
      if (entry.size > max) throw new IngestError('This file is too large.')
      const header = await readAt(sourceHandle, entry.offset, 30)
      if (header.readUInt32LE(0) !== LOCAL) throw unreadableZip()
      const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
      if (start + entry.compressedSize > directoryStart) throw unreadableZip()
      const chunks: Buffer[] = []
      let total = 0
      // Count what is actually inflated. A file longer than its declared size is refused.
      const collect = async (source: AsyncIterable<Buffer>) => {
        for await (const chunk of source) {
          total += chunk.length
          if (total > entry.size) throw unreadableZip()
          chunks.push(chunk)
        }
      }
      const source = compressedBytes(sourceHandle, start, entry.compressedSize)
      if (entry.method === 8) await pipeline(Readable.from(source), createInflateRaw(), collect)
      else await collect(source)
      const data = Buffer.concat(chunks, total)
      if (total !== entry.size || crc32(data) !== entry.crc) throw unreadableZip()
      return data
    }

    async function assertUnchanged(sourceHandle: FileHandle) {
      const checked = await sourceHandle.stat()
      if (
        !checked.isFile() ||
        checked.dev !== original.dev ||
        checked.ino !== original.ino ||
        checked.size !== size ||
        checked.ctimeMs !== original.ctimeMs ||
        checked.mtimeMs !== original.mtimeMs
      )
        throw new IngestError('The ZIP changed while it was being read. Try again.')
    }

    async function readSaved(entry: ZipFileEntry) {
      if (detachPrivateCopy) return read(entry, entry.size)
      const sourceHandle = await openImportFile(path)
      try {
        await assertUnchanged(sourceHandle)
        const bytes = await read(entry, entry.size, sourceHandle)
        await assertUnchanged(sourceHandle)
        return bytes
      } finally {
        await sourceHandle.close()
      }
    }

    async function digest() {
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ start: 0, autoClose: false }))
        hash.update(chunk)
      await assertUnchanged(handle)
      return hash.digest('hex')
    }

    return { entries, expandedBytes, read, readSaved, digest, close: () => handle.close() }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export type ZipFile = Awaited<ReturnType<typeof openZipFile>>
