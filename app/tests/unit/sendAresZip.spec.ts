import { afterEach, expect, it, vi } from 'vitest'

import { findAresZip, stageAresZip } from '@/app/(frontend)/ares-upload/sendZip'
import { ARES_PART_BYTES } from '@/ingest/aresUpload/limits'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('retains a paused ZIP and resumes it when the same file is picked again', async () => {
  vi.useFakeTimers()
  const file = new File([new Uint8Array(ARES_PART_BYTES), 'last part'], 'lessons.zip', {
    lastModified: 1_760_000_000_000,
  })
  const saved = { id: 'staged', received: ARES_PART_BYTES }
  let connected = false
  const fetch = vi.fn(async (_url: string, { body }: { body: FormData }) => {
    switch (body.get('action')) {
      case 'start-zip':
        return Response.json({ id: saved.id })
      case 'zip-status':
        return Response.json(saved)
      case 'zip-part':
        if (!connected && body.get('offset') !== '0') throw new TypeError('Connection dropped')
        return new Response(null, { status: 204 })
      default:
        throw new Error('Unexpected upload action.')
    }
  })
  vi.stubGlobal('fetch', fetch)

  const upload = stageAresZip(file, vi.fn())
  await vi.runAllTimersAsync()
  expect(await upload).toEqual({ ...saved, paused: true })
  const sent = fetch.mock.calls.map(([, { body }]) => body)
  expect(sent.map((body) => body.get('action'))).toEqual([
    'start-zip',
    'zip-part',
    'zip-part',
    'zip-part',
    'zip-part',
    'zip-part',
  ])
  expect(sent[0].get('lastModified')).toBe(String(file.lastModified))

  fetch.mockClear()
  connected = true
  const progress = vi.fn()
  expect(await stageAresZip(file, progress, await findAresZip(file))).toEqual({
    id: saved.id,
    received: file.size,
    paused: false,
  })
  const resumed = fetch.mock.calls.map(([, { body }]) => body)
  expect(resumed.map((body) => body.get('action'))).toEqual([
    'zip-status',
    'zip-status',
    'zip-part',
  ])
  expect(resumed[0].get('name')).toBe(file.name)
  expect(resumed[0].get('size')).toBe(String(file.size))
  expect(resumed[0].get('lastModified')).toBe(String(file.lastModified))
  expect(resumed[1].get('stagedZip')).toBe(saved.id)
  expect(resumed[2].get('offset')).toBe(String(ARES_PART_BYTES))
  expect(await (resumed[2].get('part') as File).text()).toBe('last part')
  expect(progress).toHaveBeenLastCalledWith(100)
})
