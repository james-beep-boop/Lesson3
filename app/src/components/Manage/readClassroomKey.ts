import type { Payload } from 'payload'

import { CLASSROOM_KEYS_SLUG } from '../../lib/classroomManager'

/** When Classroom Manager's school key was made; `none`, or `unavailable` when it can't be read. */
export type ClassroomKeyState = { createdAt: string } | 'none' | 'unavailable'

/**
 * For a Site Administrator's Manage page only: the caller checks the role, because the key's own
 * access refuses everyone. Reads the date alone. Never throws, like `readFeaturesSettings`.
 */
export async function readClassroomKey(payload: Payload): Promise<ClassroomKeyState> {
  try {
    const { docs } = await payload.find({
      collection: CLASSROOM_KEYS_SLUG,
      depth: 0,
      limit: 1,
      pagination: false,
      overrideAccess: true,
      select: { createdAt: true },
    })
    return docs[0] ? { createdAt: docs[0].createdAt } : 'none'
  } catch (err) {
    payload.logger.error({ err }, 'Manage → System → Features could not read the school key')
    return 'unavailable'
  }
}
