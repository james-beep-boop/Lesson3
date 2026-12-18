import JSZip from 'jszip'
import { describe, expect, it, vi } from 'vitest'
import {
  MAX_ZIP_BYTES,
  openUploadZip,
  readBoundedZipEntry,
  zipDirectoryEntries,
} from '../../src/ingest/uploadFiles'

const raw = { META: {}, UNIT: null, LESSONS: [], FINAL_EXPLANATION: null, SUMMARY_TABLE: null }

describe('bounded ZIP readers', () => {
  async function expectRefusedBeforeParsing(file: File) {
    const load = vi.spyOn(JSZip, 'loadAsync')
    try {
      await expect(openUploadZip(file)).rejects.toThrow('Too many ZIP entries')
      expect(load).not.toHaveBeenCalled()
    } finally {
      load.mockRestore()
    }
  }

  it('checks the compressed size before reading', async () => {
    const file = { size: MAX_ZIP_BYTES + 1, arrayBuffer: vi.fn() }
    await expect(openUploadZip(file)).rejects.toThrow('ZIP limit')
    expect(file.arrayBuffer).not.toHaveBeenCalled()
  })

  it('bounds both an entry and the bytes expanded across entries', async () => {
    const bytes = await new JSZip()
      .file('a.json', '1234')
      .file('b.json', '5678')
      .generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    const zip = await openUploadZip(new File([new Uint8Array(bytes)], 'bounded.zip'))
    const entry = zip.file('a.json')!
    const next = zip.file('b.json')!
    await expect(readBoundedZipEntry(entry, { limit: 100, remaining: 100 }, 3)).rejects.toThrow(
      '3-byte',
    )
    const budget = { limit: 7, remaining: 7 }
    expect(await readBoundedZipEntry(entry, budget)).toEqual(Buffer.from('1234'))
    await expect(readBoundedZipEntry(next, budget)).rejects.toThrow('expands to more than 7 bytes')
  })

  /** The offset of the last end-of-central-directory record. */
  const eocdOf = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer)
    for (let at = bytes.length - 22; at >= 0; at--)
      if (view.getUint32(at, true) === 0x06054b50) return at
    throw new Error('no EOCD')
  }

  const manyEntries = async (name: (i: number) => string) => {
    const zip = new JSZip()
    for (let i = 0; i < 1001; i++) zip.file(name(i), JSON.stringify(raw))
    return new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }))
  }

  it('counts the real directory records, stopping at the limit', async () => {
    const small = new Uint8Array(
      await new JSZip()
        .file('a.json', '{}')
        .file('b/c.json', '{}')
        .generateAsync({ type: 'uint8array' }),
    )
    // Three RECORDS: a.json, the folder b/ (JSZip writes one), and b/c.json — records, not files.
    expect(zipDirectoryEntries(small, 1000)).toBe(3)
    expect(zipDirectoryEntries(await manyEntries((i) => `${i}.json`), 1000)).toBe(1001)
    expect(zipDirectoryEntries(new TextEncoder().encode('not a zip at all'), 1000)).toBeNull()
  })

  it('refuses an honest oversized archive before parsing it', async () => {
    await expectRefusedBeforeParsing(new File([await manyEntries((i) => `${i}.txt`)], 'big.zip'))
  })

  it('refuses an archive that DECLARES one entry but carries 1,001 (GPT, 2026-10-11)', async () => {
    const bytes = await manyEntries((i) => `${i}.json`)
    const eocd = eocdOf(bytes)
    const view = new DataView(bytes.buffer)
    view.setUint16(eocd + 8, 1, true) // entries on this disk
    view.setUint16(eocd + 10, 1, true) // total entries
    await expectRefusedBeforeParsing(new File([bytes], 'forged.zip'))
  })

  it('refuses 1,001 entries that share one name, which would collapse to a single parsed key', async () => {
    // Fixed-width names, then every name rewritten in place to the same one: local headers and directory
    // records alike. JSZip keys entries by name, so the old post-parse count saw one entry.
    const name = (i: number) => `${String(i).padStart(4, '0')}.json`
    const bytes = Buffer.from(await manyEntries(name))
    for (let i = 1; i < 1001; i++) {
      // Native search: a byte-by-byte loop over 1,001 names took 2.8 s, and timed out under load.
      for (let at = bytes.indexOf(name(i)); at >= 0; at = bytes.indexOf(name(i), at + 1)) {
        bytes.write('0000.json', at)
      }
    }
    await expectRefusedBeforeParsing(new File([bytes], 'duplicates.zip'))
  })

  /**
   * `bytes` (a JSZip archive) rewritten as ZIP64: a ZIP64 end-of-directory record and locator, then an
   * end-of-directory record whose fields are all saturated. `locatorDelta` is added to the locator's
   * 64-bit offset; `comment` becomes the end record's trailing comment.
   */
  function toZip64(bytes: Uint8Array, { locatorDelta = 0n, comment = new Uint8Array() } = {}) {
    const eocd = eocdOf(bytes)
    const v = new DataView(bytes.buffer, bytes.byteOffset)
    const records = BigInt(v.getUint16(eocd + 10, true))
    const out = new Uint8Array(eocd + 56 + 20 + 22 + comment.length)
    out.set(bytes.subarray(0, eocd))
    const o = new DataView(out.buffer)
    o.setUint32(eocd, 0x06064b50, true) // ZIP64 end of central directory
    o.setBigUint64(eocd + 4, 44n, true)
    o.setBigUint64(eocd + 24, records, true)
    o.setBigUint64(eocd + 32, records, true)
    o.setBigUint64(eocd + 40, BigInt(v.getUint32(eocd + 12, true)), true)
    o.setBigUint64(eocd + 48, BigInt(v.getUint32(eocd + 16, true)), true)
    const locator = eocd + 56
    o.setUint32(locator, 0x07064b50, true)
    o.setBigUint64(locator + 8, BigInt(eocd) + locatorDelta, true)
    o.setUint32(locator + 16, 1, true)
    const end = locator + 20
    o.setUint32(end, 0x06054b50, true)
    o.setUint16(end + 8, 0xffff, true)
    o.setUint16(end + 10, 0xffff, true)
    o.setUint32(end + 12, 0xffffffff, true)
    o.setUint32(end + 16, 0xffffffff, true)
    o.setUint16(end + 20, comment.length, true)
    out.set(comment, end + 22)
    return out
  }

  it('counts a valid ZIP64 archive the same way JSZip reads it', async () => {
    const small = toZip64(
      await new JSZip().file('a.json', JSON.stringify(raw)).generateAsync({ type: 'uint8array' }),
    )
    expect(zipDirectoryEntries(small, 1000)).toBe(1)
    expect(Object.keys((await JSZip.loadAsync(small)).files)).toEqual(['a.json'])
    expect(
      await (await openUploadZip(new File([small], 'zip64.zip'))).file('a.json')?.async('string'),
    ).toBe(JSON.stringify(raw))

    await expectRefusedBeforeParsing(
      new File([toZip64(await manyEntries((i) => `${i}.json`))], 'big64.zip'),
    )
  })

  it('refuses a ZIP64 locator offset that JSZip would truncate to a different directory (GPT, 2026-10-11)', async () => {
    // The locator's offset has 2³² added. JSZip reads it with 32-bit arithmetic, so it lands on the REAL
    // ZIP64 record and parses all 1,001 entries. An exact read lands nowhere, falls back to the LAST
    // ZIP64 record — a decoy in the end record's comment, describing an empty directory — and counted 0.
    const decoy = new Uint8Array(56)
    const d = new DataView(decoy.buffer)
    d.setUint32(0, 0x06064b50, true)
    d.setBigUint64(4, 44n, true)
    const forged = toZip64(await manyEntries((i) => `${i}.json`), {
      locatorDelta: 2n ** 32n,
      comment: decoy,
    })
    // The disagreement is real: JSZip itself parses every entry of this archive.
    expect(Object.keys((await JSZip.loadAsync(forged)).files).length).toBeGreaterThan(1000)
    expect(zipDirectoryEntries(forged, 1000)).toBeNull()
    const load = vi.spyOn(JSZip, 'loadAsync')
    try {
      await expect(openUploadZip(new File([forged], 'forged64.zip'))).rejects.toThrow(
        'Cannot read ZIP archive',
      )
      expect(load).not.toHaveBeenCalled()
    } finally {
      load.mockRestore()
    }
  })

  it('counts an archive with bytes prepended (a self-extracting stub) as JSZip does', async () => {
    const prefixed = (zip: Uint8Array) => {
      const out = new Uint8Array(100 + zip.length)
      out.fill(0x20, 0, 100)
      out.set(zip, 100)
      return out
    }
    const small = prefixed(
      await new JSZip().file('a.json', JSON.stringify(raw)).generateAsync({ type: 'uint8array' }),
    )
    expect(zipDirectoryEntries(small, 1000)).toBe(1)
    expect(
      await (await openUploadZip(new File([small], 'stub.zip'))).file('a.json')?.async('string'),
    ).toBe(JSON.stringify(raw))
    await expectRefusedBeforeParsing(
      new File([prefixed(await manyEntries((i) => `${i}.json`))], 'stub-big.zip'),
    )
  })
})
