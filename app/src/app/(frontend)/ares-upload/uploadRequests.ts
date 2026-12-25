import type { UploadChoices, UploadReport } from '@/ingest/aresUpload/types'
import { postAresUpload as post, zipPercent } from '@/lib/client/resumableZip/sendZip'
import { passwordFailureMessage, responseErrorMessage } from '@/lib/wireError'

export async function send(
  {
    report,
    files,
    paths,
    onStale,
    onProgress,
  }: {
    report?: UploadReport
    files: File[]
    paths?: string[]
    onStale: () => void
    /** Gets the percentage of the files sent so far, for a check that sends them. */
    onProgress?: (percent: number) => void
  },
  action: 'check' | 'select' | 'import',
  options: UploadChoices,
  token?: string,
  password?: string,
) {
  const form = new FormData()
  form.set('action', action)
  form.set('choices', JSON.stringify(options))
  if (action !== 'check' && report) {
    if (report.uploadId) form.set('uploadId', report.uploadId)
    // Without an answer to Replace or Add, the server checks as for Add.
    const checked = report.planUpdateCheckTokens?.[options.planUpdate ?? 'add-version']
    form.set('checkToken', checked ?? report.checkToken)
  }
  if (token) form.set('confirmToken', token)
  if (action === 'import' && password !== undefined) form.set('password', password)
  if (action === 'check') {
    for (const file of files) form.append('files', file)
    if (paths) form.set('paths', JSON.stringify(paths))
  }
  const response = await (action === 'check' && onProgress
    ? postWithProgress(form, onProgress)
    : post(form))
  const result = await response.json().catch(() => undefined)
  // A ZIP on the server stays there, so it can be checked again without sending it again.
  if (action !== 'check' && response.status === 409 && !report?.background) {
    onStale()
  }
  if (!result || (!response.ok && !(action === 'check' && result.rows))) {
    throw new Error(
      // The import step asks for the password, so a wrong one is named as such.
      passwordFailureMessage(
        response.status,
        result,
        "Couldn't check or import the files. Please try again.",
      ),
    )
  }
  return result as UploadReport
}

// Gap: fetch can't say how much of a request body has gone, so files sent in one request go by
// XMLHttpRequest, whose upload events give the percentage shown while they are sent (#983).
function postWithProgress(form: FormData, onProgress: (percent: number) => void) {
  return new Promise<Response>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', '/api/ares-upload')
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(zipPercent(event.loaded, event.total))
    }
    request.upload.onload = () => onProgress(100)
    // A reply means every byte arrived, even where the browser sent no final upload event.
    request.onload = () => {
      onProgress(100)
      resolve(new Response(request.responseText || null, { status: request.status }))
    }
    // As fetch does when the connection drops.
    request.onerror = () => reject(new TypeError('Failed to fetch'))
    request.send(form)
  })
}

export async function postBackgroundCheck(
  next: UploadChoices,
  stagedZip?: string,
  recheck?: string,
) {
  const form = new FormData()
  form.set('action', 'check')
  form.set('background', '1')
  form.set('choices', JSON.stringify(next))
  if (stagedZip) form.set('stagedZip', stagedZip)
  else form.set('uploadId', recheck!)
  const response = await post(form)
  if (response.status !== 202)
    throw new Error(
      await responseErrorMessage(response, "Couldn't check the files. Please try again."),
    )
  return response
}

export function pendingTaxonomy(result: UploadReport) {
  return result.missing
    .filter((item) => !item.similarTo.length)
    .map(({ subject, grade }) => ({ subject, grade }))
}
