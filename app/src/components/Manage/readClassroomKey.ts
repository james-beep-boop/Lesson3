import type { Payload } from 'payload'

import { currentClassroomKey } from '../../lib/currentClassroomKey'

/** When Classroom Navigator's school key was made; `none`, or `unavailable` when it can't be read. */
export type ClassroomKeyState = { createdAt: string } | 'none' | 'unavailable'

/**
 * For a Site Administrator's Manage page only: the caller checks the role, because the key's own
 * access refuses everyone. Reads the date alone. Never throws, like `readFeaturesSettings`.
 */
export async function readClassroomKey(payload: Payload): Promise<ClassroomKeyState> {
  try {
    const key = await currentClassroomKey(payload)
    return key ? { createdAt: key.createdAt } : 'none'
  } catch (err) {
    payload.logger.error({ err }, 'Manage → School name and features could not read the school key')
    return 'unavailable'
  }
}
