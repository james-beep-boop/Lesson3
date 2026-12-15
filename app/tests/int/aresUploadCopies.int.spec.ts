import { access, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { uploadAresFilesEndpoint } from '../../src/endpoints/uploadAresFiles'
import type { UploadReport } from '../../src/ingest/aresUpload/types'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

let fx: RoleFixture
beforeAll(async () => {
  fx = await setupRoleFixture()
}, 120_000)
afterAll(async () => {
  await fx?.teardown()
})

const directory = (id: string) => join(tmpdir(), `lesson3-ares-upload-${id}`)

async function call(action: string, values: Record<string, string | File> = {}) {
  const form = new FormData()
  form.set('action', action)
  for (const [key, value] of Object.entries(values)) form.set(key, value)
  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  req.formData = async () => form
  return uploadAresFilesEndpoint.handler(req)
}

function fileFor(id: string) {
  return new File(
    [
      JSON.stringify({
        ...planFixture,
        META: {
          ...planFixture.META,
          subject: fx.subject.name,
          grade: fx.subjectGrade.grade,
          substrand_id: id,
          titleDoc: `${MARK}${id}`,
        },
      }),
    ],
    'plan.json',
  )
}

async function check(source: Record<string, string | File>) {
  const response = await call('check', source)
  const data: UploadReport = await response.json()
  expect(response.status, JSON.stringify(data)).toBe(200)
  expect(data.uploadId).toBeTruthy()
  return { uploadId: data.uploadId!, checkToken: data.checkToken }
}

it('keeps Mac system files out of the ZIP report without changing its real rows', async () => {
  const plan = await fileFor('99.macSystemJunk').text()
  const cleanZip = await new JSZip().file('plan.json', plan).generateAsync({ type: 'arraybuffer' })
  const withJunkZip = await new JSZip()
    .file('plan.json', plan)
    .file('._plan.json', 'AppleDouble metadata')
    .file('__MACOSX/._plan.json', 'AppleDouble metadata')
    .file('.DS_Store', 'Finder metadata')
    .generateAsync({ type: 'arraybuffer' })
  let cleanUploadId: string | undefined
  let junkUploadId: string | undefined
  try {
    const cleanResponse = await call('check', {
      files: new File([cleanZip], 'grade.zip'),
    })
    const clean: UploadReport = await cleanResponse.json()
    cleanUploadId = clean.uploadId
    expect(cleanResponse.status).toBe(200)

    // Starting a new check replaces this owner's previous temporary upload.
    if (cleanUploadId) await call('cancel', { uploadId: cleanUploadId })
    cleanUploadId = undefined

    const junkResponse = await call('check', {
      files: new File([withJunkZip], 'grade.zip'),
    })
    const withJunk: UploadReport = await junkResponse.json()
    junkUploadId = withJunk.uploadId
    expect(junkResponse.status).toBe(200)
    expect(withJunk.rows).toEqual(clean.rows)
    expect(withJunk.rows.some(({ file }) => /(?:^|\/)\._|__MACOSX|\.DS_Store/i.test(file))).toBe(
      false,
    )
    expect(clean.systemJunkSkipped).toBeUndefined()
    expect(withJunk.systemJunkSkipped).toBe(3)
  } finally {
    if (cleanUploadId) await call('cancel', { uploadId: cleanUploadId })
    if (junkUploadId) await call('cancel', { uploadId: junkUploadId })
  }
})

it.each(['direct', 'staged'])(
  'removes a %s copy when a new check starts, on cancel and after import',
  async (mode) => {
    const file = fileFor(`99.${mode}Copy`)
    const checkFiles = async () => {
      if (mode === 'direct') return check({ files: file })
      const zip = await new JSZip()
        .file(file.name, await file.text())
        .generateAsync({ type: 'arraybuffer' })
      const start = await call('start-zip', { name: 'plans.zip', size: String(zip.byteLength) })
      const { id } = await start.json()
      const part = await call('zip-part', {
        stagedZip: id,
        offset: '0',
        part: new File([zip], 'part'),
      })
      expect(part.status).toBe(204)
      return check({ stagedZip: id })
    }

    const first = await checkFiles()
    await expect(access(directory(first.uploadId))).resolves.toBeUndefined()
    const second = await checkFiles()
    await expect(access(directory(first.uploadId))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(directory(second.uploadId))).resolves.toBeUndefined()
    expect((await call('cancel', { uploadId: second.uploadId })).status).toBe(204)
    await expect(access(directory(second.uploadId))).rejects.toMatchObject({ code: 'ENOENT' })

    const last = await checkFiles()
    const { confirmToken } = await (await call('select', last)).json()
    await expect(access(directory(last.uploadId))).resolves.toBeUndefined()
    const receipt = await call('import', { ...last, confirmToken })
    expect(receipt.ok).toBe(true)
    expect((await receipt.json()).imported).toEqual(['1'])
    await expect(access(directory(last.uploadId))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it('refuses changed bytes on disk and removes the copy after an hour without activity', async () => {
  const checked = await check({ files: fileFor('99.expiringCopy') })
  const { confirmToken } = await (await call('select', checked)).json()
  const path = join(directory(checked.uploadId), '0')
  const bytes = await readFile(path)
  await writeFile(path, Buffer.concat([bytes, Buffer.from('\n')]))
  await expect(call('import', { ...checked, confirmToken })).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('Check the files again'),
  })
  await writeFile(path, bytes)

  const minute = 60_000
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now')
  try {
    clock.mockReturnValue(now + 59 * minute)
    expect((await call('select', checked)).ok).toBe(true)
    clock.mockReturnValue(now + 61 * minute)
    expect((await call('select', checked)).ok).toBe(true)
    clock.mockReturnValue(now + 122 * minute)
    await expect(call('import', { ...checked, confirmToken })).rejects.toMatchObject({
      status: 409,
      message: 'These files were checked more than an hour ago. Check them again.',
    })
  } finally {
    clock.mockRestore()
  }
  await vi.waitFor(async () => {
    await expect(access(directory(checked.uploadId))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
