import type { User } from '@/payload-types'

import { canImportDecks, isSiteAdmin, isSubjectAdminForAny } from '@/access'
import { canEditSomewhere } from '@/lib/editingTour'

import { withAncestors, type GuidePanelId } from './panelState'

/** The audience for the Manage colleagues tasks. Site administrators use the full access controls. */
export function manageColleaguesAudience(user: User): 'site' | 'sga' | undefined {
  if (isSiteAdmin(user)) return 'site'
  if (isSubjectAdminForAny(user)) return 'sga'
}

/**
 * The guide's detailed tasks follow the same capabilities as the app. The role explanations are
 * for people who can edit somewhere. A task section appears when at least one of its tasks is available
 * (its id is added as an ancestor), so a section with nothing for this user is not shown at all.
 */
export function computeGuideAvailablePanels(
  user: User,
  { forumEnabled }: { forumEnabled: boolean },
): GuidePanelId[] {
  const adminAudience = manageColleaguesAudience(user)
  const siteAdmin = adminAudience === 'site'
  const subjectOrSiteAdmin = adminAudience !== undefined
  const canEdit = canEditSomewhere(user)
  const canUpload = canImportDecks(user)

  const availableLeaves: (GuidePanelId | false)[] = [
    'find.sign-in',
    'find.read',
    'find.favorites',
    'find.request-editing',

    'materials.kit',
    'materials.present',
    'materials.share',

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
    forumEnabled && 'talk.most-discussed',
    // Edits, not posts, so it stays while Discussions are switched off.
    'talk.most-edited',

    subjectOrSiteAdmin && 'manage.make-official',
    subjectOrSiteAdmin && 'manage.structure',
    subjectOrSiteAdmin && 'manage.access',
    // Site Admins use the full appoint/replace/remove controls, not the self-demotion handover flow.
    adminAudience === 'sga' && 'manage.handover',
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
    subjectOrSiteAdmin && 'manage.document-cleanup',
    subjectOrSiteAdmin && 'manage.recently-deleted',
    siteAdmin && 'manage.replaced',
    subjectOrSiteAdmin && 'manage.usage',
    siteAdmin && 'manage.system',
    siteAdmin && 'manage.backups',
    siteAdmin && 'manage.update',
    siteAdmin && 'manage.discussions',
  ]

  return withAncestors([
    ...(canEdit ? (['who', 'role-notes'] as const) : []),
    ...availableLeaves.filter((id): id is GuidePanelId => id !== false),
  ])
}
