/**
 * POST /api/messages/to-site-administrators (#856). Pins the security invariant without a database:
 * the recipients come from the server's Site Administrator query, never from the request body, and
 * each Message goes through the collection with the caller's `req` (so the hook stamps the sender and
 * spends the daily message budget). The wire behaviour is in tests/http/messageSiteAdmins.http.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'

import { Messages } from '../../src/collections/Messages'
import { messageSiteAdminsEndpoint } from '../../src/endpoints/messageSiteAdmins'

function fakeReq(body: unknown, user: object | null = { id: 7, collection: 'users' }) {
  const find = vi.fn().mockResolvedValue({ docs: [{ id: 1 }, { id: 2 }] })
  const create = vi.fn().mockResolvedValue({})
  const json = vi.fn(async () => body)
  // No `transactionID` support: initTransaction returns false, so no commit is attempted.
  const req = {
    user,
    headers: new Headers({ 'content-type': 'application/json' }),
    json,
    payload: { find, create, db: {} },
  }
  return { req, find, create, json }
}

describe('Message the Site Administrator endpoint', () => {
  it('is registered on Messages as a POST', () => {
    expect(Messages.endpoints).toContain(messageSiteAdminsEndpoint)
    expect(messageSiteAdminsEndpoint).toMatchObject({
      path: '/to-site-administrators',
      method: 'post',
    })
  })

  it('refuses a signed-out caller before reading the body', async () => {
    const { req, json, create } = fakeReq({ body: 'hello' }, null)
    await expect(messageSiteAdminsEndpoint.handler(req as never)).rejects.toMatchObject({
      status: 401,
    })
    expect(json).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it.each([{}, { body: '' }, { body: '   ' }, { body: 42 }, null])(
    'refuses an empty note %j',
    async (body) => {
      const { req, create } = fakeReq(body)
      await expect(messageSiteAdminsEndpoint.handler(req as never)).rejects.toMatchObject({
        status: 400,
      })
      expect(create).not.toHaveBeenCalled()
    },
  )

  it.each([
    { recipient: 99 },
    { recipients: [99, 100] },
    { recipient: 99, recipients: [99], sender: 99 },
  ])('sends to the Site Administrators only, ignoring %j from the caller', async (extra) => {
    const { req, find, create } = fakeReq({ body: ' Agriculture, Grade 11 ', ...extra })
    const res = await messageSiteAdminsEndpoint.handler(req as never)
    expect(await res.json()).toEqual({ sent: 2 })
    expect(find).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        collection: 'users',
        where: { and: [{ roles: { contains: 'siteAdmin' } }, { id: { not_equals: 7 } }] },
      }),
    )
    expect(create.mock.calls.map(([args]) => args)).toEqual(
      [1, 2].map((recipient) => ({
        collection: 'messages',
        data: { recipient, body: 'Agriculture, Grade 11' },
        depth: 0,
        overrideAccess: false,
        req,
      })),
    )
  })
})
