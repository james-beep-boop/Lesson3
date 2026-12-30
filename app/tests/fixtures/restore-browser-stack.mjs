// Run only by test-restore-db-stack.sh, on its private Compose network.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

const [archive] = process.argv.slice(2)
const path = 'out/ops/backup-jobs.sock'
const journalPath = 'out/ops/restore-journal.json'
const receiptPath = 'out/ops/restore-browser-job.json'
const media = `${process.cwd()}/recovery-media`
const mount = `${media}/SCHOOL USB`
const usb = `${mount}/lesson3-backups`
const replacementDisk = `${process.cwd()}/replacement-disk`
const recoveryKeyPath = `${usb}/school-recovery-key.age`
const mountTools = `${process.cwd()}/probe-recovery-mounts.sh`
const password = randomBytes(16).toString('hex')
const replacementInstallation = 'a43b4198-12bd-4e91-a049-76bbce801234'
const setupReceipt = 'out/ops/backup-setup.json'
let replacementRecipient = ''
let interruptNext = false
let completedHostJobs = 0

// The first backup uses the probe identity. Put its password-locked key beside the USB copy,
// in the same format as school setup. The password travels only over pipes and a PTY.
async function createRecoveryKey(target, identity) {
  await new Promise((resolve, reject) => {
    const age = spawn('script', [
      '-q',
      '-e',
      '--echo',
      'never',
      '-c',
      `age -p -a -o "${target}" ${identity}`,
      '/dev/null',
    ])
    const timer = setTimeout(() => age.kill(), 15_000)
    let output = ''
    age.stdout.on('data', (chunk) => {
      output += chunk.toString()
      for (;;) {
        const prompt = /(?:Enter|Confirm) passphrase[^:\n]*:/.exec(output)
        if (!prompt) break
        output = output.slice(prompt.index + prompt[0].length)
        age.stdin.write(password + '\n')
      }
    })
    age.stderr.resume()
    age.on('error', reject)
    age.stdin.on('error', reject)
    age.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error('Could not create the locked test key'))
    })
  })
  const keyFile = lstatSync(target)
  assert(keyFile.isFile() && keyFile.size <= 8192, 'The restore probe needs a bounded key file')
  const lockedKey = readFileSync(target, 'utf8')
  assert(
    lockedKey.startsWith('-----BEGIN AGE ENCRYPTED FILE-----\n') &&
      lockedKey.endsWith('\n-----END AGE ENCRYPTED FILE-----\n'),
    'The restore probe did not create a complete armored recovery key',
  )
}
mkdirSync(`${usb}/daily`, { recursive: true })
mkdirSync(replacementDisk)
cpSync('disk-backups/files', `${usb}/files`, { recursive: true })
const originalInstallation = readFileSync('disk-backups/.lesson3-installation', 'utf8').trim()
writeFileSync(`${usb}/.lesson3-installation`, originalInstallation + '\n')
writeFileSync(`${usb}/.lesson3-backup-volume`, '')
// Only simulate USB mount discovery. The archive, password, app and database swap are real.
writeFileSync(
  mountTools,
  `findmnt() {
  case "$*" in
    "-M $PROBE_USB_MOUNT -rn -o MAJ:MIN,SOURCE,ID,UUID") echo '8:211 /dev/sdprobe 931 ABCD-0931' ;;
    "-T $PROBE_USB_MOUNT/lesson3-backups -rn -o ID") echo 931 ;;
    *) command findmnt "$@" ;;
  esac
}
lsblk() {
  if [[ "\${@: -1}" == /dev/sdprobe ]]; then echo 'disk usb 351'; else command lsblk "$@"; fi
}
`,
)
await createRecoveryKey(recoveryKeyPath, 'keys/identity')

// Stand in for systemd socket activation. The endpoint, host dispatcher, age, Postgres, migrations
// and app restart are real. Like the host service, the child outlives a disconnected app socket.
const server = createServer({ allowHalfOpen: true }, (socket) => {
  const interrupt = interruptNext ? { RESTORE_TEST_INTERRUPT_AFTER: 'approved' } : {}
  interruptNext = false
  const child = spawn('bash', ['scripts/school/backup-job.sh'], {
    env: {
      ...process.env,
      ...interrupt,
      BASH_ENV: mountTools,
      PROBE_USB_MOUNT: mount,
      BACKUP_MEDIA_DIR: media,
      BACKUP_DISK_DIR: replacementDisk,
      BACKUP_RCLONE_REMOTE: '',
      BACKUP_AGE_RECIPIENT_SCHOOL: replacementRecipient,
      RESTORE_APP_WAIT_SECONDS: '240',
      RESTORE_APP_POLL_SECONDS: '1',
    },
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  socket.on('error', () => socket.destroy())
  child.stdin.on('error', () => {})
  socket.pipe(child.stdin)
  child.stdout.on('data', (chunk) => {
    if (!socket.destroyed) socket.write(chunk)
  })
  child.on('close', () => {
    completedHostJobs++
    socket.end()
  })
})
await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(path, () => {
    chmodSync(path, 0o666)
    resolve()
  })
})

const api = 'http://app:3000/api'
const fetchApi = (route, options) =>
  fetch(api + route, { ...options, signal: AbortSignal.timeout(8_000) })
const jsonPost = (body, headers) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
})
const eventually = async (description, read) => {
  for (let tries = 0; tries < 300; tries++) {
    const result = await read()
    if (result) return result
    await delay(1000)
  }
  throw new Error(description)
}
const readRecord = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)
const journal = () => readRecord(journalPath)
const sql = (query, database) =>
  execFileSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'lesson3', '-d', database, '-tAc', query],
    { encoding: 'utf8' },
  ).trim()
const plans = () => sql('SELECT count(*) FROM lesson_plans', 'lesson3')
const kept = (name) => sql(`SELECT count(*) FROM pg_database WHERE datname = '${name}'`, 'postgres')
const discard = () =>
  execFileSync('bash', ['scripts/restore-db.sh', '--discard-previous', '--older-than', '30d'])
const expire = (file = journalPath) => {
  // Simulate the deadline passing without changing the host or database clock.
  const raw = readFileSync(file, 'utf8')
  const past = new Date(Date.now() - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const edited = raw.replace(/("undoUntil": ")[^"]+"/, `$1${past}"`)
  assert.notEqual(edited, raw)
  writeFileSync(file, edited)
}
const backupAccount = 'probe-admin@restore.test'
const replacementAccount = 'replacement-admin@restore.test'
async function login(email) {
  return eventually('The app did not let the probe administrator sign in', async () => {
    const response = await fetchApi(
      '/users/login',
      jsonPost({
        email,
        password: 'probe-only-1234',
      }),
    ).catch(() => null)
    if (response?.ok) return (await response.json()).token
  })
}
let token
const headers = () => ({ Authorization: `JWT ${token}` })
const run = (body) => fetchApi('/backup-control/run', jsonPost(body, headers()))
async function mutate(body, expected = 'restore-finished', account = backupAccount) {
  const completedBefore = completedHostJobs
  const response = await run(body)
  assert.equal(response.status, 202, body.job)
  const { id } = await response.json()
  assert.match(id, /^[0-9a-f]{32}$/)
  await eventually(
    `Host dispatcher did not exit for ${body.job}`,
    () => completedHostJobs > completedBefore,
  )
  const receipt = readRecord(receiptPath)
  assert.equal(receipt?.id, id, `Host dispatcher exited without writing a receipt for ${body.job}`)
  assert.equal(receipt.result, expected, body.job)
  assert.equal(Buffer.from(receipt.actorHex, 'hex').toString(), 'Probe admin')
  token = await login(account)
  await eventually('The Backups page did not receive the host result', async () => {
    const recent = await fetchApi('/backup-control/recent', { headers: headers() })
    assert.equal(recent.status, 200)
    const raw = await recent.text()
    assert(!raw.includes(password), 'the API exposed the backup password')
    const data = JSON.parse(raw)
    return !data.active && data.restore.receipt?.id === id
  })
  return id
}

// Use the real backup with a fixed timestamp whose UTC and Kenya dates differ.
const browserArchive = 'lesson3-20261031T220000Z-browser-probe.dump.age'
const browserArchivePath = `${usb}/daily/${browserArchive}`
linkSync('disk-backups/daily/' + archive, browserArchivePath)
try {
  sql(
    `UPDATE system_settings SET installation_id = '${replacementInstallation}';
    UPDATE users SET email = '${replacementAccount}' WHERE email = '${backupAccount}';`,
    'lesson3',
  )
  token = await login(replacementAccount)
  assert.equal(plans(), '2')
  const response = await run({ job: 'list' })
  assert.equal(response.status, 200)
  const [listed] = (await response.json()).backups
  assert(listed, 'the real host dispatcher lists the USB backup without backup setup')
  const { id } = listed
  assert.match(id, /^usb-[0-9a-f]{16}\/daily\//)
  assert.deepEqual(listed.drive, { label: 'SCHOOL USB', fromAnotherServer: true })
  assert.equal(listed.at, '2026-10-31T22:00:00.000Z')
  const restore = { job: 'restore', id, password, typed: '2026-11-01' }

  assert.equal((await run({ ...restore, typed: '2026-10-31' })).status, 400)
  assert.equal(journal(), null)
  await mutate(
    { ...restore, password: 'wrong test password' },
    'restore-failed',
    replacementAccount,
  )
  assert.equal(journal(), null)
  assert.equal(plans(), '2')
  console.log('ok   browser restore refuses a wrong date or password without touching live data')

  const restored = await mutate(restore)
  assert.equal(plans(), '1')
  assert.equal(journal().state, 'provisional')
  await mutate(
    { job: 'undo', journal: restored, typed: 'undo' },
    'restore-finished',
    replacementAccount,
  )
  assert.equal(plans(), '2')
  assert.equal(journal().state, 'undone')
  const { id: undoneId, undone, undoUntil } = journal()
  assert(
    existsSync(`${replacementDisk}/before-setup/undo-${undoneId}/premigrate`) &&
      !existsSync(`${replacementDisk}/.lesson3-installation`),
    'Undo keeps its safety backup apart from the replacement server’s future backup setup',
  )
  discard()
  assert.equal(kept(undone), '1')

  // Stand in for completed backup setup on the replacement server before a second USB restore.
  const replacementKey = `${replacementDisk}/school-recovery-key.age`
  await createRecoveryKey(replacementKey, 'keys/wrong')
  replacementRecipient = execFileSync('age-keygen', ['-y', 'keys/wrong'], {
    encoding: 'utf8',
  }).trim()
  const keyHash = createHash('sha256').update(readFileSync(replacementKey)).digest('hex')
  writeFileSync(`${replacementDisk}/.lesson3-installation`, replacementInstallation + '\n')
  const setupAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  writeFileSync(
    setupReceipt,
    JSON.stringify({
      version: 1,
      installationId: replacementInstallation,
      recipient: replacementRecipient,
      keyCreatedAt: setupAt,
      completedAt: setupAt,
      keySha256: keyHash,
    }),
  )

  // A new restore can start right away even though the undone copy is still being kept.
  interruptNext = true
  const interrupted = await mutate(restore, 'restore-failed', replacementAccount)
  assert.equal(journal().state, 'approved')
  assert.equal(plans(), '2')
  await mutate({ job: 'resume', journal: interrupted })
  assert.equal(journal().state, 'provisional')
  assert.equal(plans(), '1')
  await mutate({ job: 'undo', journal: restored, typed: 'undo' }, 'restore-failed')
  assert.equal(journal().browserId, interrupted)
  assert.equal(plans(), '1')
  const previous = journal().previous
  const retained = `out/ops/restore-retained/${undoneId}.json`
  assert.equal(readRecord(retained).undoUntil, undoUntil)
  discard()
  assert.equal(kept(undone), '1')
  assert.equal(kept(previous), '1')
  assert.equal(journal().state, 'provisional')
  expire(retained)
  discard()
  assert.equal(kept(undone), '0')
  assert.equal(kept(previous), '1')
  console.log('ok   the earlier undo copy keeps its own deadline after a second restore')

  const safetyDir = `${replacementDisk}/restore-undo/${journal().id}`
  await mutate(
    { job: 'undo', journal: interrupted, typed: 'undo' },
    'restore-finished',
    replacementAccount,
  )
  assert.equal(journal().state, 'undone')
  assert.equal(plans(), '2')
  assert(readdirSync(`${safetyDir}/premigrate`).some((file) => file.endsWith('.dump.age')))
  assert.equal(
    readFileSync(`${safetyDir}/.lesson3-installation`, 'utf8').trim(),
    originalInstallation,
  )
  assert.deepEqual(
    readFileSync(`${safetyDir}/school-recovery-key.age`),
    readFileSync(replacementKey),
  )
  assert.equal(readRecord('out/ops/backup/school-key.json').observedSha256, keyHash)
  assert.equal(
    readFileSync(`${replacementDisk}/.lesson3-installation`, 'utf8').trim(),
    replacementInstallation,
  )
  console.log('ok   undo after completed setup backs up to a separate folder')

  const latestUndone = journal().undone
  assert.equal(kept(latestUndone), '1')
  expire()
  discard()
  assert.equal(kept(latestUndone), '0')
  assert.equal(plans(), '2')
  assert.equal(journal(), null)
  assert.equal(readFileSync(`${usb}/.lesson3-installation`, 'utf8').trim(), originalInstallation)
  assert(
    !readFileSync('out/ops/restore-browser.log', 'utf8').includes(password),
    'audit exposed password',
  )
  console.log(
    'ok   browser resume finishes the approved restore and scheduled discard waits 30 days',
  )
} finally {
  server.close()
  unlinkSync(browserArchivePath)
  if (existsSync(setupReceipt)) unlinkSync(setupReceipt)
}
