import { readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directoryPrefix = 'lesson3-ares-upload-'
const stageDirectory = /^lesson3-ares-upload-[\da-f-]{36}$/
export const expiresAfter = 60 * 60 * 1000

export function aresUploadDirectory(id: string, root = tmpdir()) {
  return join(root, directoryPrefix + id)
}

export async function sweepExpiredAresUploads(
  isActive: (id: string) => boolean = () => false,
  root = tmpdir(),
) {
  const cutoff = Date.now() - expiresAfter
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !stageDirectory.test(entry.name)) continue
    const id = entry.name.slice(directoryPrefix.length)
    if (isActive(id)) continue
    const directory = aresUploadDirectory(id, root)
    const info = await stat(directory, { throwIfNoEntry: false })
    if (info && info.mtimeMs < cutoff) await rm(directory, { recursive: true, force: true })
  }
}
