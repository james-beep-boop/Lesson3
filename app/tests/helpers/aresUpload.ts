import type { Payload } from 'payload'
import type { UploadChoices, UploadReport } from '../../src/ingest/aresUpload/types'

export const noUploadChoices: UploadChoices = { destinations: {}, replace: [], replaceAll: false }
type SendUpload = (body: FormData) => Promise<Response>

export function aresUploadForm(
  action: 'check' | 'select' | 'import',
  source: File[] | UploadReport,
  choices = noUploadChoices,
  confirmToken?: string,
  password?: string,
) {
  const body = new FormData()
  body.set('action', action)
  body.set('choices', JSON.stringify(choices))
  if (Array.isArray(source)) {
    for (const file of source) body.append('files', file)
  } else {
    body.set('uploadId', source.uploadId!)
    body.set('checkToken', source.checkToken)
  }
  if (confirmToken) body.set('confirmToken', confirmToken)
  if (password !== undefined) body.set('password', password)
  return body
}

export const uploadJson = (name: string, data: unknown) => new File([JSON.stringify(data)], name)

export function aresUploadRequest(base: string, headers?: HeadersInit): SendUpload {
  return (body) =>
    fetch(`${base.replace(/\/$/, '')}/api/ares-upload`, { method: 'POST', headers, body })
}

export async function uploadResponse<T>(response: Response, status = 200): Promise<T> {
  const data = await response.json()
  if (response.status !== status)
    throw new Error(
      `Upload returned ${response.status}, expected ${status}: ${JSON.stringify(data)}`,
    )
  return data as T
}

export async function importCheckedUpload(
  send: SendUpload,
  report: UploadReport,
  choices = noUploadChoices,
  password?: string,
) {
  const { confirmToken } = await uploadResponse<{ confirmToken: string }>(
    await send(aresUploadForm('select', report, choices)),
  )
  return send(aresUploadForm('import', report, choices, confirmToken, password))
}

export async function importAresFixture(
  send: SendUpload,
  files: File[],
  choices = noUploadChoices,
  password?: string,
) {
  const report = await uploadResponse<UploadReport>(
    await send(aresUploadForm('check', files, choices)),
  )
  return uploadResponse<UploadReport>(await importCheckedUpload(send, report, choices, password))
}

/** Review presentation files and choose their fixture plan explicitly, even when titles match. */
export async function checkDeckUpload(
  send: SendUpload,
  files: File[],
  plan: number,
  options: Partial<UploadChoices> = {},
) {
  const initial = await uploadResponse<UploadReport>(await send(aresUploadForm('check', files)))
  const destinations = Object.fromEntries(
    initial.rows.flatMap(({ id, file, kind }) => {
      const lesson =
        (kind === 'lesson-deck' || kind === 'deck-spec') &&
        file.match(/(?:^|\/)L(\d+)\.spec\.json$/i)?.[1]
      return lesson ? [[id, { plan, lesson: Number(lesson) }]] : []
    }),
  )
  const choices = { ...noUploadChoices, destinations, ...options }
  const response = await send(aresUploadForm('check', files, choices))
  return { response, choices }
}

export async function importDeckFixture(
  send: SendUpload,
  files: File[],
  plan: number,
  options: Partial<UploadChoices> = {},
  password?: string,
) {
  const { response, choices } = await checkDeckUpload(send, files, plan, options)
  const report = await uploadResponse<UploadReport>(response)
  return uploadResponse<UploadReport>(await importCheckedUpload(send, report, choices, password))
}

export async function fixtureDeck(payload: Payload, plan: number, lesson: number) {
  const result = await payload.find({
    collection: 'decks',
    where: { lessonPlan: { equals: plan }, lessonNumber: { equals: lesson } },
    depth: 0,
    limit: 1,
  })
  const deck = result.docs[0]
  if (!deck) throw new Error(`No fixture presentation for plan ${plan}, lesson ${lesson}.`)
  return deck
}
