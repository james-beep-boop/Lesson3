import { isSystemJunkFile } from '@/lib/systemJunkFile'

/**
 * What a ZIP's files add up to once expanded, read in the browser from the ZIP's directory at
 * the end of the file. The server checks free space with it before any part is sent. Returns
 * undefined if the directory can't be read: the server then estimates, and its own check after
 * the transfer reports a damaged ZIP.
 */
const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EOCD = 0x06064b50
const CENTRAL = 0x02014b50
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024

async function readAt(file: Blob, start: number, length: number) {
  const bytes = await file.slice(start, start + length).arrayBuffer()
  if (bytes.byteLength !== length) throw new RangeError('The ZIP ends early.')
  return new DataView(bytes)
}

const uint64 = (data: DataView, at: number) => Number(data.getBigUint64(at, true))

export async function zipExpandedBytes(file: Blob): Promise<number | undefined> {
  try {
    const tailLength = Math.min(file.size, 22 + 0xffff)
    const tailStart = file.size - tailLength
    const tail = await readAt(file, tailStart, tailLength)
    let eocd = -1
    for (let at = tailLength - 22; at >= 0; at--) {
      if (tail.getUint32(at, true) === EOCD) {
        eocd = at
        break
      }
    }
    if (eocd < 0) return
    let directorySize = tail.getUint32(eocd + 12, true)
    let directoryStart = tail.getUint32(eocd + 16, true)
    if (
      tail.getUint16(eocd + 10, true) === 0xffff ||
      directorySize === 0xffffffff ||
      directoryStart === 0xffffffff
    ) {
      const locator = await readAt(file, tailStart + eocd - 20, 20)
      if (locator.getUint32(0, true) !== ZIP64_LOCATOR) return
      const record = await readAt(file, uint64(locator, 8), 56)
      if (record.getUint32(0, true) !== ZIP64_EOCD) return
      directorySize = uint64(record, 40)
      directoryStart = uint64(record, 48)
    }
    if (directorySize > MAX_DIRECTORY_BYTES) return
    const directory = await readAt(file, directoryStart, directorySize)
    let expanded = 0
    const decoder = new TextDecoder()
    for (let at = 0; at < directorySize;) {
      if (directory.getUint32(at, true) !== CENTRAL) return
      let size = directory.getUint32(at + 24, true)
      const nameLength = directory.getUint16(at + 28, true)
      const nameStart = at + 46
      const extraStart = nameStart + nameLength
      const extraEnd = extraStart + directory.getUint16(at + 30, true)
      // A saturated size is the first value of the ZIP64 extra field.
      if (size === 0xffffffff) {
        for (let field = extraStart; field + 4 <= extraEnd;) {
          if (directory.getUint16(field, true) === 1) {
            size = uint64(directory, field + 4)
            break
          }
          field += 4 + directory.getUint16(field + 2, true)
        }
      }
      const name = decoder.decode(
        new Uint8Array(directory.buffer, directory.byteOffset + nameStart, nameLength),
      )
      if (!isSystemJunkFile(name)) expanded += size
      at = extraEnd + directory.getUint16(at + 32, true)
    }
    return expanded
  } catch {
    // A field ran past the end of what was read: the ZIP is damaged.
    return
  }
}
