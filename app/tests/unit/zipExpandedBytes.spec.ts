/** The browser reads a ZIP's expanded size from its directory, so the server can refuse early. */
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { stageAresZip } from '@/app/(frontend)/ares-upload/sendZip'
import { zipExpandedBytes } from '@/app/(frontend)/ares-upload/zipExpandedBytes'
import { storedZip } from '../helpers/storedZip'

afterEach(() => {
  vi.unstubAllGlobals()
})

const blob = (bytes: Uint8Array) => new File([new Uint8Array(bytes)], 'grade.zip')

/** A stored ZIP whose directory says each file expands to `size` bytes. */
function claimsToExpand(count: number, size: number) {
  const bytes = storedZip(
    Array.from({ length: count }, (_, i) => ({ name: `${i}.pdf`, data: Buffer.from('x') })),
  )
  for (let at = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2])); at >= 0;) {
    bytes.writeUInt32LE(size, at + 24)
    at = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2]), at + 4)
  }
  return bytes
}

describe('zipExpandedBytes', () => {
  it('adds up the files of a compressed ZIP, with folders and a comment', async () => {
    const text = 'lesson '.repeat(200_000)
    const zip = new JSZip()
      .file('Biology/plan.json', text)
      .file('Biology/art/final/a.jpg', Buffer.alloc(5_000, 7), { compression: 'STORE' })
      .file('notes.txt', '')
    zip.folder('empty')
    const bytes = await zip.generateAsync({
      type: 'uint8array',
      compression: 'DEFLATE',
      comment: 'ARES release',
    })
    expect(bytes.length).toBeLessThan(text.length / 10)
    expect(await zipExpandedBytes(blob(bytes))).toBe(text.length + 5_000)
  })

  it('reads ZIP64 sizes and end records', async () => {
    const files = [
      { name: 'a.json', data: Buffer.from('{"a":1}') },
      { name: 'b.pdf', data: Buffer.alloc(3_000) },
    ]
    expect(await zipExpandedBytes(blob(storedZip(files, true)))).toBe(3_007)
    expect(await zipExpandedBytes(blob(storedZip(files)))).toBe(3_007)
  })

  it('does not count system junk towards the expanded-size limit', async () => {
    const files = [
      { name: 'plan.json', data: Buffer.from('y') },
      { name: '._plan.json', data: Buffer.from('x') },
      { name: '__MACOSX/art/._picture.png', data: Buffer.from('x') },
      { name: '.DS_Store', data: Buffer.from('x') },
    ]
    expect(await zipExpandedBytes(blob(storedZip(files)))).toBe(1)
  })

  it('gives up on a file that is not a ZIP or is cut short', async () => {
    const whole = storedZip([{ name: 'a.json', data: Buffer.from('{}') }])
    expect(await zipExpandedBytes(blob(new Uint8Array(100)))).toBeUndefined()
    expect(await zipExpandedBytes(blob(new Uint8Array()))).toBeUndefined()
    // The end record points past what is left.
    expect(await zipExpandedBytes(blob(whole.subarray(40)))).toBeUndefined()
  })
})

describe('stageAresZip', () => {
  function stubServer() {
    const fetch = vi.fn(async (_url: string, { body }: { body: FormData }) =>
      body.get('action') === 'start-zip'
        ? Response.json({ id: 'staged' })
        : new Response(null, { status: 204 }),
    )
    vi.stubGlobal('fetch', fetch)
    return () => fetch.mock.calls.map(([, { body }]) => body)
  }

  it('sends the expanded size with start-zip', async () => {
    const sent = stubServer()
    const bytes = await new JSZip()
      .file('plan.json', '{}'.padEnd(10_000))
      .generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
    await stageAresZip(blob(bytes), vi.fn())
    const [start, ...parts] = sent()
    expect(start.get('action')).toBe('start-zip')
    expect(start.get('expandedSize')).toBe('10000')
    expect(parts.map((part) => part.get('action'))).toEqual(['zip-part'])
  })

  it('refuses a ZIP whose files expand past 8 GB before contacting the server', async () => {
    const sent = stubServer()
    // Three files of 3.75 GB each.
    const file = blob(claimsToExpand(3, 0xf0000000))
    await expect(stageAresZip(file, vi.fn())).rejects.toThrow('The files expand to more than 8 GB.')
    expect(sent()).toEqual([])
  })

  it('refuses a ZIP larger than 4 GB before contacting the server', async () => {
    const sent = stubServer()
    const file = blob(new Uint8Array(10))
    Object.defineProperty(file, 'size', { value: 4 * 1024 ** 3 + 1 })
    await expect(stageAresZip(file, vi.fn())).rejects.toThrow('This ZIP is larger than 4 GB.')
    expect(sent()).toEqual([])
  })

  it('leaves the size to the server when the directory cannot be read', async () => {
    const sent = stubServer()
    await stageAresZip(blob(new Uint8Array(100)), vi.fn())
    expect(sent()[0].has('expandedSize')).toBe(false)
  })
})
