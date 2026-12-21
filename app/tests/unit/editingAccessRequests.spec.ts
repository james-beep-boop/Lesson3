import type { PayloadRequest } from 'payload'
import { describe, expect, it, vi } from 'vitest'

import { EditingAccessRequests } from '@/collections/EditingAccessRequests'
import { editingAccessEndpoints } from '@/endpoints/editingAccessRequests'
import { teachingGridDue } from '@/lib/editingAccessRequests'
import type { User } from '@/payload-types'
import { jsonBody } from '../helpers/fakeReq'

const teacher = { id: 1, collection: 'users', name: 'Amina' } as User & {
  collection: 'users'
}
const subjectAdmin = {
  ...teacher,
  assignments: [{ role: 'subjectAdmin', subjectGrade: 12 }],
} satisfies User & { collection: 'users' }

function call(path: string, user?: User, body?: object) {
  const find = vi.fn(async () => ({ docs: [] }))
  const req = {
    user,
    payload: { find },
    ...jsonBody(body),
  } as unknown as PayloadRequest
  const response = editingAccessEndpoints.find((endpoint) => endpoint.path === path)!.handler(req)
  return { response, find }
}

describe('editing access requests', () => {
  it('requires a session before reading or writing', async () => {
    for (const path of ['/submit', '/pending', '/decide']) {
      const { response, find } = call(path)
      await expect(response).rejects.toMatchObject({ status: 401 })
      expect(find).not.toHaveBeenCalled()
    }
  })

  it('keeps generic collection reads and writes closed even to a Site Administrator', async () => {
    const access = EditingAccessRequests.access!
    for (const operation of ['read', 'create', 'update', 'delete'] as const) {
      const req = { user: { ...teacher, roles: ['siteAdmin'] } } as PayloadRequest
      expect(await access[operation]!({ req })).toBe(false)
    }
  })

  it('rejects forged owners and administrative actions before querying the database', async () => {
    for (const [path, body] of [
      ['/submit', { requester: 2, subjectGradeIds: [12] }],
      ['/pending', undefined],
      ['/decide', { action: 'approve', requestIds: [2] }],
    ] as const) {
      const { response, find } = call(path, teacher, body)
      await expect(response).rejects.toMatchObject({ status: 403 })
      expect(find).not.toHaveBeenCalled()
    }
  })

  it('queries only pending requests within the subject-grade administrator’s scope', async () => {
    const { response, find } = call('/pending', subjectAdmin)
    const result = await response
    expect(result.status).toBe(200)
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: { equals: 'pending' }, subjectGrade: { in: [12] } },
      }),
    )
  })

  it('only shows the automatic step to a teacher who still needs it', () => {
    expect(teachingGridDue(teacher)).toBe(true)
    expect(teachingGridDue({ ...teacher, teachingGridCompleted: true })).toBe(false)
    expect(teachingGridDue(subjectAdmin)).toBe(false)
    expect(teachingGridDue({ ...teacher, roles: ['siteAdmin'] })).toBe(false)
    expect(
      teachingGridDue({
        ...teacher,
        assignments: [{ role: 'editor', subjectGrade: 12 }],
      }),
    ).toBe(false)
  })
})
