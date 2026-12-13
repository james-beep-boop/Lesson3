/**
 * Reads a ZIP on disk one file at a time. Nothing is extracted to disk, and only the file being
 * read is held in memory. Used for ZIPs sent in parts, which can hold a whole grade.
 */
import { open, type FileHandle } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { crc32, createInflateRaw } from 'node:zlib'

import { IngestError } from '../errors'

export type ZipFileEntry = {
  name: string
  /** Declared expanded size. Reading stops if the data is any longer. */
  size: number
  compressedSize: number
  method: number
  crc: number
  offset: number
}

export type ZipFileLimits = {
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

export const unreadableZip = () =>
  new IngestError('Cannot read ZIP archive (invalid, corrupt, or encrypted)')

async function readAt(handle: FileHandle, position: number, length: number) {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, position + offset)
    if (!bytesRead) throw unreadableZip()
    offset += bytesRead
  }
  return buffer
}

function readEntries(directory: Buffer, dataEnd: number, limits: ZipFileLimits) {
  const entries: ZipFileEntry[] = []
  const names = new Set<string>()
  const decoder = new TextDecoder()
  let records = 0
  let expanded = 0
  for (let at = 0; at < directory.length;) {
    if (at + 46 > directory.length || directory.readUInt32LE(at) !== CENTRAL) throw unreadableZip()
    if (++records > limits.maxEntries)
      throw new IngestError(`Too many ZIP entries (max ${limits.maxEntries})`)
    const flags = directory.readUInt16LE(at + 8)
    const method = directory.readUInt16LE(at + 10)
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
    if (names.size > limits.maxFiles) throw new IngestError(limits.tooManyFiles)
    expanded += size
    if (expanded > limits.maxExpandedBytes) throw new IngestError(limits.expandedTooLarge)
    entries.push({ name, size, compressedSize, method, crc, offset })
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

export async function openZipFile(path: string, limits: ZipFileLimits) {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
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

    async function read(entry: ZipFileEntry, max: number) {
      if (entry.size > max) throw new IngestError('This file is too large.')
      const header = await readAt(handle, entry.offset, 30)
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
      const source = compressedBytes(handle, start, entry.compressedSize)
      if (entry.method === 8) await pipeline(Readable.from(source), createInflateRaw(), collect)
      else await collect(source)
      const data = Buffer.concat(chunks, total)
      if (total !== entry.size || crc32(data) !== entry.crc) throw unreadableZip()
      return data
    }

    return { entries, expandedBytes, read, close: () => handle.close() }
  } catch (error) {
    await handle.close()
    throw error
  }
}

export type ZipFile = Awaited<ReturnType<typeof openZipFile>>
