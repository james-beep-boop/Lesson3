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
  'materials',
  'materials.kit',
  'materials.present',
  'materials.share',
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
  'talk.most-discussed',
  'talk.most-edited',
  'manage',
  'manage.make-official',
  'manage.candidates',
  'manage.structure',
  'manage.access',
  'manage.handover',
  'manage.setup',
  'manage.accounts',
  'manage.import-teachers',
  'manage.passwords',
  'manage.roles',
  'manage.curriculum',
  'manage.upload',
  'manage.repair',
  'manage.delete',
  'manage.document-cleanup',
  'manage.recently-deleted',
  'manage.replaced',
  'manage.usage',
  'manage.system',
  'manage.backups',
  'manage.update',
  'manage.discussions',
  'role-notes',
] as const

export type GuidePanelId = (typeof GUIDE_PANEL_IDS)[number]

/**
 * Ids from before a rename, most of them the role-based ones used before issue 742. Each maps to
 * every panel that now holds part of its content, so an old link opens all of them, with `?open=` and
 * `?at=` alike: `?open=teachers` opens all the teacher sections, `?at=editing.save` opens the four
 * panels its text was split into. An `?at=` target focuses the first of them the reader can see.
 */
export const LEGACY_PANEL_IDS: Readonly<Record<string, readonly GuidePanelId[]>> = {
  teachers: ['find', 'materials', 'talk'],
  'teachers.sign-in': ['find.sign-in'],
  'teachers.find-read': ['find.read'],
  'teachers.favorites': ['find.favorites'],
  // Its download and presentation steps moved to their own panel.
  'teachers.documents': ['materials.share', 'materials.present'],
  'teachers.messages': ['talk.messages'],
  'teachers.discussions': ['talk.discussions'],
  'teachers.discussion-references': ['talk.references'],
  'teachers.request-editing': ['find.request-editing'],
  // "Teach a lesson" until issue 1449.
  teach: ['materials'],
  'teach.kit': ['materials.kit'],
  'teach.present': ['materials.present'],
  'teach.share': ['materials.share'],
  editing: ['adapt'],
  'editing.open-edit': ['adapt.edit-plan'],
  // Saving, presentation editing, saved versions and Recently deleted all lived in this one panel.
  'editing.save': [
    'adapt.edit-plan',
    'adapt.edit-presentation',
    'adapt.drafts',
    'manage.recently-deleted',
  ],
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
  'site-admins.first-admin': ['manage.setup'],
  'manage.first-admin': ['manage.setup'],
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

function isGuidePanelId(value: string): value is GuidePanelId {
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
  const targets = rawTarget ? resolveId(rawTarget).filter((id) => allowed.has(id)) : []
  const focusTarget = targets[0] ?? null
  requested.push(...targets)

  return { open: withAncestors(requested), focusTarget }
}
