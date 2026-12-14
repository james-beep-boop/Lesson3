import { afterEach, expect, it, vi } from 'vitest'
import { findAresZip, stageAresZip } from '@/app/(frontend)/ares-upload/sendZip'
import { ARES_PART_BYTES } from '@/ingest/aresUpload/limits'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('pauses a phone update after losing a part and resumes from the confirmed offset', async () => {
  vi.useFakeTimers()
  const file = new File(
    [new Uint8Array(ARES_PART_BYTES + 4)],
    'lesson3-offline-update-v1.3-arm64.tar',
  )
  const id = 'test-transfer'
  let received = 0
  let failing = true
  const offsets: number[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('/api/update-control/upload')
      const form = init.body as FormData
      const action = form.get('action')
      if (action === 'start-zip') return Response.json({ id })
      if (action === 'zip-status') return Response.json({ id, received })
      const offset = Number(form.get('offset'))
      offsets.push(offset)
      if (failing && offset !== 0) throw new TypeError('Connection dropped')
      received += (form.get('part') as File).size
      return new Response(null, { status: 204 })
    }),
  )
  const first = stageAresZip(file, () => {}, undefined, 'update')
  await vi.runAllTimersAsync()
  expect(await first).toEqual({ id, received: ARES_PART_BYTES, paused: true })
  failing = false
  const resume = await findAresZip(file, 'update')
  expect(await stageAresZip(file, () => {}, resume, 'update')).toEqual({
    id,
    received: file.size,
    paused: false,
  })
  expect(offsets).toEqual([0, ...Array<number>(5).fill(ARES_PART_BYTES)])
})
