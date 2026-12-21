/**
 * POST /api/messages/to-site-administrators (#856). Pins the security invariant without a database:
 * the recipients come from the server's Site Administrator query, never from the request body, and
 * each Message goes through the collection with the caller's `req` (so the hook stamps the sender and
 * spends the daily message budget). The wire behaviour is in tests/http/messageSiteAdmins.http.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'

import { Messages } from '../../src/collections/Messages'
import { messageSiteAdminsEndpoint } from '../../src/endpoints/messageSiteAdmins'
import { jsonBody } from '../helpers/fakeReq'

function fakeReq(
  body: unknown,
  user: object | null = { id: 7, collection: 'users' },
  adminCount = 2,
) {
  const admins = Array.from({ length: adminCount }, (_, index) => ({ id: index + 1 }))
  // Pages as Payload's `find` does: one page of `limit` (default 10) unless `pagination: false`.
  const find = vi.fn(async (args: { limit?: number; pagination?: boolean }) => ({
    docs: args.pagination === false ? admins : admins.slice(0, args.limit ?? 10),
  }))
  const create = vi.fn().mockResolvedValue({})
  const request = jsonBody(body)
  // No `transactionID` support: initTransaction returns false, so no commit is attempted.
  const req = {
    user,
    ...request,
    payload: { find, create, db: {} },
  }
  return { req, find, create }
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
    const { req, create } = fakeReq({ body: 'hello' }, null)
    const getReader = vi.spyOn(req.body!, 'getReader')
    await expect(messageSiteAdminsEndpoint.handler(req as never)).rejects.toMatchObject({
      status: 401,
    })
    expect(getReader).not.toHaveBeenCalled()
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

  it.each([1, 11, 200, 201, 450])(
    'sends to every one of %i Site Administrators, never a first page only',
    async (adminCount) => {
      const { req, create } = fakeReq({ body: 'Agriculture, Grade 11' }, undefined, adminCount)
      const res = await messageSiteAdminsEndpoint.handler(req as never)
      expect(await res.json()).toEqual({ sent: adminCount })
      expect(new Set(create.mock.calls.map(([args]) => args.data.recipient)).size).toBe(adminCount)
    },
  )
})
