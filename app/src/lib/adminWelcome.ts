import type { Payload, PayloadRequest } from 'payload'

import { isSiteAdmin } from '@/access'
import type { SystemSetting, User } from '@/payload-types'
import { collectBackupStatus } from './backupStatus'
import {
  siteStepsComplete,
  type AdminWelcome,
  type SiteFacts,
  type SubjectGrant,
} from './gettingStarted'
import { relId } from './relId'

type Settings = Pick<SystemSetting, 'gettingStarted' | 'schoolName' | 'setupFinishedAt'>

export async function readSiteFacts(
  payload: Payload,
  settings: Settings,
  options: {
    req?: PayloadRequest
    planCount?: number
    backupAt: Promise<string | null> | string | null
  },
): Promise<SiteFacts> {
  const { req, planCount, backupAt } = options
  const [admins, accounts, plans, backup] = await Promise.all([
    payload.count({ collection: 'users', where: { roles: { contains: 'siteAdmin' } }, req }),
    payload.count({ collection: 'users', req }),
    planCount ?? payload.count({ collection: 'lesson-plans', req }).then((r) => r.totalDocs),
    backupAt,
  ])
  const facts: SiteFacts = {}
  const teachers = accounts.totalDocs - admins.totalDocs
  if (admins.totalDocs >= 2) facts.secondAdmin = `${admins.totalDocs} Site administrators`
  if (backup) facts.backups = { backupAt: backup }
  if (settings.schoolName?.trim()) facts.schoolName = settings.schoolName
  if (plans > 0)
    facts.upload = plans === 1 ? '1 lesson plan on this site' : `${plans} lesson plans on this site`
  if (teachers > 0)
    facts.teachers = teachers === 1 ? '1 other account' : `${teachers} other accounts`
  if (settings.gettingStarted?.download) facts.download = 'Marked done'
  if (settings.gettingStarted?.subjectAdmins) facts.subjectAdmins = 'Marked done'
  return facts
}

export function subjectAdminGrants(user: Pick<User, 'assignments'>): SubjectGrant[] {
  return (user.assignments ?? []).flatMap(({ role, grantedAt, subjectGrade }) => {
    const subjectGradeId = relId(subjectGrade)
    return role === 'subjectAdmin' &&
      subjectGradeId &&
      grantedAt &&
      Number.isFinite(Date.parse(grantedAt))
      ? [{ subjectGradeId, grantedAt }]
      : []
  })
}

export function unreadSubjectGrants(
  user: Pick<User, 'assignments' | 'adminGrantReads'>,
): SubjectGrant[] {
  const read = new Map(
    user.adminGrantReads?.map((row) => [row.subjectGradeId, Date.parse(row.grantedAt)]),
  )
  return subjectAdminGrants(user).filter(
    ({ subjectGradeId, grantedAt }) =>
      Date.parse(grantedAt) > (read.get(subjectGradeId) ?? -Infinity),
  )
}

// A reminder defers the welcome in sessions already open when the administrator chose it.
export function welcomeDeferred(
  user: Pick<User, 'adminWelcomeDeferredAt' | 'sessions'> & { _sid?: string },
): boolean {
  const session = user.sessions?.find(({ id }) => id === user._sid)
  return Boolean(
    session?.createdAt &&
    user.adminWelcomeDeferredAt &&
    Date.parse(session.createdAt) <= Date.parse(user.adminWelcomeDeferredAt),
  )
}

export async function readAdminWelcome(
  payload: Payload,
  user: User,
  manage?: { settings: Settings | null; facts?: SiteFacts },
): Promise<AdminWelcome | null> {
  if (welcomeDeferred(user)) return null

  if (isSiteAdmin(user) && !user.siteWelcomeRead) {
    const settings = manage
      ? manage.settings
      : await payload.findGlobal({
          slug: 'system-settings',
          depth: 0,
          select: { gettingStarted: true, schoolName: true, setupFinishedAt: true },
        })
    if (settings && !settings.gettingStarted?.finished) {
      const facts =
        manage?.facts ??
        (await readSiteFacts(payload, settings, {
          backupAt: collectBackupStatus().then((status) => status.recentRoutineSuccessAt),
        }))
      const setupFinished = Boolean(settings.setupFinishedAt)
      if (siteStepsComplete(facts, setupFinished)) return null
      return { kind: 'site', facts, setupFinished }
    }
  }

  const grants = unreadSubjectGrants(user)
  if (!grants.length) return null

  const { docs } = await payload.find({
    collection: 'subject-grades',
    where: { id: { in: grants.map(({ subjectGradeId }) => subjectGradeId) } },
    pagination: false,
    depth: 0,
    select: { displayName: true },
  })
  const titles = new Map(
    docs.map((grade) => [grade.id, grade.displayName?.replace(/ — Grade (\d+)$/, ', Grade $1')]),
  )
  return {
    kind: 'subject',
    grants: grants.map((grant) => ({
      ...grant,
      title: titles.get(grant.subjectGradeId) ?? 'Subject and grade unavailable',
    })),
  }
}
