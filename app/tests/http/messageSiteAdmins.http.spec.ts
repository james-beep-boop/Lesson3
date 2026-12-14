/**
 * POST /api/messages/to-site-administrators (#856): What do you teach?'s Message the Site
 * Administrator. Signed out → 401; the recipients are always every Site Administrator (derived from
 * the live database, never a list the caller sends); the sender is the caller; and the shared daily
 * message limit applies.
 */
import { randomUUID } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { drizzleOf } from '../helpers/db.js'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures.js'
import { login, url } from '../helpers/httpWire.js'

let fx: RoleFixture
let teacherToken: string
const endpoint = '/api/messages/to-site-administrators'
const limitKey = () => `message:${fx.users.teacher.id}`

const send = (body: object, token?: string) =>
  fetch(url(endpoint), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `JWT ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })

const messagesWithBody = async (body: string) =>
  (
    await fx.payload.find({
      collection: 'messages',
      where: { body: { equals: body } },
      depth: 0,
      pagination: false,
      overrideAccess: true,
    })
  ).docs

const clearLimit = () =>
  drizzleOf(fx.payload).execute(
    sql`DELETE FROM "rate_limit_counters" WHERE "bucket_key" = ${limitKey()};`,
  )

beforeAll(async () => {
  fx = await setupRoleFixture()
  teacherToken = await login(fx.users.teacher.email, fx.password)
})

afterAll(async () => {
  if (!fx) return
  await clearLimit()
  await fx.payload.delete({
    collection: 'messages',
    where: { sender: { equals: fx.users.teacher.id } },
    overrideAccess: true,
  })
  await fx.teardown()
})

it('401 when signed out, and sends nothing', async () => {
  const body = `${MARK}signed out ${randomUUID()}`
  expect((await send({ body })).status).toBe(401)
  expect(await messagesWithBody(body)).toEqual([])
})

it('400 for an empty note', async () => {
  expect((await send({ body: '   ' }, teacherToken)).status).toBe(400)
})

it('sends one Message from the teacher to every Site Administrator, whatever recipients the caller names', async () => {
  await clearLimit()
  const { docs: siteAdmins } = await fx.payload.find({
    collection: 'users',
    where: { roles: { contains: 'siteAdmin' } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  const expected = new Set(siteAdmins.map(({ id }) => id))
  expect(expected.has(fx.users.siteAdmin.id)).toBe(true)

  const body = `${MARK}I also teach Agriculture, Grade 11. ${randomUUID()}`
  const others = [fx.users.editor.id, fx.users.subjectAdmin.id]
  const res = await send(
    { body, recipient: others[0], recipients: others, sender: fx.users.editor.id },
    teacherToken,
  )
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ sent: expected.size })

  const sent = await messagesWithBody(body)
  expect(new Set(sent.map(({ recipient }) => recipient))).toEqual(expected)
  expect(sent).toHaveLength(expected.size)
  for (const message of sent) expect(message.sender).toBe(fx.users.teacher.id)
  for (const id of others) expect(sent.some(({ recipient }) => recipient === id)).toBe(false)
})

it('429 once the daily message limit is reached, and sends nothing', async () => {
  const max = Number(process.env.RATE_LIMIT_MESSAGE_MAX) || 50
  const windowMs = Number(process.env.RATE_LIMIT_MESSAGE_WINDOW_MS) || 86_400_000
  try {
    await drizzleOf(fx.payload).execute(sql`
      INSERT INTO "rate_limit_counters" ("bucket_key", "window_start", "count")
      VALUES (${limitKey()}, ${Math.floor(Date.now() / windowMs) * windowMs}, ${max})
      ON CONFLICT ("bucket_key") DO UPDATE
      SET "window_start" = EXCLUDED."window_start", "count" = EXCLUDED."count";`)
    const body = `${MARK}over the limit ${randomUUID()}`
    const res = await send({ body }, teacherToken)
    expect(res.status).toBe(429)
    expect(((await res.json()) as { errors: { message: string }[] }).errors[0].message).toMatch(
      /^Daily message limit reached/,
    )
    expect(await messagesWithBody(body)).toEqual([])
  } finally {
    await clearLimit()
  }
})
