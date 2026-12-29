import { ValidationError, type CollectionConfig } from 'payload'

import { systemOnly } from '../access/bundle'
import {
  enforceVersionImmutable,
  versionUpdateGrantForFormRenderOnly,
} from '../access/versionImmutability'
import { lessonBundleVersionCreate, lessonBundleVersionDelete } from '../access/versioning'
import { deckLinkChangeMessage, deckLinkChanges } from '../decks/linkCheck'
import { recordDeckChange } from '../decks/savedChange'
import { recordPlanLessonTitle } from '../decks/planLessonTitle'
import {
  comparableDeckContent,
  deckAidsFields,
  deckFieldErrors,
  deckFieldSplit,
  deckSpecFields,
} from '../decks/storage'
import { deckReleaseFingerprintField, stampDeckAncestry } from '../decks/versionIdentity'
import {
  deckLessonMinutesEndpoint,
  deckSaveFitRefusal,
  deckSlidePreviewEndpoint,
  savedDeckSlidePreviewEndpoint,
} from '../endpoints/deckSlidePreview'
import { deckRecoveryEndpoints } from '../endpoints/recovery'
import {
  nextVersionEndpoint,
  promoteVersionEndpoint,
  curationApprovalEndpoint,
  saveVersionEndpoint,
} from '../endpoints/versionEdit'
import { changedSlideFields, savedChangeFields } from '../fields/savedChange'
import { ancestryKeyFields, originInstallationField, worldwideIdField } from '../fields/identity'
import { curationApprovalFields, protectCurationApproval } from '../fields/curationApproval'
import { versionAuthorField, versionNumberField } from '../fields/versionMetadata'
import { replacedAtField, versionRoundField } from '../fields/versionRound'
import { holdBeforeDelete, requireCompleteDelete } from '../hooks/deletedItems'
import { refreshMutationAuthority } from '../hooks/mutationAuthority'
import { guardOfficialDeletion, guardVersionSubjectGrade } from '../hooks/versionSeries'
import { deckVersionRead } from '../lib/versionReadAccess'
import { deckSeries } from '../lib/versionSeries'
import { cascadeDeleteDeckVersionRecovery } from './EditRecovery'
import { cascadeDeleteDeckVersionFavorites } from './Favorites'

const fixed = { create: systemOnly, update: systemOnly }

export const DeckVersions: CollectionConfig = {
  slug: deckSeries.versions,
  labels: { singular: 'Presentation version', plural: 'Presentation versions' },
  lockDocuments: false,
  disableDuplicate: true,
  // Unique per presentation and round (issue 770); `deckSeries.semverIndex` names it.
  indexes: [{ fields: [deckSeries.parentKey, 'round', 'semver'], unique: true }],
  admin: {
    group: false,
    useAsTitle: 'semver',
    defaultColumns: ['deck', 'semver', 'author', 'updatedAt'],
    components: {
      views: {
        edit: {
          default: { tab: { condition: () => false } },
          api: { tab: { condition: () => false } },
          versions: { tab: { condition: () => false } },
        },
      },
      edit: {
        beforeDocumentControls: [
          {
            path: '@/components/LessonControls/server#default',
            serverProps: { versionCollection: deckSeries.versions },
          },
        ],
      },
    },
  },
  access: {
    read: deckVersionRead,
    create: lessonBundleVersionCreate,
    update: versionUpdateGrantForFormRenderOnly,
    delete: lessonBundleVersionDelete,
  },
  hooks: {
    beforeOperation: [refreshMutationAuthority],
    beforeValidate: [
      guardVersionSubjectGrade(deckSeries),
      ({ data, operation, req }) => {
        if (operation !== 'create' || !data) return data
        const errors = deckFieldErrors(data)
        if (errors.length) {
          throw new ValidationError({ collection: deckSeries.versions, errors }, req.t)
        }
        return data
      },
    ],
    beforeChange: [
      enforceVersionImmutable,
      protectCurationApproval,
      recordPlanLessonTitle,
      stampDeckAncestry,
    ],
    // ⚑ The same delete race as plans (`decks.official_version_id` is ON DELETE SET NULL). The lock and
    // its reasoning are the ⚑ on `guardOfficialDeletion` in hooks/versionSeries.ts; no deck test pins it yet.
    beforeDelete: [
      guardOfficialDeletion(deckSeries),
      holdBeforeDelete(
        'deck-versions',
        cascadeDeleteDeckVersionRecovery,
        cascadeDeleteDeckVersionFavorites,
      ),
    ],
    afterOperation: [requireCompleteDelete],
  },
  endpoints: [
    ...deckRecoveryEndpoints,
    saveVersionEndpoint(deckSeries, {
      policy: deckFieldSplit,
      validate: deckFieldErrors,
      compare: comparableDeckContent,
      refuse: (source, merged) => {
        const changes = deckLinkChanges(source.spec, merged.spec)
        return changes.length ? deckLinkChangeMessage(changes) : null
      },
      fits: deckSaveFitRefusal,
      recordChange: recordDeckChange,
    }),
    nextVersionEndpoint(deckSeries),
    promoteVersionEndpoint(deckSeries),
    curationApprovalEndpoint(deckSeries),
    deckSlidePreviewEndpoint,
    savedDeckSlidePreviewEndpoint,
    deckLessonMinutesEndpoint,
  ],
  fields: [
    ...curationApprovalFields,
    {
      name: 'aresReleaseDate',
      type: 'text',
      admin: { hidden: true },
      access: { create: () => false, update: () => false },
    },
    {
      name: 'setupFileDate',
      type: 'text',
      admin: { hidden: true },
      access: { create: () => false, update: () => false },
    },

    worldwideIdField(),
    originInstallationField(),
    deckReleaseFingerprintField,
    ...ancestryKeyFields.filter(({ name }) => name !== 'mergedFromKey'),
    {
      name: deckSeries.parentKey,
      label: 'Presentation',
      type: 'relationship',
      relationTo: deckSeries.parent,
      required: true,
      access: fixed,
      admin: { hidden: true },
    },
    {
      name: 'subjectGrade',
      type: 'relationship',
      relationTo: 'subject-grades',
      required: true,
      access: fixed,
      admin: { hidden: true },
    },
    {
      name: 'sourceVersion',
      type: 'relationship',
      relationTo: deckSeries.versions,
      access: fixed,
      label: 'Based on version',
      admin: { position: 'sidebar', readOnly: true },
    },
    // What a save changed, and why (issue 1295). Written only by `endpoints/versionEdit.ts`.
    ...savedChangeFields(changedSlideFields),
    versionAuthorField,
    versionNumberField,
    // Issue 770: the round this version is numbered in, and when an upload replaced it.
    versionRoundField(deckSeries),
    replacedAtField,
    {
      name: 'spec',
      type: 'group',
      label: 'Presentation',
      fields: deckSpecFields,
      // The slide-by-slide editor (issue 655) in place of the long nested form.
      admin: { components: { Field: '@/components/DeckEditor#default' } },
    },
    ...deckAidsFields,
    // Written by `recordPlanLessonTitle` (decks/planLessonTitle.ts) on create. Null for a deck made
    // before this field existed.
    {
      name: 'planLessonTitle',
      type: 'text',
      label: 'Lesson title when made',
      access: { ...fixed, read: systemOnly },
      admin: { hidden: true },
    },
  ],
}
