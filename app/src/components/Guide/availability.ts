import type { User } from '@/payload-types'

import { canImportDecks, canUseAdminPanel, isSiteAdmin, isSubjectAdminForAny } from '@/access'

import { withAncestors, type GuidePanelId } from './panelState'

/**
 * The guide's detailed tasks follow the same capabilities as the app. *Who can do what* and *Role
 * notes* are always present; a task section appears when at least one of its tasks is available
 * (its id is added as an ancestor), so a section with nothing for this user is not shown at all.
 */
export function computeGuideAvailablePanels(
  user: User,
  { forumEnabled }: { forumEnabled: boolean },
): GuidePanelId[] {
  const siteAdmin = isSiteAdmin(user)
  const subjectAdmin = isSubjectAdminForAny(user)
  const subjectOrSiteAdmin = siteAdmin || subjectAdmin
  // Same predicate the admin panel link uses: Site Admin, or any subject-grade assignment row
  // (Subject Admin or editing access) — see `canUseAdminPanel`'s own docblock in `access/index.ts`.
  const canEdit = canUseAdminPanel(user)
  const canUpload = canImportDecks(user)

  const availableLeaves: (GuidePanelId | false)[] = [
    'find.sign-in',
    'find.read',
    'find.favorites',
    'find.request-editing',

    'teach.kit',
    'teach.present',
    'teach.share',

    canEdit && 'adapt.edit-plan',
    canEdit && 'adapt.edit-presentation',
    canEdit && 'adapt.versions',
    canEdit && 'adapt.drafts',
    canEdit && 'adapt.compare',
    canEdit && 'adapt.writing',
    canEdit && forumEnabled && 'adapt.discuss-changes',

    'talk.messages',
    forumEnabled && 'talk.discussions',
    forumEnabled && 'talk.references',

    subjectOrSiteAdmin && 'manage.make-official',
    subjectOrSiteAdmin && 'manage.structure',
    subjectOrSiteAdmin && 'manage.access',
    // Site Admins use the full appoint/replace/remove controls, not the self-demotion handover flow.
    subjectAdmin && !siteAdmin && 'manage.handover',
    subjectOrSiteAdmin && 'manage.candidates',
    siteAdmin && 'manage.setup',
    siteAdmin && 'manage.accounts',
    siteAdmin && 'manage.import-teachers',
    siteAdmin && 'manage.passwords',
    siteAdmin && 'manage.roles',
    siteAdmin && 'manage.curriculum',
    // Same predicate as Manage's upload screen: Subject-grade administrators upload within their scope.
    canUpload && 'manage.upload',
    siteAdmin && 'manage.repair',
    siteAdmin && 'manage.delete',
    subjectOrSiteAdmin && 'manage.recently-deleted',
    subjectOrSiteAdmin && 'manage.usage',
    siteAdmin && 'manage.system',
    siteAdmin && 'manage.backups',
    siteAdmin && 'manage.update',
    siteAdmin && 'manage.discussions',
  ]

  return withAncestors([
    'who',
    ...availableLeaves.filter((id): id is GuidePanelId => id !== false),
    'role-notes',
  ])
}
