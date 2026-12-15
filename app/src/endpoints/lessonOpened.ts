/**
 * POST /api/lesson-bundle-versions/:id/lesson-opened?lesson=<number> — the lesson page's browser
 * says a teacher opened (expanded) one lesson (issue 877). Lessons start folded, so only the browser
 * knows; it sends this with `navigator.sendBeacon`, at most once per lesson per page view
 * (`DisclosureLinks.tsx`).
 *
 * Counts only, and writes nothing else: no body in or out (204). The version is read with the
 * caller's access, so a lesson the caller cannot see is a 404 like an unknown one.
 *
 * ⚑ 403 FOR A NON-STAFF LOGIN, NOT 401. Elsewhere such a login is answered as signed out (issue 834);
 * issue 877 asks this beacon to refuse it with 403. Either way it is refused before anything is read
 * or counted (`staffUser`). The unit sweep `nonStaffLoginSignedOut.spec.ts` names this exception.
 *
 * A custom endpoint because the event exists only in the browser: no Payload operation happens
 * when a `<details>` opens.
 */
import { APIError, type Endpoint } from 'payload'

import { staffUser } from '../access'
import { lessonAttachmentSelect } from '../lib/derivedLessonEffects'
import { findReadableVersion } from '../lib/readBundle'
import { relId } from '../lib/relId'
import { countUsage, lessonKeyAt } from '../lib/usageCounts'

export const lessonOpenedEndpoint: Endpoint = {
  path: '/:id/lesson-opened',
  method: 'post',
  handler: async (req) => {
    if (!req.user) throw new APIError('Unauthorized', 401)
    const user = staffUser(req.user)
    if (!user) throw new APIError('Forbidden', 403)
    const id = relId(req.routeParams?.id)
    const number = Number(req.query?.lesson)
    const version =
      id && Number.isSafeInteger(number) && number > 0
        ? await findReadableVersion(req.payload, {
            id,
            user,
            req,
            select: { lessonPlan: true, ...lessonAttachmentSelect },
          })
        : null
    const planId = relId(version?.lessonPlan)
    if (!version || planId == null || !version.lessons?.some((l) => l.number === number)) {
      throw new APIError('Lesson not found.', 404)
    }
    await countUsage(req.payload, user, 'lesson-opened', [
      { planId, lessonKey: lessonKeyAt(version, number) },
    ])
    return new Response(null, { status: 204 })
  },
}
