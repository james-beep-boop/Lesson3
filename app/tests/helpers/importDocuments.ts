import type { Payload } from 'payload'

import type { UploadReport } from '../../src/ingest/aresUpload/types'
import { url } from './httpWire'

/** Import through the running app so download and Recently deleted use the app's stored bytes. */
export async function importDocuments(
  payload: Payload,
  token: string,
  files: File[],
  title: string,
) {
  const send = async (body: FormData) => {
    const response = await fetch(url('/api/ares-upload'), {
      method: 'POST',
      headers: { Authorization: `JWT ${token}` },
      body,
    })
    if (!response.ok)
      throw new Error(`Upload failed (${response.status}): ${await response.text()}`)
    return response.json()
  }
  const check = new FormData()
  check.set('action', 'check')
  for (const file of files) check.append('files', file)
  const report: UploadReport = await send(check)
  if (!report.rows.some((row) => row.kind === 'supporting-file' && row.status === 'new'))
    throw new Error(`No new document in upload: ${JSON.stringify(report.rows)}`)
  if (!report.uploadId) throw new Error('Upload check returned no upload ID.')
  const select = new FormData()
  select.set('action', 'select')
  select.set('uploadId', report.uploadId)
  select.set('checkToken', report.checkToken)
  const { confirmToken } = await send(select)
  select.set('action', 'import')
  select.set('confirmToken', confirmToken)
  const receipt: UploadReport = await send(select)
  if (receipt.imported?.length !== 1)
    throw new Error(`Expected one document to be imported: ${JSON.stringify(receipt.rows)}`)
  const {
    docs: [document],
  } = await payload.find({
    collection: 'supporting-files',
    where: { title: { equals: title } },
    sort: ['-createdAt', '-id'],
    depth: 0,
    limit: 1,
  })
  if (!document) throw new Error(`Missing imported document: ${title}`)
  return document
}
