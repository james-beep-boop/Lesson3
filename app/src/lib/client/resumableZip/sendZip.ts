import type { BackgroundStatus } from '@/ingest/aresUpload/backgroundJobs'
import {
  ARES_PART_BYTES,
  aresExpandedTooLarge,
  aresZipTooLarge,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_ZIP_BYTES,
} from '@/ingest/aresUpload/limits'
import { MAX_PHONE_UPDATE_BYTES } from '@/lib/updateProtocol'
import { responseErrorMessage } from '@/lib/wireError'
import { zipExpandedBytes } from './zipExpandedBytes'

export type { BackgroundStatus }

const partRetryDelays = [0, 2_000, 5_000, 10_000]

export type ZipProgress = { id: string; received: number }

export function zipPercent(received: number, size: number) {
  return Math.floor((received / size) * 100)
}

type TransferKind = 'ares' | 'update'

export function postAresUpload(form: FormData, kind: TransferKind = 'ares') {
  const endpoint = kind === 'update' ? '/api/update-control/upload' : '/api/ares-upload'
  return fetch(endpoint, { method: 'POST', body: form })
}

export function zipAction(action: string, id?: string) {
  const form = new FormData()
  form.set('action', action)
  if (id) form.set('stagedZip', id)
  return form
}

function zipFileAction(action: 'start-zip' | 'zip-status', file: File) {
  const form = zipAction(action)
  form.set('name', file.name)
  form.set('size', String(file.size))
  form.set('lastModified', String(file.lastModified))
  return form
}

export async function requireZipResponse(response: Response) {
  if (!response.ok) {
    throw new Error(
      await responseErrorMessage(response, "Couldn't send the ZIP file. Please try again."),
    )
  }
}

export async function findAresZip(
  file: File,
  kind: TransferKind = 'ares',
): Promise<ZipProgress | undefined> {
  const response = await postAresUpload(zipFileAction('zip-status', file), kind)
  if (response.status === 204 || response.status === 404) return
  await requireZipResponse(response)
  return response.json() as Promise<ZipProgress>
}

async function sendZipPart(file: File, id: string, offset: number, kind: TransferKind) {
  const end = Math.min(offset + ARES_PART_BYTES, file.size)
  const part = zipAction('zip-part', id)
  part.set('offset', String(offset))
  part.set('part', file.slice(offset, end))
  for (const delay of partRetryDelays) {
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay))
    const response = await postAresUpload(part, kind).catch(() => undefined)
    if (response?.ok) return end
    if (response && [401, 403, 404].includes(response.status)) await requireZipResponse(response)
    if (response?.status === 409) {
      // The write may have finished even if the browser lost its reply.
      const status = await postAresUpload(zipAction('zip-status', id), kind).catch(() => undefined)
      if (status?.ok) {
        const { received } = (await status.json()) as ZipProgress
        if (received >= end) return received
      }
    }
  }
}

export async function stageAresZip(
  file: File,
  progress: (percent: number) => void,
  resume?: ZipProgress,
  kind: TransferKind = 'ares',
): Promise<ZipProgress & { paused: boolean }> {
  if (kind === 'update' && file.size > MAX_PHONE_UPDATE_BYTES)
    throw new Error('This update file is larger than 2 GB.')
  if (file.size > MAX_ARES_ZIP_BYTES) throw new Error(aresZipTooLarge)
  const showProgress = (received: number) => progress(zipPercent(received, file.size))
  showProgress(resume?.received ?? 0)
  let id: string
  let offset = 0
  if (resume) {
    const status = await postAresUpload(zipAction('zip-status', resume.id), kind).catch(
      () => undefined,
    )
    if (!status || status.status === 409 || status.status >= 500) return { ...resume, paused: true }
    await requireZipResponse(status)
    const current = (await status.json()) as ZipProgress
    id = current.id
    offset = current.received
    showProgress(offset)
  } else {
    // Refuse what can't fit before sending any part.
    const expanded = kind === 'ares' ? await zipExpandedBytes(file) : undefined
    if (expanded !== undefined && expanded > MAX_ARES_EXPANDED_BYTES)
      throw new Error(aresExpandedTooLarge)
    const form = zipFileAction('start-zip', file)
    if (expanded !== undefined) form.set('expandedSize', String(expanded))
    const start = await postAresUpload(form, kind)
    await requireZipResponse(start)
    const started = (await start.json()) as { id: string }
    id = started.id
  }
  while (offset < file.size) {
    const received = await sendZipPart(file, id, offset, kind)
    if (received === undefined) return { id, received: offset, paused: true }
    offset = received
    showProgress(offset)
  }
  return { id, received: offset, paused: false }
}

/** The caller's ZIP checked or imported in the background: the given one, or the latest. */
export async function backgroundUploadStatus(uploadId?: string) {
  const query = uploadId ? `?uploadId=${encodeURIComponent(uploadId)}` : ''
  const response = await fetch(`/api/ares-upload${query}`, { cache: 'no-store' })
  if (response.status === 204) return
  if (!response.ok)
    throw new Error(
      await responseErrorMessage(response, "Couldn't find this upload. Check the files again."),
    )
  return (await response.json()) as BackgroundStatus
}

const pollMs = 2_000

/** Waits for the background job. A dropped connection only delays the next look. */
export async function waitForBackgroundUpload(
  uploadId: string,
  progress: (status: BackgroundStatus) => void,
  stopped: () => boolean,
) {
  for (;;) {
    const status = await backgroundUploadStatus(uploadId).catch((error: unknown) => {
      if (error instanceof TypeError) return null
      throw error
    })
    if (stopped()) return
    if (status === undefined)
      throw new Error('This ZIP upload is no longer available. Check the files again.')
    if (status) {
      progress(status)
      if (status.state === 'done' || status.state === 'failed') return status
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}

export function backgroundProgress(status: BackgroundStatus) {
  if (status.state === 'queued')
    return status.waiting ? 'Waiting for another upload to finish…' : 'Starting…'
  const count = `${status.done.toLocaleString('en')} of ${status.total.toLocaleString('en')} ${status.counting}`
  if (status.phase === 'reading') return `Reading the ZIP… ${count}`
  return `${status.phase === 'checking' ? 'Checking' : 'Importing'}… ${count}`
}
