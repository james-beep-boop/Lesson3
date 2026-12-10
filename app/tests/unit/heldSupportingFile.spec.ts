import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Payload } from 'payload'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { checkHeldBytes } from '../../src/lib/deletedItems'

let directory: string
const file = { id: 1, filename: 'worksheet.pdf', filesize: 4 }

function withStorage(staticDir: string) {
  return { collections: { 'supporting-files': { config: { upload: { staticDir } } } } } as Payload
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'held-supporting-file-'))
})

afterEach(() => rm(directory, { recursive: true, force: true }))

it('reports missing and incomplete held files as restore conflicts', async () => {
  const payload = withStorage(directory)
  const path = join(directory, file.filename)
  await expect(checkHeldBytes(payload, [file])).rejects.toMatchObject({ status: 409 })
  await writeFile(path, 'pdf')
  await expect(checkHeldBytes(payload, [file])).rejects.toMatchObject({ status: 409 })
  await expect(checkHeldBytes(withStorage(path), [file])).rejects.toMatchObject({ status: 409 })
  await writeFile(path, 'pdf!')
  await expect(checkHeldBytes(payload, [file])).resolves.toBeUndefined()
})
