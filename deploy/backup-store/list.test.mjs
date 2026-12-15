// Run by scripts/test-backup-store.sh against its disposable, enrolled store.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const [lakeUrl, lakeAuth, hillUrl, hillAuth] = process.argv.slice(2)
const list = fileURLToPath(new URL('../../scripts/backup-store-list.sh', import.meta.url))
const run = promisify(execFile)

async function listDuring(method, url, auth, body, status, headers = {}) {
  const call = request(url, {
    method, auth, signal: AbortSignal.timeout(30_000),
    headers: { ...headers, Expect: '100-continue', 'Content-Length': Buffer.byteLength(body) },
  })
  const response = once(call, 'response').then(async ([res]) => {
    for await (const _ of res) {
      // Drain the response before leaving the test.
    }
    return res.statusCode
  })
  try {
    const ready = once(call, 'continue')
    call.flushHeaders()
    // The server has admitted and is tracking the request. Keep its body paused until list exits.
    await Promise.race([ready, response.then(code => {
      assert.fail(`${method} returned HTTP ${code} before list could run`)
    })])
    const { stdout } = await run(list, { timeout: 15_000 })
    assert.match(stdout, /Lake School\tARES-S0131\t20[^\n]+\t4\tenrolled\n/)
    assert.match(stdout, /Hill School\tARES-S0132\t20[^\n]+\t4\tenrolled\n/)
    call.end(body)
    assert.equal(await response, status, `${method} failed after listing the store`)
  } finally {
    call.destroy()
  }
}

await listDuring('PUT', lakeUrl + 'lake.age', lakeAuth, 'lake', 204)
await listDuring('PROPFIND', hillUrl, hillAuth, '<propfind xmlns="DAV:"><allprop/></propfind>', 207,
  { Depth: '1', 'Content-Type': 'application/xml' })
