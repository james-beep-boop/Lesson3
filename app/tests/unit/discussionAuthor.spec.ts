/**
 * An author's edit and withdrawal (`endpoints/discussionAuthor.ts`, issue 1235): the rules the server
 * owns, on the row it reads after taking the lock. The wire-level cases are in
 * `tests/http/discussions.http.spec.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { Endpoint, PayloadRequest } from 'payload'

const state = vi.hoisted(() => ({
  forumEnabled: true,
  row: undefined as Record<string, unknown> | undefined,
  statements: [] as unknown[],
  locked: false,
}))
vi.mock('payload', async (importOriginal) => ({
  ...(await importOriginal<typeof import('payload')>()),
  initTransaction: vi.fn(async () => true),
  commitTransaction: vi.fn(),
  killTransaction: vi.fn(),
}))
vi.mock('../../src/lib/systemFlags', () => ({ isForumEnabled: async () => state.forumEnabled }))
vi.mock('../../src/lib/usageCounts', () => ({ uncountPost: vi.fn() }))
vi.mock('../../src/lib/txDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/txDb')>()),
  lockRows: vi.fn(async () => {
    state.locked = true
  }),
  txDb: async () => ({
    execute: async (query: unknown) => {
      expect(state.locked, 'the post is locked before it is read').toBe(true)
      state.statements.push(query)
      return { rows: state.row ? [state.row] : [] }
    },
  }),
}))

import { commitTransaction, killTransaction } from 'payload'
import {
  editReplyEndpoint,
  editTopicEndpoint,
  withdrawReplyEndpoint,
  withdrawTopicEndpoint,
} from '../../src/endpoints/discussionAuthor'
import { uncountPost } from '../../src/lib/usageCounts'
import { jsonBody } from '../helpers/fakeReq'

const MINUTE = 60_000
const caller = (extra: object = {}) => ({
  id: 7,
  collection: 'users',
  roles: [],
  _verified: true,
  ...extra,
})
const post = (extra: object = {}) => ({
  author_id: 7,
  created_ms: String(Date.now() - 14 * MINUTE),
  body_redacted: false,
  title_redacted: false,
  withdrawn: false,
  edited_ms: null,
  usage_key: '["forum-post","2026-12-21"]',
  ...extra,
})

/** The status `endpoint` answers with, whether returned or thrown. */
async function send(
  endpoint: Endpoint,
  body: unknown = {},
  user: unknown = caller(),
  fresh: unknown = user,
  headers: Record<string, string> = {},
): Promise<number> {
  const sent = jsonBody(body)
  for (const [name, value] of Object.entries(headers)) sent.headers.set(name, value)
  const req = {
    user,
    routeParams: { id: '12' },
    protocol: 'http:',
    payload: {
      config: { serverURL: '' },
      findByID: vi.fn(async () => fresh),
      logger: { info: vi.fn() },
    },
    ...sent,
  } as unknown as PayloadRequest
  try {
    return (await endpoint.handler(req)).status
  } catch (error) {
    return (error as { status?: number }).status ?? 500
  }
}
/** The one write, or undefined when nothing was written. The first statement is the read. */
const written = () => {
  const update = state.statements[1]
  if (!update) return undefined
  const { sql, params } = new PgDialect().sqlToQuery(update as never)
  return { sql: sql.replace(/\s+/g, ' ').trim(), params }
}

const topicEdit = { title: 'New title', body: 'New text', expectedEditedAt: null }
const ACTIONS = [
  ['edit a topic', editTopicEndpoint, topicEdit],
  ['edit a reply', editReplyEndpoint, { body: 'New text', expectedEditedAt: null }],
  ['withdraw a topic', withdrawTopicEndpoint, {}],
  ['withdraw a reply', withdrawReplyEndpoint, {}],
] as const

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(state, { forumEnabled: true, row: post(), statements: [], locked: false })
})

describe.each(ACTIONS)('%s', (_name, endpoint, body) => {
  it('refuses someone signed out (401) or signed in but not staff', async () => {
    expect(await send(endpoint, body, null)).toBe(401)
    expect(await send(endpoint, body, { id: 7, collection: 'students' })).toBe(401)
    expect(state.statements).toEqual([])
  })

  it('refuses everyone but the author, a Site Administrator included', async () => {
    for (const row of [post({ author_id: 8 }), post({ author_id: null })]) {
      state.row = row
      expect(await send(endpoint, body)).toBe(403)
      expect(await send(endpoint, body, caller({ roles: ['siteAdmin'] }))).toBe(403)
    }
    expect(commitTransaction).not.toHaveBeenCalled()
  })

  it('refuses a page on another site or port (403), and a form post (400)', async () => {
    const from = (headers: Record<string, string>) =>
      send(endpoint, body, caller(), caller(), { Host: 'school:3000', ...headers })
    for (const headers of [
      { Origin: 'http://school:8080' },
      { Origin: 'https://evil.example' },
      { Origin: 'null' },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'cross-site' },
    ] as Record<string, string>[]) {
      expect(await from(headers), JSON.stringify(headers)).toBe(403)
    }
    expect(await from({ 'Content-Type': 'text/plain' })).toBe(400)
    expect(state.statements).toEqual([])
    expect(await from({ Origin: 'http://school:3000' })).toBe(200)
  })

  it('refuses an author disabled while it waited for the lock', async () => {
    expect(await send(endpoint, body, caller(), caller({ signInDisabled: true }))).toBe(403)
    expect(state.statements).toEqual([])
    expect(killTransaction).toHaveBeenCalled()
  })

  it('answers 404 for a missing post, 403 while the forum is off, 409 once withdrawn', async () => {
    state.row = undefined
    expect(await send(endpoint, body)).toBe(404)
    state.row = post({ withdrawn: true })
    expect(await send(endpoint, body)).toBe(409)
    state.row = post()
    state.forumEnabled = false
    expect(await send(endpoint, body)).toBe(403)
    expect(commitTransaction).not.toHaveBeenCalled()
  })
})

describe('edit', () => {
  it('writes the text, the title of a topic, and when', async () => {
    expect(await send(editTopicEndpoint, topicEdit)).toBe(200)
    expect(written()).toEqual({
      sql: 'UPDATE "discussion_topics" SET "title" = $1, "body" = $2, "edited_at" = clock_timestamp(), "updated_at" = clock_timestamp() WHERE "id" = $3',
      params: ['New title', 'New text', 12],
    })
    Object.assign(state, { statements: [], locked: false })
    // A reply has no title, whatever is sent.
    expect(await send(editReplyEndpoint, topicEdit)).toBe(200)
    expect(written()).toMatchObject({ params: ['New text', 12] })
    expect(uncountPost).not.toHaveBeenCalled()
  })

  it.each([editTopicEndpoint, editReplyEndpoint])('is over after 15 minutes', async (endpoint) => {
    state.row = post({ created_ms: String(Date.now() - 15 * MINUTE) })
    expect(await send(endpoint, topicEdit)).toBe(403)
    expect(written()).toBeUndefined()
  })

  it.each([editTopicEndpoint, editReplyEndpoint])(
    'refuses a copy opened before another edit was saved (409)',
    async (endpoint) => {
      const saved = '2026-12-24T09:00:00.123Z'
      const cases = [
        [null, saved, 409],
        [saved, null, 409],
        [saved, '2026-12-24T09:00:00.124Z', 409],
        [saved, saved, 200],
        [saved, undefined, 400],
        [saved, 'yesterday', 400],
        [null, null, 200],
      ] as const
      for (const [stored, expectedEditedAt, status] of cases) {
        // Postgres sends the number as text, with decimals.
        const edited_ms = stored && `${Date.parse(stored)}.000000`
        Object.assign(state, { row: post({ edited_ms }), statements: [], locked: false })
        const label = `${stored} / ${expectedEditedAt}`
        expect(await send(endpoint, { ...topicEdit, expectedEditedAt }), label).toBe(status)
        expect(!!written(), label).toBe(status === 200)
      }
    },
  )

  it('cannot put back text the administrator removed', async () => {
    for (const part of ['body_redacted', 'title_redacted']) {
      Object.assign(state, { row: post({ [part]: true }), statements: [], locked: false })
      expect(await send(editTopicEndpoint, topicEdit)).toBe(409)
      expect(written()).toBeUndefined()
    }
  })

  it('refuses missing, empty, wrong or too long text', async () => {
    const long = 'x'.repeat(5001)
    for (const bad of [
      null,
      {},
      { title: 'Title' },
      { body: 'Text' },
      { title: ' ', body: 'Text' },
      { title: 'Title', body: '\n' },
      { title: 'Title', body: { text: 'Text' } },
      { title: 'x'.repeat(151), body: 'Text' },
      { title: 'Title', body: long },
    ]) {
      expect(await send(editTopicEndpoint, bad), JSON.stringify(bad)?.slice(0, 60)).toBe(400)
    }
    expect(await send(editReplyEndpoint, { body: long })).toBe(400)
    expect(state.statements).toEqual([])
  })

  it('takes the longest post allowed, in any script', async () => {
    const longest = { ...topicEdit, title: '\u0001'.repeat(150), body: '\u0001'.repeat(5000) }
    expect(await send(editTopicEndpoint, longest)).toBe(200)
  })
})

describe('withdraw', () => {
  it('erases the text at any age, and takes back the count the post was added to', async () => {
    const usage_key = '["forum-post","2025-11-17",null,null,3,"plan:3",null]'
    state.row = post({ created_ms: String(Date.now() - 400 * 24 * 60 * MINUTE), usage_key })
    expect(await send(withdrawTopicEndpoint)).toBe(200)
    expect(written()).toEqual({
      sql: `UPDATE "discussion_topics" SET "title" = '', "body" = '', "withdrawn_at" = clock_timestamp(), "updated_at" = clock_timestamp() WHERE "id" = $1`,
      params: [12],
    })
    expect(uncountPost).toHaveBeenCalledExactlyOnceWith(expect.anything(), usage_key)
    // A post that was never counted takes nothing back.
    Object.assign(state, { row: post({ usage_key: null }), statements: [], locked: false })
    expect(await send(withdrawReplyEndpoint)).toBe(200)
    expect(written()!.sql).not.toContain('"title"')
    expect(uncountPost).toHaveBeenCalledOnce()
  })

  it('leaves a post alone once the administrator removed all of it, not just part', async () => {
    state.row = post({ body_redacted: true })
    expect(await send(withdrawTopicEndpoint)).toBe(200)
    state.row = post({ body_redacted: true, title_redacted: true })
    expect(await send(withdrawTopicEndpoint)).toBe(409)
    expect(uncountPost).toHaveBeenCalledOnce()
  })
})
