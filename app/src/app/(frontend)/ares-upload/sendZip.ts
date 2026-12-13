import { ARES_PART_BYTES, aresZipTooLarge, MAX_ARES_ZIP_BYTES } from '@/ingest/aresUpload/limits'
import { responseErrorMessage } from '@/lib/wireError'

export function postAresUpload(form: FormData) {
  return fetch('/api/ares-upload', { method: 'POST', body: form })
}

export function zipAction(action: string, id?: string) {
  const form = new FormData()
  form.set('action', action)
  if (id) form.set('stagedZip', id)
  return form
}

async function requireZipResponse(response: Response) {
  if (!response.ok) {
    throw new Error(
      await responseErrorMessage(response, "Couldn't send the ZIP file. Please try again."),
    )
  }
}

export async function stageAresZip(file: File, progress: (percent: number) => void) {
  if (file.size > MAX_ARES_ZIP_BYTES) throw new Error(aresZipTooLarge)
  const start = zipAction('start-zip')
  start.set('name', file.name)
  start.set('size', String(file.size))
  const started = await postAresUpload(start)
  await requireZipResponse(started)
  const { id } = (await started.json()) as { id: string }
  try {
    for (let offset = 0; offset < file.size; offset += ARES_PART_BYTES) {
      const end = Math.min(offset + ARES_PART_BYTES, file.size)
      const part = zipAction('zip-part', id)
      part.set('offset', String(offset))
      part.set('part', file.slice(offset, end))
      await requireZipResponse(await postAresUpload(part))
      progress(Math.floor((end / file.size) * 100))
    }
    return id
  } catch (error) {
    void postAresUpload(zipAction('cancel-zip', id)).catch(() => {})
    throw error
  }
}
