import { redirect } from 'next/navigation'

/**
 * Native view replacements for collections whose working UI lives in Manage.
 *
 * The collections stay VISIBLE (not `admin.hidden`) because Payload blocks the DOCUMENT routes of
 * hidden collections too (verified in @payloadcms/next `views/Document`: non-drawer renders 404
 * unless `visibleEntities` includes the slug) — and their document routes must remain reachable.
 *
 * ⚑ A FACTORY, not one exported function per collection. This file held two near-identical
 * one-liners after PR 2b and PR 3 adds two more; at four, the differences worth seeing are the
 * destination and the reason, and those are exactly what a wall of near-identical exports hides.
 * Each call below reads as a row in a table.
 *
 * Every destination is a Manage panel id from the CLOSED vocabulary in `Manage/panelState.ts`. That
 * matters more than it looks: a redirect naming a panel that does not exist still renders a normal
 * Manage page — `parseOpen` scrubs unknown ids — so a typo here fails SILENTLY, landing the user on
 * Manage with nothing opened. `PanelId` makes it a compile error instead.
 */
import type { PanelId } from '../Manage/panelState'

const toManagePanel = (panel: PanelId) => (): never => redirect(`/manage?open=${panel}`)

/**
 * Lesson plans and versions: the library/Manage flow replaces both native tables. Also Payload's
 * dashboard: Manage is the frontend page `/manage` (issue 1116), and `next.config.ts` sends `/admin`
 * there first with its query, so this only covers a dashboard Payload renders some other way.
 */
export default function RedirectToManage(): never {
  redirect('/manage')
}

/**
 * ⚑ ALL THREE DESTINATIONS ARE NESTED IDS since the four-box regrouping (2026-08-18), and `PanelId`
 * is what found them: two of these were still naming retired top-level ids after the vocabulary
 * changed, and `tsc` failed on the literals. That is the failure this file's header describes,
 * caught the way it says it should be. A nested destination needs nothing extra — `parseOpen` opens
 * every ancestor of an id it accepts, so one parameter still opens the whole path to the panel.
 */

/** The Users table and document forms land on the Accounts panel. */
export const RedirectUsersToManage = toManagePanel('users.accounts')

/** Subjects — academic disciplines (PR 3). Both subjects and grades now live in the unified panel. */
export const RedirectSubjectsToManage = toManagePanel('curriculum')

/** Subject grades — the units roles and lesson plans attach to (PR 3). */
export const RedirectSubjectGradesToManage = toManagePanel('curriculum')
