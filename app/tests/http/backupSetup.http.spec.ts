import { afterAll, beforeAll, expect, it } from 'vitest'
import { setOnlineSchool, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { login, url } from '../helpers/httpWire'

// Browser backup setup (#829) through the same job endpoint and the stubbed host socket
// (tests/fixtures/backup-job-socket.mjs).
let fx: RoleFixture
let admin: string
const words = 'cactus-hazard-tumble-ninth'
const drive = '5c0f3a9e1b7d2c46'
const jobs = '/api/backup-control'
const setupJobs = [
  { job: 'setup-start' },
  { job: 'usb-list' },
  { job: 'setup', drive, password: words, typed: words },
  { job: 'setup', drive, password: words, typed: words, recovery: 'reuse' },
  { job: 'setup', drive, password: words, typed: words, recovery: 'move', signInPassword: words },
  { job: 'setup', drive: 'resume', password: words, typed: words, sheet: true },
  { job: 'set-time', time: '06:30' },
  { job: 'sheet-shown' },
  { job: 'offsite-enrol', code: 'a'.repeat(43) },
  { job: 'offsite-copy' },
]

const authorization = (token?: string): Record<string, string> =>
  token ? { Authorization: `JWT ${token}` } : {}
const run = (body: unknown, token?: string, base?: string) =>
  fetch(`${base ?? url('')}${jobs}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authorization(token) },
    body: JSON.stringify(body),
  })
const recent = async (token: string) =>
  (await fetch(url(`${jobs}/recent`), { headers: authorization(token) })).json()

it('limits enrolment to Online schools and returns only safe results', async () => {
  const original = await setOnlineSchool(fx.payload, false)
  try {
    const body = { job: 'offsite-enrol', code: 'a'.repeat(43) }
    expect((await run(body, admin)).status).toBe(403)
    expect(
      (
        await run(
          { job: 'check', id: 'offsite/daily/lesson3-20261211T050000Z.dump.age', password: words },
          admin,
        )
      ).status,
    ).toBe(403)
    await setOnlineSchool(fx.payload, true)
    expect((await run({ ...body, url: 'https://example.test' }, admin)).status).toBe(400)
    for (const [letter, result] of [
      ['a', 'offsite-done'],
      ['b', 'offsite-conflict'],
      ['c', 'offsite-quota'],
      ['d', 'offsite-connection'],
    ]) {
      const code = letter.repeat(43)
      const response = await run({ ...body, code }, admin)
      expect(response.status).toBe(202)
      const started = await response.json()
      expect(started).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/) })
      await expect
        .poll(async () => (await recent(admin)).offsiteReply, { timeout: 10_000 })
        .toEqual({ id: started.id, result })
      expect(JSON.stringify(await recent(admin))).not.toContain(code)
    }
    const jobs = await fx.payload.find({
      collection: 'backup-jobs',
      where: { actorId: { equals: fx.users.siteAdmin.id } },
      overrideAccess: true,
    })
    expect(jobs.totalDocs).toBe(0)
  } finally {
    await setOnlineSchool(fx.payload, original)
  }
}, 30_000)

beforeAll(async () => {
  fx = await setupRoleFixture()
  admin = await login(fx.users.siteAdmin.email, fx.password)
}, 60_000)

afterAll(async () => {
  if (fx) {
    await fx.payload.delete({
      collection: 'backup-jobs',
      where: { actorId: { equals: fx.users.siteAdmin.id } },
    })
    await fx.teardown()
  }
})

it('requires sign-in and a Site administrator for every setup job', async () => {
  // One at a time: the server allows one sign-in in flight per client and answers 429 to the rest.
  const tokens: string[] = []
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const) {
    tokens.push(await login(fx.users[role].email, fx.password))
  }
  for (const body of setupJobs) {
    expect((await run(body)).status).toBe(401)
    for (const token of tokens) expect((await run(body, token)).status).toBe(403)
  }
})

it('returns 404 for every setup job on the test app with the switch off', async () => {
  for (const body of setupJobs) {
    expect((await run(body, admin, 'http://pdf-private:3000')).status).toBe(404)
  }
})

it('refuses a path, extra fields or a bad time before reaching the host', async () => {
  for (const body of [
    { job: 'setup', drive: '/media/school/SCHOOL BACKUP', password: words, typed: words },
    { job: 'setup', drive, password: words, typed: words, folder: '/tmp' },
    { job: 'setup', drive, password: words, typed: words, recovery: 'move' },
    {
      job: 'setup',
      drive,
      password: words,
      typed: words,
      recovery: 'reuse',
      signInPassword: words,
    },
    {
      job: 'setup',
      drive,
      password: words,
      typed: words,
      recovery: 'move\nextra',
      signInPassword: words,
    },
    { job: 'usb-list', path: '/media' },
    { job: 'sheet-shown', password: words },
    { job: 'set-time', time: '25:00' },
  ]) {
    expect((await run(body, admin)).status).toBe(400)
  }
})

it('reports earlier recovery keys, then runs either choice without putting passwords in history', async () => {
  const password = 'from-the-earlier-backup'
  const previous = 'saved-for-earlier-installation'
  const request = { job: 'setup', drive, password, typed: password }
  const attempts = [
    [request, 'usb-earlier-key'],
    [{ ...request, recovery: 'reuse' }, 'set-up'],
    [{ ...request, recovery: 'move', signInPassword: fx.password }, 'set-up'],
    [
      { ...request, drive: 'resume', password: previous, typed: previous },
      'setup-installation-changed',
    ],
  ] as const

  const wrong = await run({ ...request, recovery: 'move', signInPassword: 'wrong password' }, admin)
  expect(wrong.status).toBe(401)

  for (const [body, result] of attempts) {
    const response = await run(body, admin)
    expect(response.status).toBe(202)
    const { id } = await response.json()
    await expect
      .poll(async () => (await recent(admin)).jobs.find((job: { id: number }) => job.id === id))
      .toMatchObject({ id, job: 'setup', result })
  }
  const history = JSON.stringify(await recent(admin))
  expect(history).not.toContain(password)
  expect(history).not.toContain(previous)
  expect(history).not.toContain(fx.password)
})

it.each(['setupTeachingMaterials', 'aresUpload'] as const)(
  'blocks backup setup while %s is queued or running',
  async (taskSlug) => {
    const { payload } = fx
    const task = await payload.create({
      collection: 'payload-jobs',
      data: { taskSlug, waitUntil: '2099-01-01T00:00:00.000Z' },
    })
    try {
      const before = (await recent(admin)).jobs
      const setup = { job: 'setup', drive, password: words, typed: words }
      for (const processing of [false, true]) {
        await payload.update({ collection: 'payload-jobs', id: task.id, data: { processing } })
        expect((await recent(admin)).teachingMaterialsBusy).toBe(true)
        for (const body of [setup, { ...setup, drive: 'resume', sheet: true }]) {
          const response = await run(body, admin)
          expect(response.status).toBe(409)
          expect(await response.json()).toMatchObject({
            errors: [
              {
                message:
                  'Teaching materials are being installed. Wait until that is finished, then set up backups. This page will let you go on then.',
              },
            ],
          })
        }
        expect((await recent(admin)).jobs).toEqual(before)
      }

      const terminal =
        taskSlug === 'setupTeachingMaterials'
          ? { completedAt: new Date().toISOString() }
          : { hasError: true }
      await payload.update({
        collection: 'payload-jobs',
        id: task.id,
        data: { processing: false, ...terminal },
      })
      expect((await recent(admin)).teachingMaterialsBusy).toBe(false)
      expect((await run({ job: 'setup-start' }, admin)).status).toBe(200)
    } finally {
      await payload.delete({ collection: 'payload-jobs', id: task.id })
    }
  },
)

it('runs the whole setup through the host socket and records no password', async () => {
  const start = await run({ job: 'setup-start' }, admin)
  expect(start.status).toBe(200)
  expect(await start.json()).toEqual({
    result: 'setup-ready',
    backups: [],
    setup: { state: 'new', disk: '/var/lib/lesson3-backups', schedule: 'cron', password: words },
  })

  const drives = await run({ job: 'usb-list' }, admin)
  expect(drives.status).toBe(200)
  expect(await drives.json()).toMatchObject({
    result: 'usb-listed',
    drives: [{ id: drive, label: 'SCHOOL BACKUP', freeBytes: 31500000000 }],
  })

  const mismatch = await run({ job: 'setup', drive, password: words, typed: 'cactus' }, admin)
  expect(mismatch.status).toBe(202)
  const { id: mismatchId } = await mismatch.json()
  await expect
    .poll(async () => (await recent(admin)).jobs[0], { timeout: 10_000 })
    .toMatchObject({ id: mismatchId, job: 'setup', result: 'mismatch' })

  const setup = await run({ job: 'setup', drive, password: words, typed: words }, admin)
  expect(setup.status).toBe(202)
  const { id } = await setup.json()
  const busy = await run({ job: 'usb-list' }, admin)
  expect(busy.status).toBe(409)
  await expect
    .poll(async () => (await recent(admin)).jobs[0], { timeout: 10_000 })
    .toMatchObject({ id, job: 'setup', actorId: fx.users.siteAdmin.id, result: 'set-up' })

  // No page has shown the recovery sheet yet. Only the password from paper shows it, as often as
  // needed, until a page reports it on screen.
  const waiting = {
    result: 'setup-ready',
    backups: [],
    setup: {
      state: 'sheet',
      disk: '/var/lib/lesson3-backups',
      chosen: { kind: 'usb', place: '/media/school/SCHOOL BACKUP/lesson3-backups' },
      schedule: 'cron',
    },
  }
  expect(await (await run({ job: 'setup-start' }, admin)).json()).toEqual(waiting)
  for (const [password, result] of [
    ['another-paper-password', 'wrong-password'],
    [words, 'set-up'],
    [words, 'set-up'],
  ]) {
    const step = await run({ job: 'setup', drive: 'resume', password, typed: password }, admin)
    expect(step.status).toBe(202)
    const { id: stepId } = await step.json()
    await expect
      .poll(async () => (await recent(admin)).jobs[0], { timeout: 10_000 })
      .toMatchObject({ id: stepId, job: 'setup', result })
  }
  // The page's own recovery-sheet step waits for its answer. "Busy" is not recorded for it, because
  // setup itself still holds the server for a while. Any other setup request does record it.
  const paper = { job: 'setup', drive: 'resume', password: words, typed: words }
  const sheet = await run({ ...paper, sheet: true }, admin)
  expect(sheet.status).toBe(200)
  expect(await sheet.json()).toEqual({ result: 'set-up', backups: [] })
  const held = { ...paper, password: 'host-is-busy', typed: 'host-is-busy' }
  const before = (await recent(admin)).jobs
  expect((await run({ ...held, sheet: true }, admin)).status).toBe(409)
  expect((await recent(admin)).jobs).toEqual(before)
  const other = await run(held, admin)
  expect(other.status).toBe(202)
  const { id: otherId } = await other.json()
  await expect
    .poll(async () => (await recent(admin)).jobs[0], { timeout: 10_000 })
    .toMatchObject({ id: otherId, job: 'setup', result: 'busy' })
  expect(await (await run({ job: 'setup-start' }, admin)).json()).toEqual(waiting)
  const shown = await run({ job: 'sheet-shown' }, admin)
  expect(shown.status).toBe(200)
  expect(await shown.json()).toEqual({ result: 'set-up', backups: [] })
  // After that a stale page is refused.
  const again = await run({ job: 'sheet-shown' }, admin)
  expect(await again.json()).toEqual({ result: 'refused', backups: [] })
  expect((await recent(admin)).jobs[0]).toMatchObject({ job: 'sheet-shown', result: 'refused' })

  const time = await run({ job: 'set-time', time: '06:30' }, admin)
  expect(time.status).toBe(200)
  expect(await time.json()).toEqual({ result: 'time-set', backups: [] })

  const listed = JSON.stringify(await recent(admin))
  expect(listed).not.toContain(words)
  expect(listed).toContain('setup-start')
}, 30_000)
