import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { ARES_PART_BYTES } from '../../src/ingest/aresUpload/limits'

describe('bench-web-upload.mjs', () => {
  it('sends parts of the size the server expects', async () => {
    // The script runs in the production image, which has no TypeScript sources to import.
    const script = await readFile(
      new URL('../../scripts/bench-web-upload.mjs', import.meta.url),
      'utf8',
    )
    const [, size] = /^const partBytes = (.+)$/m.exec(script) ?? []
    expect(size).toBe(`${ARES_PART_BYTES / 1024 / 1024} * 1024 * 1024`)
  })
})
