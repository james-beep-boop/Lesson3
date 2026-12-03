import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { appendFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APIError } from 'payload'

import type { AresUploadFile } from './inputs'
import { ARES_PART_BYTES, aresZipTooLarge, MAX_ARES_ZIP_BYTES } from './limits'

const directoryPrefix = 'lesson3-ares-upload-'
const stageDirectory = /^lesson3-ares-upload-[\da-f-]{36}$/
const expiresAfter = 60 * 60 * 1000
const maxActive = 4
const unavailable = 'This ZIP upload is no longer available. Check the files again.'

type StagedZip = {
  id: string
  owner: number
  directory: string
  name: string
  size: number
  received: number
  busy: boolean
  expiry: NodeJS.Timeout
}

// The app serves every part of a temporary upload from the same process. A restart invalidates
// transfers in progress. Old directories left by a crash are removed on a later upload.
const uploads = new Map<string, StagedZip>()

async function discard(upload: StagedZip) {
  upload.busy = true
  clearTimeout(upload.expiry)
  try {
    await rm(upload.directory, { recursive: true, force: true })
  } catch (error) {
    console.error('Could not remove a temporary ARES upload.', error)
  } finally {
    uploads.delete(upload.id)
  }
}

async function sweepExpired() {
  const cutoff = Date.now() - expiresAfter
  for (const entry of await readdir(tmpdir(), { withFileTypes: true })) {
    if (!entry.isDirectory() || !stageDirectory.test(entry.name)) continue
    const directory = join(tmpdir(), entry.name)
    const info = await stat(directory, { throwIfNoEntry: false })
    if (info && info.mtimeMs < cutoff) await rm(directory, { recursive: true, force: true })
  }
}

export async function startStagedZip(owner: number, name: unknown, size: number) {
  if (
    typeof name !== 'string' ||
    name.length > 255 ||
    !/^[^/\\\x00-\x1f\x7f]+\.zip$/i.test(name) ||
    !Number.isSafeInteger(size) ||
    size < 1
  )
    throw new APIError('Choose one ZIP file to upload in parts.', 400)
  if (size > MAX_ARES_ZIP_BYTES) throw new APIError(aresZipTooLarge, 413)
  const previous = [...uploads.values()].find((upload) => upload.owner === owner)
  if (previous) {
    if (previous.busy) throw new APIError('Wait for your current ZIP upload to finish.', 409)
    await discard(previous)
  }
  if (uploads.size >= maxActive)
    throw new APIError('Several ZIP files are being uploaded. Try again shortly.', 429)

  const id = randomUUID()
  const directory = join(tmpdir(), directoryPrefix + id)
  const upload: StagedZip = {
    id,
    owner,
    directory,
    name,
    size,
    received: 0,
    busy: true,
    expiry: setTimeout(() => void discard(upload), expiresAfter).unref(),
  }
  uploads.set(id, upload)
  try {
    await sweepExpired()
    await mkdir(directory, { mode: 0o700 })
    upload.busy = false
    return id
  } catch (error) {
    await discard(upload)
    throw error
  }
}

function findUpload(owner: number, id: unknown) {
  const upload = typeof id === 'string' ? uploads.get(id) : undefined
  if (!upload || upload.owner !== owner) throw new APIError(unavailable, 404)
  if (upload.busy) throw new APIError('Wait for your current ZIP upload to finish.', 409)
  return upload
}

export async function cancelStagedZip(owner: number, id: unknown) {
  await discard(findUpload(owner, id))
}

export async function appendStagedPart(owner: number, id: unknown, offset: number, part: File) {
  const upload = findUpload(owner, id)
  const remaining = upload.size - upload.received
  if (part.size < 1 || part.size !== Math.min(ARES_PART_BYTES, remaining))
    throw new APIError('A ZIP part has the wrong size. Upload the ZIP again.', 400)
  if (offset !== upload.received)
    throw new APIError('A ZIP part arrived out of order. Upload the ZIP again.', 409)
  upload.busy = true
  try {
    await appendFile(join(upload.directory, 'upload.zip'), Buffer.from(await part.arrayBuffer()), {
      mode: 0o600,
    })
    upload.received += part.size
    upload.busy = false
  } catch (error) {
    await discard(upload)
    throw error
  }
}

export async function withStagedZip<T>(
  owner: number,
  id: string,
  read: (file: AresUploadFile) => Promise<T>,
): Promise<T> {
  const upload = findUpload(owner, id)
  if (upload.received !== upload.size)
    throw new APIError('The ZIP upload is incomplete. Wait for all its parts.', 409)
  upload.busy = true
  try {
    const blob = await openAsBlob(join(upload.directory, 'upload.zip'))
    if (blob.size !== upload.size) throw new APIError(unavailable, 409)
    return await read(Object.assign(blob, { name: upload.name }))
  } finally {
    await discard(upload)
  }
}
