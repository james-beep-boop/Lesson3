/**
 * The guide's small, closed panel vocabulary and incoming deep-link parser.
 *
 * Guide links only need to open a known panel and optionally focus one known task. Panel toggles
 * remain local UI state; the guide does not mirror every click into browser history.
 *
 * The sections follow tasks (issue 742, owner decision 2026-12-11). The ids of the earlier role-based
 * sections still arrive from bookmarks and other pages, so {@link LEGACY_PANEL_IDS} maps each one to
 * where its content lives now.
 */
export const GUIDE_PANEL_IDS = [
  'who',
  'find',
  'find.sign-in',
  'find.read',
  'find.favorites',
  'find.request-editing',
  'teach',
  'teach.kit',
  'teach.present',
  'teach.share',
  'adapt',
  'adapt.edit-plan',
  'adapt.edit-presentation',
  'adapt.versions',
  'adapt.drafts',
  'adapt.compare',
  'adapt.writing',
  'adapt.discuss-changes',
  'talk',
  'talk.messages',
  'talk.discussions',
  'talk.references',
  'manage',
  'manage.make-official',
  'manage.candidates',
  'manage.structure',
  'manage.access',
  'manage.handover',
  'manage.first-admin',
  'manage.accounts',
  'manage.import-teachers',
  'manage.passwords',
  'manage.roles',
  'manage.curriculum',
  'manage.upload',
  'manage.repair',
  'manage.delete',
  'manage.recently-deleted',
  'manage.system',
  'manage.backups',
  'manage.discussions',
  'role-notes',
] as const

export type GuidePanelId = (typeof GUIDE_PANEL_IDS)[number]

/**
 * The role-based ids used before issue 742. A task maps to the panel that now holds its content. A
 * former top-level section maps to every section its tasks moved to, so `?open=teachers` still opens
 * all the teacher tasks; as an `?at=` target it focuses the first.
 */
export const LEGACY_PANEL_IDS: Readonly<Record<string, readonly GuidePanelId[]>> = {
  teachers: ['find', 'teach', 'talk'],
  'teachers.sign-in': ['find.sign-in'],
  'teachers.find-read': ['find.read'],
  'teachers.favorites': ['find.favorites'],
  'teachers.documents': ['teach.share'],
  'teachers.messages': ['talk.messages'],
  'teachers.discussions': ['talk.discussions'],
  'teachers.discussion-references': ['talk.references'],
  'teachers.request-editing': ['find.request-editing'],
  editing: ['adapt'],
  'editing.open-edit': ['adapt.edit-plan'],
  'editing.save': ['adapt.edit-plan'],
  'editing.saved-versions': ['adapt.compare'],
  'editing.recovery': ['adapt.drafts'],
  'editing.compare': ['adapt.compare'],
  'editing.discuss-changes': ['adapt.discuss-changes'],
  'editing.writing': ['adapt.writing'],
  'subject-admins': ['manage'],
  'subject-admins.promote': ['manage.make-official'],
  'subject-admins.structure': ['manage.structure'],
  'subject-admins.access': ['manage.access'],
  'subject-admins.handover': ['manage.handover'],
  'subject-admins.candidates': ['manage.candidates'],
  'site-admins': ['manage'],
  'site-admins.first-admin': ['manage.first-admin'],
  'site-admins.accounts': ['manage.accounts'],
  'site-admins.import-teachers': ['manage.import-teachers'],
  'site-admins.passwords': ['manage.passwords'],
  'site-admins.roles': ['manage.roles'],
  'site-admins.curriculum': ['manage.curriculum'],
  'site-admins.upload': ['manage.upload'],
  'site-admins.repair': ['manage.repair'],
  'site-admins.delete': ['manage.delete'],
  'site-admins.system': ['manage.system'],
  'site-admins.backups': ['manage.backups'],
  'site-admins.discussions': ['manage.discussions'],
}

const GUIDE_PANEL_ID_SET: ReadonlySet<string> = new Set(GUIDE_PANEL_IDS)

export function isGuidePanelId(value: string): value is GuidePanelId {
  return GUIDE_PANEL_ID_SET.has(value)
}

/** The current panels an incoming id names: itself, its replacements, or none. */
function resolveId(value: string): readonly GuidePanelId[] {
  if (isGuidePanelId(value)) return [value]
  return Object.hasOwn(LEGACY_PANEL_IDS, value) ? LEGACY_PANEL_IDS[value]! : []
}

export function parentOf(id: GuidePanelId): GuidePanelId | null {
  const dot = id.indexOf('.')
  return dot === -1 ? null : (id.slice(0, dot) as GuidePanelId)
}

export function withAncestors(ids: Iterable<GuidePanelId>): GuidePanelId[] {
  const open = new Set<GuidePanelId>()
  for (const id of ids) {
    open.add(id)
    const parent = parentOf(id)
    if (parent) open.add(parent)
  }
  return GUIDE_PANEL_IDS.filter((id) => open.has(id))
}

/** Next has already parsed the query string, so a single key is either absent, one value, or many. */
function asArray(value: string | string[] | undefined): string[] {
  return value == null ? [] : Array.isArray(value) ? value : [value]
}

export function resolveGuidePanelState(
  searchParams: Record<string, string | string[] | undefined> | undefined,
  available: readonly GuidePanelId[],
): { open: GuidePanelId[]; focusTarget: GuidePanelId | null } {
  const allowed = new Set(available)
  const requested = asArray(searchParams?.open)
    .flatMap((value) => value.split(','))
    .flatMap((value) => resolveId(value.trim()))
    .filter((id) => allowed.has(id))

  const rawTarget = asArray(searchParams?.at)[0]
  const focusTarget = rawTarget
    ? (resolveId(rawTarget).find((id) => allowed.has(id)) ?? null)
    : null
  if (focusTarget) requested.push(focusTarget)

  return { open: withAncestors(requested), focusTarget }
}
