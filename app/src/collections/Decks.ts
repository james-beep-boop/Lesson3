import { APIError, type CollectionConfig } from 'payload'

import { canManageCurriculum, isStaffUser } from '../access'
import { systemOnly } from '../access/bundle'
import {
  canSetOfficialVersion,
  lessonPlanCreate,
  lessonPlanDelete,
  lessonPlanUpdate,
} from '../access/versioning'
import { downloadDeckEndpoint } from '../endpoints/downloadDeck'
import { emailDeckEndpoint } from '../endpoints/emailVersion'
import { manageRemovedDocumentEndpoint } from '../endpoints/manageRemovedDocument'
import { DECK_DOCUMENT_KINDS } from '../decks/spec'
import { aresIdentityField } from '../fields/aresIdentity'
import { worldwideIdField } from '../fields/identity'
import { parentRoundField } from '../fields/versionRound'
import { checkOfficialDeckLinks } from '../hooks/deckOfficialLinks'
import { retargetDeckFollowerFavorites } from '../hooks/lessonPlan'
import { holdDeletedItem } from '../lib/deletedItems'
import { requireCompleteDelete } from '../hooks/deletedItems'
import { refreshMutationAuthority } from '../hooks/mutationAuthority'
import {
  deleteSeriesVersions,
  guardOfficialPointer,
  notePointerUnsent,
} from '../hooks/versionSeries'
import { prewarmOfficialDeck } from '../jobs/prewarmDeckArtifacts'
import { recordOfficial } from '../lib/officialHistory'
import { relId } from '../lib/relId'
import { bindDeckOnCreate } from '../hooks/derivedDocumentAttachment'
import { deckSeries } from '../lib/versionSeries'
import type { User } from '../payload-types'

const fixed = { create: systemOnly, update: systemOnly }

export const Decks: CollectionConfig = {
  slug: deckSeries.parent,
  labels: { singular: 'Presentation', plural: 'Presentations' },
  lockDocuments: false,
  disableDuplicate: true,
  indexes: [{ fields: ['subjectGrade', 'substrandId', 'lessonNumber'], unique: true }],
  admin: {
    group: 'Curriculum',
    useAsTitle: 'title',
    defaultColumns: ['title', 'subjectGrade', 'substrandId', 'lessonNumber', 'officialVersion'],
    hidden: ({ user }) => !canManageCurriculum(user as User),
  },
  access: {
    read: ({ req }) => isStaffUser(req.user) && { lessonNumber: { exists: true } },
    create: lessonPlanCreate,
    update: lessonPlanUpdate,
    delete: lessonPlanDelete,
  },
  hooks: {
    beforeOperation: [
      ({ args, operation, overrideAccess, req }) => {
        if (operation === 'delete' && !overrideAccess && !isStaffUser(req.user))
          throw new APIError('Sign in to delete a presentation.', 401)
        return args
      },
      refreshMutationAuthority,
    ],
    // ⚑ This check runs FIRST and rejects any changed lesson plan, subject-grade, sub-strand or lesson
    // number outright. That is what makes the subject-grade disjunct in `guardOfficialPointer` below a
    // backstop rather than the thing catching a move: the same argument as plans'
    // `enforcePlanSubjectGradeImmutable` (hooks/lessonPlan.ts). The reasoning is the ⚑ on
    // `guardOfficialPointer` in hooks/versionSeries.ts. Keep this check ahead of it.
    beforeValidate: [
      bindDeckOnCreate,
      ({ data, originalDoc, operation }) => {
        if (operation !== 'update' || !data || !originalDoc) return data
        for (const field of [
          'lessonPlan',
          'subjectGrade',
          'substrandId',
          'lessonNumber',
          'lessonKey',
        ]) {
          if (!(field in data)) continue
          const normalize = field === 'lessonPlan' || field === 'subjectGrade' ? relId : String
          if (normalize(data[field]) !== normalize(originalDoc[field])) {
            throw new APIError('A presentation stays with the lesson it was uploaded for.', 400)
          }
        }
        return data
      },
      guardOfficialPointer(deckSeries),
      // After the pointer checks: a new Official must not move or drop a link (issue 655).
      checkOfficialDeckLinks,
    ],
    // A new Official version's slides are rendered in the background (issue 653).
    afterChange: [recordOfficial(deckSeries), retargetDeckFollowerFavorites, prewarmOfficialDeck],
    beforeDelete: [
      ({ id, req }) =>
        holdDeletedItem(req, 'decks', Number(id), (req) =>
          deleteSeriesVersions(req, deckSeries, id),
        ),
    ],
    afterOperation: [requireCompleteDelete],
  },
  endpoints: [
    downloadDeckEndpoint,
    emailDeckEndpoint,
    manageRemovedDocumentEndpoint('decks', 'post'),
    manageRemovedDocumentEndpoint('decks', 'delete'),
  ],
  fields: [
    worldwideIdField(),
    // Which round of versions is current (issue 770, `fields/versionRound.ts`).
    parentRoundField,
    { name: 'title', type: 'text', required: true, access: fixed },
    {
      name: 'lessonPlan',
      type: 'relationship',
      relationTo: 'lesson-plans',
      required: true,
      access: fixed,
    },
    {
      name: 'subjectGrade',
      type: 'relationship',
      relationTo: 'subject-grades',
      required: true,
      access: fixed,
    },
    { name: 'substrandId', type: 'text', label: 'Sub-strand ID', required: true, access: fixed },
    { name: 'lessonNumber', type: 'number', min: 1, access: fixed },
    { name: 'lessonKey', type: 'text', access: fixed, admin: { hidden: true } },
    {
      name: 'officialVersion',
      type: 'relationship',
      relationTo: deckSeries.versions,
      access: { update: canSetOfficialVersion },
      hooks: { beforeValidate: [notePointerUnsent] },
    },
    {
      name: 'importFingerprint',
      type: 'text',
      required: true,
      admin: { hidden: true },
      access: { ...fixed, read: systemOnly },
    },
    {
      // The permanent ARES IDs of this presentation's documents (issue 1201). Each version has its own
      // copy in `spec.documents`; these stay when that version is deleted.
      name: 'documents',
      type: 'group',
      admin: { hidden: true },
      access: { ...fixed, read: systemOnly },
      fields: DECK_DOCUMENT_KINDS.map(aresIdentityField),
    },
  ],
}
