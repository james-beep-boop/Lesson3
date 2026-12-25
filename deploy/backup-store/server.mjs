import { spawn } from 'node:child_process'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, statfs, utimes, writeFile } from 'node:fs/promises'
import { createServer, request } from 'node:http'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { checkQuota, davPath, enrolment, idPattern, maxUpload, moveDestination, passwordHash, pathInside, Refusal, validLogin } from './protocol.mjs'

process.umask(0o077)
const root = '/data'
const state = join(root, '.state')
const accounts = join(state, 'accounts')
const codes = join(state, 'enrolment-codes')
const removing = join(state, 'removing')
const incoming = join(state, 'incoming')
const adminSocket = '/tmp/backup-store-admin.sock'
const davSocket = '/tmp/backup-store-dav.sock'
const quota = setting('BACKUP_STORE_QUOTA_BYTES', 10_000_000_000)
const diskReserve = setting('BACKUP_STORE_MIN_FREE_BYTES', 5_000_000_000)
const requests = new Map()
const writers = new Set()
const maintenance = new Set()
let reservedBytes = 0

function setting(name, fallback) {
  const value = process.env[name] ?? String(fallback)
  const bytes = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new Error(`${name} must be a positive whole number of bytes.`)
  }
  return bytes
}

async function stat(path) {
  return lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
}

async function syncPath(path) {
  const file = await open(path, 'r')
  try {
    await file.sync()
  } finally {
    await file.close()
  }
}

async function atomicText(path, text) {
  const temporary = join(incoming, randomBytes(16).toString('hex'))
  try {
    await writeFile(temporary, text, { flag: 'wx', flush: true })
    await rename(temporary, path)
    await syncPath(dirname(path))
  } finally {
    await rm(temporary, { force: true })
  }
}

function reply(res, status, body) {
  if (body === undefined) {
    res.writeHead(status).end()
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}

function handler(run) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', 'sandbox')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    try {
      await run(req, res)
    } catch (error) {
      if (res.destroyed) return
      if (res.headersSent) {
        res.destroy()
        return
      }
      res.setHeader('Connection', 'close')
      if (error instanceof Refusal) {
        reply(res, error.status, { error: error.message })
      } else if (error.code === 'ENOSPC' || error.code === 'EDQUOT') {
        reply(res, 507, { error: 'Backup store disk is full. Contact ARES.' })
      } else {
        // Error text from invalid paths or malformed input can contain request data.
        console.error('Backup store request failed', error.code ?? error.name)
        reply(res, 500, { error: 'Backup store request failed. Contact ARES.' })
      }
    }
  }
}

async function body(req, res, maximum) {
  if (Number(req.headers['content-length']) > maximum) throw new Refusal(413, 'Request is too large.')
  if (req.headers.expect) res.writeContinue()
  const pieces = []
  let bytes = 0
  // Preserve the socket long enough to send a 413 when the body has no declared length.
  for await (const piece of req.iterator({ destroyOnReturn: false })) {
    bytes += piece.length
    if (bytes > maximum) throw new Refusal(413, 'Request is too large.')
    pieces.push(piece)
  }
  return Buffer.concat(pieces)
}

async function json(req, res) {
  const content = await body(req, res, 4096)
  try {
    return JSON.parse(content)
  } catch {
    throw new Refusal(400, 'Send a JSON object.')
  }
}

function ignoreVanishedEntry(error) {
  if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
}

async function inspectTree(folder, live = false) {
  const onMissing = live ? ignoreVanishedEntry : undefined
  let bytes = 0
  let lastChange = 0
  const names = await readdir(folder).catch(onMissing)
  for (const name of names ?? []) {
    const path = join(folder, name)
    const entry = await lstat(path).catch(onMissing)
    if (!entry) continue
    if (entry.isDirectory()) {
      const nested = await inspectTree(path, live)
      bytes += nested.bytes
      lastChange = Math.max(lastChange, nested.lastChange)
    } else if (entry.isFile()) {
      bytes += entry.size
      lastChange = Math.max(lastChange, entry.ctimeMs)
    } else {
      throw new Error('Unexpected entry in school folder')
    }
  }
  return { bytes, lastChange }
}

async function diskSpace(bytes, inodes = 1) {
  const free = await statfs(root, { bigint: true })
  if (free.bavail * free.bsize < BigInt(diskReserve) + BigInt(reservedBytes + bytes) ||
      (free.files !== 0n && free.ffree < BigInt(1024 + inodes))) {
    throw new Refusal(507, 'Backup store disk is nearly full. Contact ARES.')
  }
}

async function maintain(id, run, allowActive = false) {
  if (maintenance.has(id) || (!allowActive && requests.has(id))) {
    throw new Refusal(409, 'This school is busy. Try again when its backup requests finish.')
  }
  maintenance.add(id)
  try {
    return await run()
  } finally {
    maintenance.delete(id)
  }
}

const codeHash = code => createHash('sha256').update(code).digest('hex')

async function verifyCode(id, code) {
  const path = pathInside(codes, id)
  const issued = await stat(path)
  if (issued && Date.now() - issued.mtimeMs < 86_400_000) {
    const expected = await readFile(path, 'utf8').catch(ignoreVanishedEntry)
    if (/^[a-f0-9]{64}$/.test(expected ?? '') &&
        timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(codeHash(code), 'hex'))) return
  }
  throw new Refusal(403, 'The one-time code did not match or expired. Ask ARES for a new code.')
}

async function issueCode(value) {
  const id = value?.installationId
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Refusal(400, 'Supply the Installation ID.')
  return maintain(id, async () => {
    if (await stat(pathInside(accounts, id)) || await stat(pathInside(removing, id))) {
      throw new Refusal(409, 'This Installation ID is already enrolled or awaiting removal.')
    }
    await diskSpace(4096)
    const code = randomBytes(32).toString('base64url')
    await atomicText(pathInside(codes, id), codeHash(code))
    return { code }
  })
}

async function enrol(value, code) {
  const school = enrolment(value)
  const id = school.installationId
  // Invalid codes must not take the lock that can temporarily pause this school's WebDAV writes.
  if (code !== undefined) await verifyCode(id, code)
  return maintain(id, async () => {
    const account = pathInside(accounts, id)
    // The operator may have replaced or revoked the code while this request was in flight.
    if (code !== undefined) await verifyCode(id, code)
    if (await stat(account) || await stat(pathInside(removing, id))) {
      throw new Refusal(409, 'This Installation ID is already enrolled or awaiting removal.')
    }
    await diskSpace(4096, 5)
    const schoolFolder = pathInside(root, id)
    if (await stat(schoolFolder)) {
      if ((await readdir(schoolFolder)).length !== 0) {
        throw new Refusal(409, 'This Installation ID already has files. Contact ARES.')
      }
    } else {
      await mkdir(schoolFolder)
      await syncPath(root)
    }
    const temporary = await mkdtemp(join(incoming, 'enrol-'))
    try {
      const username = randomBytes(16).toString('hex')
      const password = randomBytes(32).toString('base64url')
      await writeFile(join(temporary, 'school.json'), JSON.stringify(school), { flush: true })
      await writeFile(join(temporary, 'htpasswd'), `${username}:${await passwordHash(password)}\n`, { flush: true })
      await syncPath(temporary)
      // Publishing the directory commits the school record and login together.
      await rename(temporary, account)
      await syncPath(accounts)
      return { username, password, path: `/dav/${id}/` }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  })
}

async function remove(value) {
  const { installationId: id, schoolCode } = value ?? {}
  if (typeof id !== 'string' || !idPattern.test(id)) throw new Refusal(400, 'Supply the Installation ID.')
  return maintain(id, async () => {
    const active = pathInside(accounts, id)
    const revoked = pathInside(removing, id)
    const pending = await stat(revoked)
    const source = pending ? revoked : active
    if (!await stat(source)) throw new Refusal(404, 'School not found.')
    const school = JSON.parse(await readFile(join(source, 'school.json'), 'utf8'))
    if (schoolCode !== school.schoolCode) throw new Refusal(403, 'School code did not match.')
    const inFlight = [...(requests.get(id) ?? [])]
    for (const request of inFlight) request.res.destroy()
    await Promise.all(inFlight.map(request => request.finished))
    if (!pending) await rename(active, revoked)
    // Make revocation durable before deleting data. Keep the confirmation record if deletion fails.
    await syncPath(removing)
    await syncPath(accounts)
    await rm(pathInside(root, id), { recursive: true, force: true })
    await syncPath(root)
    await rm(pathInside(codes, id), { force: true })
    await syncPath(codes)
    // Remove the marker as one step. A crash during cleanup then leaves only private scratch.
    const garbage = join(incoming, randomBytes(16).toString('hex'))
    await rename(revoked, garbage)
    await syncPath(removing)
    await rm(garbage, { recursive: true, force: true })
  }, true)
}

async function schools() {
  const rows = new Map()
  for (const folder of [accounts, removing]) {
    for (const id of (await readdir(folder)).sort()) {
      const record = join(folder, id)
      const before = await stat(record)
      if (!before) continue
      const school = await readFile(join(record, 'school.json'), 'utf8').catch(ignoreVanishedEntry)
      // WebDAV requests keep running while the report walks the files.
      const { bytes, lastChange } = await inspectTree(join(root, id), true)
      const recorded = await readFile(join(record, 'last-upload'), 'utf8').catch(ignoreVanishedEntry)
      const after = await stat(record)
      // Removal can move the record to the next folder while we read it.
      if (!after || after.ino !== before.ino || after.birthtimeMs !== before.birthtimeMs) continue
      const last = Number(recorded) || lastChange
      rows.set(id, { ...JSON.parse(school), bytes, lastUpload: last ? new Date(last).toISOString() : null, removing: folder === removing })
    }
  }
  return [...rows.values()]
}

async function existingPath(target, missingParentStatus = 409) {
  let path = pathInside(root, target.id)
  let entry = await stat(path)
  if (!entry?.isDirectory()) throw new Refusal(404, 'School folder is unavailable.')
  for (const segment of target.segments) {
    if (!entry?.isDirectory()) throw new Refusal(missingParentStatus, 'The parent folder does not exist.')
    path = pathInside(path, segment)
    entry = await stat(path)
    if (entry && !entry.isFile() && !entry.isDirectory()) throw new Refusal(403, 'Unsupported file type.')
  }
  return { path, entry }
}

async function upload(req, res, id, path, entry) {
  const length = req.headers['content-length']
  const declared = length === undefined ? undefined : Number(length)
  function checkSize(bytes) {
    if (bytes > maxUpload) {
      console.log(JSON.stringify({ event: 'upload-refused', installationId: id, bytes, status: 413 }))
      throw new Refusal(413, 'Upload exceeds 100 MB. Use 90 MB pieces.')
    }
  }
  checkSize(declared ?? 0)
  if (entry?.isDirectory()) throw new Refusal(409, 'A folder already has that name.')
  const { bytes: used } = await inspectTree(pathInside(root, id))
  const previous = entry?.size ?? 0
  checkQuota(used, previous, declared ?? 0, quota)
  // Cloudflared may send a chunked body without a Content-Length.
  const reservation = declared ?? Math.min(maxUpload, quota - used + previous)
  // Reserve bytes before the first await so PUTs for different schools cannot race this check.
  reservedBytes += reservation
  const temporary = join(incoming, randomBytes(16).toString('hex'))
  try {
    await diskSpace(0)
    const mtime = req.headers['x-oc-mtime']
    const hasMtime = /^\d{1,11}$/.test(mtime ?? '')
    let bytes = 0
    const file = await open(temporary, 'wx')
    try {
      if (req.headers.expect) res.writeContinue()
      for await (const piece of req.iterator({ destroyOnReturn: false })) {
        bytes += piece.length
        checkSize(bytes)
        checkQuota(used, previous, bytes, quota)
        await file.writeFile(piece)
      }
      if (!req.complete || (declared !== undefined && bytes !== declared)) {
        throw new Refusal(400, 'Upload was incomplete.')
      }
      if (hasMtime) await utimes(temporary, Number(mtime), Number(mtime))
      await file.sync()
    } finally {
      await file.close()
    }
    // rclone's streaming PUT opens the target before the body arrives. Publish our checked
    // upload with rename so a lost connection cannot replace a usable file with a partial one.
    await rename(temporary, path)
    await syncPath(dirname(path))
    await atomicText(join(pathInside(accounts, id), 'last-upload'), String(Date.now()))
    const status = entry ? 204 : 201
    if (hasMtime) res.setHeader('X-OC-Mtime', 'accepted')
    console.log(JSON.stringify({ event: 'upload', installationId: id, bytes, status }))
    reply(res, status)
  } finally {
    reservedBytes -= reservation
    await rm(temporary, { force: true })
  }
}

async function move(req, res, target, path, entry) {
  const destination = moveDestination(req.headers.destination, req.headers.host, target.id)
  if (!entry) throw new Refusal(404, 'Source file or folder was not found.')
  // rclone can fall back to moving files one by one if a directory destination appears
  // between its check and MOVE. Resume folders must publish as a whole.
  if (/^\.resume-[a-f0-9]{64}$/.test(target.segments[0]) && target.segments.length > 1 &&
      target.segments[0] !== destination.segments[0]) {
    throw new Refusal(403, 'Publish the whole resume folder together.')
  }
  const other = await existingPath(destination)
  if (path === other.path) throw new Refusal(403, 'Source and destination are the same.')
  if (other.entry && (req.headers.overwrite === 'F' || !entry.isFile() || !other.entry.isFile())) {
    throw new Refusal(412, 'The destination already exists.')
  }
  await rename(path, other.path).catch(error => {
    if (error.code === 'EINVAL') throw new Refusal(409, 'Cannot move a folder inside itself.')
    throw error
  })
  await syncPath(dirname(other.path))
  if (dirname(path) !== dirname(other.path)) await syncPath(dirname(path))
  reply(res, other.entry ? 204 : 201)
}

async function proxy(req, res, url, content) {
  if (res.destroyed) return
  const headers = { Host: 'localhost', 'Content-Length': content.length }
  for (const name of ['content-type', 'depth', 'range', 'if-modified-since', 'if-none-match']) {
    if (req.headers[name]) headers[name] = req.headers[name]
  }
  const upstream = await new Promise((resolve, reject) => {
    const call = request({ socketPath: davSocket, method: req.method, path: url, headers }, resolve)
    res.once('close', () => call.destroy())
    call.once('error', reject)
    call.end(content)
  })
  for (const [name, value] of Object.entries(upstream.headers)) {
    if (['connection', 'transfer-encoding', 'keep-alive', 'cache-control'].includes(name)) continue
    res.setHeader(name, value)
  }
  res.writeHead(upstream.statusCode)
  await pipeline(upstream, res)
}

async function webdav(req, res) {
  if (req.method === 'GET' && req.url === '/health') return reply(res, 204)
  if (req.method === 'POST' && req.url === '/enrol') {
    const auth = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')
    if (!auth) throw new Refusal(403, 'A one-time code from ARES is required.')
    // A fixed frame keeps the school host's shell client from having to interpret JSON credentials.
    const { username, password, path } = await enrol(await json(req, res), auth[1])
    return res.writeHead(201, { 'Content-Type': 'text/plain; charset=utf-8' })
      .end(`${username}\t${password}\t${path}`)
  }
  const target = davPath(req.url)
  const id = target.id
  if (maintenance.has(id)) throw new Refusal(503, 'School backup store is busy. Retry shortly.')
  const active = requests.get(id) ?? new Set()
  const { promise: finished, resolve } = Promise.withResolvers()
  const tracked = { res, finished }
  active.add(tracked)
  requests.set(id, active)
  try {
    const login = await readFile(join(pathInside(accounts, id), 'htpasswd'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!await validLogin(req.headers.authorization, login)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="School backups"')
      throw new Refusal(401, 'Backup store login is incorrect.')
    }
    const method = req.method
    if (['OPTIONS', 'GET', 'HEAD', 'PROPFIND'].includes(method)) {
      if (method === 'PROPFIND' && !['0', '1'].includes(req.headers.depth)) {
        throw new Refusal(403, 'Use Depth 0 or 1 to list backups.')
      }
      const content = await body(req, res, method === 'PROPFIND' ? 16_384 : 0)
      await existingPath(target, 404)
      return await proxy(req, res, target.url, content)
    }
    if (!['PUT', 'MOVE', 'DELETE', 'MKCOL'].includes(method)) {
      throw new Refusal(405, 'This WebDAV method is not supported.')
    }
    if (target.segments.length === 0) throw new Refusal(403, 'The school folder cannot be changed.')
    if (writers.has(id)) {
      res.setHeader('Retry-After', '1')
      throw new Refusal(503, 'Another upload or change is in progress for this school. Retry shortly.')
    }
    writers.add(id)
    try {
      const { path, entry } = await existingPath(target)
      if (method === 'PUT') return await upload(req, res, id, path, entry)
      await body(req, res, 0)
      if (method === 'MOVE') return await move(req, res, target, path, entry)
      // Keep every mutation under the same quota and removal coordination. A client
      // disconnect must not leave an upstream write running after account revocation.
      if (method === 'MKCOL') {
        if (entry) throw new Refusal(405, 'A file or folder already has that name.')
        await diskSpace(4096)
        await mkdir(path)
      } else {
        if (!entry) throw new Refusal(404, 'Backup file or folder was not found.')
        await rm(path, { recursive: entry.isDirectory() })
      }
      await syncPath(dirname(path))
      reply(res, method === 'MKCOL' ? 201 : 204)
    } finally {
      writers.delete(id)
    }
  } finally {
    active.delete(tracked)
    if (!active.size) requests.delete(id)
    resolve()
  }
}

async function admin(req, res) {
  if (req.method === 'POST' && req.url === '/enrol') return reply(res, 201, await enrol(await json(req, res)))
  if (req.method === 'POST' && req.url === '/enrolment-code') return reply(res, 201, await issueCode(await json(req, res)))
  if (req.method === 'GET' && req.url === '/schools') return reply(res, 200, await schools())
  if (req.method === 'POST' && req.url === '/remove') {
    await remove(await json(req, res))
    return reply(res, 204)
  }
  throw new Refusal(404, 'Unknown command.')
}

await mkdir(accounts, { recursive: true })
await mkdir(codes, { recursive: true })
await mkdir(removing, { recursive: true })
await rm(incoming, { recursive: true, force: true })
await mkdir(incoming)
const rclone = spawn('rclone', [
  '--config', '/dev/null', 'serve', 'webdav', root, '--addr', `unix://${davSocket}`,
  '--baseurl', '/dav', '--dir-cache-time', '0s', '--disable-zip', '--read-only',
], { stdio: ['ignore', 'ignore', 'inherit'] })
rclone.once('exit', () => process.exit(1))
for (let attempt = 0; !await stat(davSocket); attempt++) {
  if (attempt === 100) throw new Error('rclone WebDAV socket did not start')
  await delay(100)
}

const publicHandler = handler(webdav)
const publicServer = createServer({ requestTimeout: 900_000 }, publicHandler)
publicServer.on('checkContinue', publicHandler)
publicServer.listen(8080, '0.0.0.0')
createServer(handler(admin)).listen(adminSocket)
