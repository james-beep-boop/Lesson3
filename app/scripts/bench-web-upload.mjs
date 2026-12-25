// Web upload benchmark step, run inside the benchmark's app container by scripts/bench-full-grade.sh.
// It sets up the first Site administrator, sends BENCH_ZIP in parts as the browser does, approves the
// subjects and grades the files need, checks and imports every file in the background, then prints
// the session cookie and the timings as JSON.
import { openAsBlob } from 'node:fs'

const base = 'http://127.0.0.1:3000'
const { BENCH_ZIP: zipPath, BENCH_PASSWORD: password } = process.env
if (!zipPath || !password) throw new Error('Set BENCH_ZIP and BENCH_PASSWORD')
// The size of every part but the last. This matches ARES_PART_BYTES in src/ingest/aresUpload/limits.ts.
const partBytes = 8 * 1024 * 1024

const registered = await fetch(`${base}/api/users/first-register`, {
  method: 'POST',
  signal: AbortSignal.timeout(30_000),
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    schoolName: 'Benchmark School',
    aresSchoolCode: 'ARES-S0000',
    // Offline school setup (issue 897): the benchmark server has no internet.
    onlineSchool: false,
    name: 'Benchmark Site Administrator',
    email: 'benchmark@local.test',
    password,
    passwordAgain: password,
  }),
})
if (!registered.ok) throw new Error('Site administrator setup returned HTTP ' + registered.status)
const { user } = await registered.json()
const cookie = registered.headers.get('set-cookie')?.split(';')[0]
if (!user?.roles?.includes('siteAdmin') || !cookie)
  throw new Error('Site administrator setup failed')

async function call(fields, expected) {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  const response = await fetch(`${base}/api/ares-upload`, {
    method: 'POST',
    headers: { cookie },
    body: form,
    signal: AbortSignal.timeout(300_000),
  })
  const text = await response.text()
  if (response.status !== expected)
    throw new Error(`${fields.action} returned HTTP ${response.status}: ${text.slice(0, 500)}`)
  return text ? JSON.parse(text) : undefined
}

async function finished(uploadId) {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    const response = await fetch(
      `${base}/api/ares-upload?uploadId=${encodeURIComponent(uploadId)}`,
      {
        headers: { cookie },
        signal: AbortSignal.timeout(30_000),
      },
    )
    if (!response.ok) throw new Error('Upload status returned HTTP ' + response.status)
    const status = await response.json()
    if (status.state === 'failed') throw new Error('The background job failed: ' + status.error)
    if (status.state === 'done') {
      if (status.report?.error) throw new Error(status.report.error)
      return status.report
    }
  }
}

const zip = await openAsBlob(zipPath)
const start = performance.now()
const { id } = await call({ action: 'start-zip', name: 'grade.zip', size: String(zip.size) }, 200)
for (let offset = 0; offset < zip.size; offset += partBytes) {
  const part = zip.slice(offset, offset + partBytes)
  await call({ action: 'zip-part', stagedZip: id, offset: String(offset), part }, 204)
}
const uploaded = performance.now()
// The browser's choices. A fresh database has none of the grade's subjects and grades, so the first
// check reports them as missing. Like the browser, the benchmark approves them with a second check.
// The check, the select and the import must send the same choices.
const choicesFor = (taxonomy) =>
  JSON.stringify({
    destinations: {},
    replace: [],
    replaceAll: false,
    ...(taxonomy ? { taxonomy } : {}),
  })
let choices = choicesFor()
await call({ action: 'check', background: '1', stagedZip: id, choices }, 202)
let report = await finished(id)
if (report.missing?.length) {
  choices = choicesFor(report.missing.map(({ subject, grade }) => ({ subject, grade })))
  await call({ action: 'check', background: '1', uploadId: id, choices }, 202)
  report = await finished(id)
}
const refused = report.rows.filter(({ status }) => status !== 'new')
if (refused.length)
  throw new Error(`${refused.length} files are not new, such as ${refused[0].file}`)
if (!report.taxonomyDecided) throw new Error('Some subjects or grades still need approval')
const checked = performance.now()
const signed = { uploadId: id, checkToken: report.checkToken, choices }
const { confirmToken } = await call({ action: 'select', ...signed }, 200)
await call({ action: 'import', ...signed, confirmToken }, 202)
const receipt = await finished(id)
if (receipt.imported?.length !== report.rows.length)
  throw new Error(`Imported ${receipt.imported?.length ?? 0} of ${report.rows.length} files`)
const done = performance.now()
console.log(
  JSON.stringify({
    cookie,
    files: report.rows.length,
    uploadMs: Math.round(uploaded - start),
    checkMs: Math.round(checked - uploaded),
    importMs: Math.round(done - checked),
    totalMs: Math.round(done - start),
  }),
)
