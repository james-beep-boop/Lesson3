import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { APIError } from 'payload'

import { MAX_PHONE_UPDATE_BYTES, UPDATE_PHONE_DIR, updatePhoneFile } from '../../lib/updateProtocol'
import {
  forgetSetupSnapshot,
  queueSetupSnapshot,
  setupZipSnapshot,
  type SetupZipSnapshot,
} from '../schoolSetup/zipSnapshot'

import type { BackgroundUpload } from './backgroundJobs'
import { assertFreeSpace, disks, notEnoughSpace } from './freeSpace'
import { readAresUpload } from './inputs'
import {
  ARES_PART_BYTES,
  aresExpandedTooLarge,
  aresZipTooLarge,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_ZIP_BYTES,
  MAX_DEFLATE_RATIO,
} from './limits'
import { aresUploadDirectory, expiresAfter, sweepExpiredAresUploads } from './uploadTempDirectory'

const maxActive = 4
export const unavailable = 'This ZIP upload is no longer available. Check the files again.'
const checkExpired = 'These files were checked more than an hour ago. Check them again.'
const busy = () => new APIError('Wait for your current upload to finish.', 409)

type UploadKind = 'ares' | 'update'
type Zip = { size: number; received: number; lastModified?: number }
export type Upload = {
  id: string
  owner: number
  kind: UploadKind
  directory: string
  names: string[]
  paths?: string[]
  zip?: Zip
  checked: boolean
  busy: boolean
  expiry?: NodeJS.Timeout
  expiresAt: number
  /** A ZIP sent in parts is checked and imported by a background job. */
  background?: BackgroundUpload
  /** Imported. Only the receipt is kept. */
  spent?: true
  setupSnapshot?: SetupZipSnapshot
}

// Transfers and checked copies belong to this process. A restart invalidates their IDs. The
// upload page and the background job may load this module separately, so they share one registry.
const registry = Symbol.for('lesson3.aresUploads')
const shared = globalThis as typeof globalThis & { [registry]?: Map<string, Upload> }
const uploads = (shared[registry] ??= new Map<string, Upload>())

async function discard(upload: Upload) {
  uploads.delete(upload.id)
  clearTimeout(upload.expiry)
  await upload.setupSnapshot?.close()
  try {
    await rm(upload.directory, { recursive: true, force: true })
  } catch (error) {
    console.error('Could not remove a temporary ARES upload.', error)
  }
}

export function release(upload: Upload) {
  upload.busy = false
  upload.expiresAt = Date.now() + expiresAfter
  upload.expiry = setTimeout(() => void discard(upload), expiresAfter).unref()
}

async function startUpload(
  owner: number,
  names: string[],
  paths?: string[],
  zip?: Zip,
  kind: UploadKind = 'ares',
) {
  const previous = [...uploads.values()].find(
    (upload) =>
      upload.owner === owner &&
      upload.kind === kind &&
      (kind === 'ares' || upload.names[0] === names[0]),
  )
  if (previous?.busy) throw busy()
  if (
    zip &&
    [...uploads.values()].filter(
      (upload) =>
        upload !== previous &&
        upload.kind === kind &&
        upload.zip &&
        (kind === 'ares' || upload.zip.received < upload.zip.size) &&
        !upload.checked,
    ).length >= maxActive
  )
    throw new APIError('Several ZIP files are being uploaded. Try again shortly.', 429)

  const id = randomUUID()
  const root = kind === 'update' ? UPDATE_PHONE_DIR : undefined
  const directory = aresUploadDirectory(id, root)
  const upload: Upload = {
    id,
    owner,
    kind,
    directory,
    names,
    paths,
    zip,
    checked: false,
    busy: true,
    expiresAt: 0,
  }
  uploads.set(id, upload)
  try {
    if (previous) await discard(previous)
    await sweepExpiredAresUploads((candidate) => uploads.has(candidate), root)
    await mkdir(directory, { mode: 0o700 })
    return upload
  } catch (error) {
    await discard(upload)
    throw error
  }
}

export async function startStagedZip(
  owner: number,
  name: unknown,
  size: number,
  lastModified?: number,
  expandedSize?: number,
  kind: UploadKind = 'ares',
) {
  if (kind === 'update') {
    if (
      typeof name !== 'string' ||
      !updatePhoneFile.test(name) ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      (lastModified !== undefined && !Number.isSafeInteger(lastModified))
    )
      throw new APIError('Choose an ARES update file to send.', 400)
    if (size > (name.endsWith('.tar') ? MAX_PHONE_UPDATE_BYTES : 4096))
      throw new APIError('This update file is too large. The limit is 2 GB.', 413)
    const free = await disks.free(UPDATE_PHONE_DIR)
    const reserved = [...uploads.values()].reduce(
      (total, upload) =>
        total +
        (upload.kind === 'update' && upload.zip ? upload.zip.size - upload.zip.received : 0),
      0,
    )
    // Leave room for the updater's backup and its temporary files, even after repeat uploads.
    const needed = size + reserved + 2_000_000_000
    if (free < needed) throw notEnoughSpace(needed - free)
    const upload = await startUpload(
      owner,
      [name],
      undefined,
      { size, received: 0, lastModified },
      kind,
    )
    release(upload)
    return upload.id
  }
  if (
    typeof name !== 'string' ||
    name.length > 255 ||
    !/^[^/\\\x00-\x1f\x7f]+\.zip$/i.test(name) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    (lastModified !== undefined && !Number.isSafeInteger(lastModified)) ||
    (expandedSize !== undefined && (!Number.isSafeInteger(expandedSize) || expandedSize < 0))
  )
    throw new APIError('Choose one ZIP file to upload in parts.', 400)
  if (size > MAX_ARES_ZIP_BYTES) throw new APIError(aresZipTooLarge, 413)
  if (expandedSize !== undefined && expandedSize > MAX_ARES_EXPANDED_BYTES)
    throw new APIError(aresExpandedTooLarge, 413)
  // The ZIP is kept on the temporary disk and its files on the file volume. The browser reads the
  // expanded size from the ZIP's directory. Without it, assume the most the ZIP could expand to.
  // The check repeats this with the expanded size the server reads.
  await assertFreeSpace(
    size,
    expandedSize ?? Math.min(MAX_ARES_EXPANDED_BYTES, size * MAX_DEFLATE_RATIO),
  )
  const upload = await startUpload(owner, [name], undefined, { size, received: 0, lastModified })
  release(upload)
  return upload.id
}

export const uploadById = (id: string) => uploads.get(id)
export const allUploads = () => [...uploads.values()]

export function findUpload(
  owner: number,
  id: unknown,
  checked: boolean,
  kind: UploadKind = 'ares',
) {
  const missing = () => (checked ? new APIError(checkExpired, 409) : new APIError(unavailable, 404))
  const upload = typeof id === 'string' ? uploads.get(id) : undefined
  if (!upload || upload.spent || upload.kind !== kind) throw missing()
  if (upload.owner !== owner) throw new APIError(unavailable, 404)
  if (upload.busy) throw busy()
  if (upload.expiresAt <= Date.now()) {
    void discard(upload)
    throw missing()
  }
  return upload
}

export function lock(upload: Upload) {
  upload.busy = true
  clearTimeout(upload.expiry)
}

export function findStagedZip(owner: number, id: unknown, kind: UploadKind = 'ares') {
  const upload = findUpload(owner, id, false, kind)
  if (!upload.zip || upload.checked) throw new APIError(unavailable, 404)
  return { upload, zip: upload.zip }
}

export function stagedZipStatus(
  owner: number,
  id: unknown,
  file: { name: unknown; size: number; lastModified?: number },
  kind: UploadKind = 'ares',
) {
  // A reopened page has the file but no ID. Only look for a matching transfer owned by this user.
  let matchingId = id
  if (id === null) {
    if (!Number.isSafeInteger(file.lastModified)) return
    matchingId = [...uploads.values()].find(
      (upload) =>
        upload.owner === owner &&
        upload.kind === kind &&
        !upload.checked &&
        upload.names[0] === file.name &&
        upload.zip?.size === file.size &&
        upload.zip.lastModified === file.lastModified,
    )?.id
    if (!matchingId) return
  }
  const { upload, zip } = findStagedZip(owner, matchingId, kind)
  clearTimeout(upload.expiry)
  release(upload)
  return { id: upload.id, name: upload.names[0], size: zip.size, received: zip.received }
}

export async function cancelAresUpload(owner: number, id: unknown) {
  const upload = typeof id === 'string' ? uploads.get(id) : undefined
  if (!upload || upload.owner !== owner || upload.kind !== 'ares')
    throw new APIError(unavailable, 404)
  if (upload.busy) throw busy()
  await discard(upload)
}

export async function discardStagedSetupZip(owner: number) {
  const upload = [...uploads.values()].find(
    (upload) => upload.owner === owner && upload.setupSnapshot && !upload.busy,
  )
  if (upload) await discard(upload)
}

export function filePath(upload: Upload, index: number) {
  return join(upload.directory, String(index))
}

export async function appendStagedPart(
  owner: number,
  id: unknown,
  offset: number,
  part: File,
  kind: UploadKind = 'ares',
) {
  const { upload, zip } = findStagedZip(owner, id, kind)
  if (offset !== zip.received)
    throw new APIError('A ZIP part arrived out of order. Resume the upload.', 409)
  const remaining = zip.size - zip.received
  if (part.size < 1 || part.size !== Math.min(ARES_PART_BYTES, remaining))
    throw new APIError('A ZIP part has the wrong size. Upload the ZIP again.', 400)
  lock(upload)
  try {
    await appendFile(filePath(upload, 0), Buffer.from(await part.arrayBuffer()), { mode: 0o600 })
    if (kind === 'update' && zip.received + part.size === zip.size) {
      // The host can only list a complete file. All three release files are verified again from a
      // private copy before use, including when another upload has replaced a same-name sidecar.
      await rename(filePath(upload, 0), join(UPDATE_PHONE_DIR, upload.names[0]))
    }
    zip.received += part.size
    release(upload)
  } catch (error) {
    await discard(upload)
    throw error
  }
}

async function readUpload(upload: Upload) {
  if (upload.background) throw new APIError('Check these files again.', 409)
  const files = await Promise.all(
    upload.names.map(async (name, index) =>
      Object.assign(await openAsBlob(filePath(upload, index)), { name }),
    ),
  )
  if (upload.zip && files[0].size !== upload.zip.size) throw new APIError(unavailable, 409)
  return readAresUpload(files, upload.paths)
}

export async function checkTemporaryUpload<T>(
  owner: number,
  source: { files: File[]; paths?: string[] } | { stagedZip: string },
  check: (upload: Awaited<ReturnType<typeof readAresUpload>>, id: string) => Promise<T>,
) {
  let upload: Upload
  if ('stagedZip' in source) {
    const staged = findStagedZip(owner, source.stagedZip)
    upload = staged.upload
    if (staged.zip.received !== staged.zip.size)
      throw new APIError('The ZIP upload is incomplete. Wait for all its parts.', 409)
    lock(upload)
  } else {
    upload = await startUpload(
      owner,
      source.files.map(({ name }) => name),
      source.paths,
    )
  }
  try {
    if ('files' in source) {
      for (const [index, file] of source.files.entries()) {
        await writeFile(filePath(upload, index), Buffer.from(await file.arrayBuffer()), {
          mode: 0o600,
        })
      }
    }
    const result = await check(await readUpload(upload), upload.id)
    upload.checked = true
    release(upload)
    return result
  } catch (error) {
    await discard(upload)
    throw error
  }
}

export async function withCheckedUpload(
  owner: number,
  id: string,
  action: 'select' | 'import',
  respond: (read: () => ReturnType<typeof readAresUpload>) => Promise<Response>,
) {
  const upload = findUpload(owner, id, true)
  if (!upload.checked) throw new APIError(unavailable, 409)
  lock(upload)
  let consumed = false
  try {
    const response = await respond(() => readUpload(upload))
    consumed = action === 'import' && response.ok
    return response
  } finally {
    if (consumed) await discard(upload)
    else release(upload)
  }
}

export type SetupZipUpload = {
  source: SetupZipSnapshot['source']
  queue: (ticket: string) => void
}

/** Setup can review a checked single upload or a completed transfer owned by this caller. */
export async function withSetupZip<T>(
  owner: number,
  id: string,
  respond: (zip: SetupZipUpload) => Promise<T>,
) {
  const upload = findUpload(owner, id, true)
  const [name] = upload.names
  const ready = upload.zip ? upload.zip.received === upload.zip.size : upload.checked
  if (!ready || upload.paths || upload.names.length !== 1 || !/\.zip$/i.test(name))
    throw new APIError('Choose one ZIP for school setup.', 400)
  lock(upload)
  const newSnapshot = () => setupZipSnapshot(id, name, filePath(upload, 0))
  const snapshot = (upload.setupSnapshot ??= newSnapshot())
  let ticket: string | undefined
  let queued = false
  try {
    const result = await respond({
      source: snapshot.source,
      queue: (jobTicket) => {
        ticket = jobTicket
        // Keep the original transfer locked for the job. A failed import can then be
        // reviewed again from the same upload after the job closes its verified copy.
        queueSetupSnapshot(ticket, owner, snapshot, async (installed) => {
          if (installed) {
            delete upload.setupSnapshot
            await discard(upload)
          } else {
            upload.setupSnapshot = newSnapshot()
            release(upload)
          }
        })
      },
    })
    queued = ticket !== undefined
    return result
  } finally {
    if (!queued) {
      if (ticket) forgetSetupSnapshot(ticket)
      release(upload)
    }
  }
}
