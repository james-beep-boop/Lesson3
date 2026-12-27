import type { CollectionConfig, CollectionSlug } from 'payload'

import { lessonBundleVersionCreate, lessonBundleVersionDelete } from '../access/versioning'
import {
  enforceVersionImmutable,
  versionUpdateGrantForFormRenderOnly,
} from '../access/versionImmutability'
import { canEditStructure, systemOnly } from '../access/bundle'
import { aresIdentityField } from '../fields/aresIdentity'
import { changedPlanPartFields, savedChangeFields } from '../fields/savedChange'
import { curationApprovalFields, protectCurationApproval } from '../fields/curationApproval'
import { versionAuthorField, versionNumberField } from '../fields/versionMetadata'
import { replacedAtField, versionRoundField } from '../fields/versionRound'
import { lessonBundleVersionRead } from '../lib/versionReadAccess'
import { planSeries } from '../lib/versionSeries'
import {
  enforceBundleVersionGeneratable,
  enforceOfficialNotDeletable,
  enforceVersionPlanConsistency,
  numberBundleVersionRows,
} from '../hooks/bundleVersion'
import {
  exportVersionDocEndpoint,
  exportVersionEndpoint,
  exportVersionPrepareEndpoint,
  exportVersionStatusEndpoint,
} from '../endpoints/exportVersion'
import {
  previewVersionEndpoint,
  previewVersionPdfEndpoint,
  previewVersionUnsavedEndpoint,
} from '../endpoints/previewVersion'
import {
  makeOfficialEndpoint,
  curationApprovalEndpoint,
  nextVersionEndpoint,
  saveAsNewEndpoint,
} from '../endpoints/versionEdit'
import { emailVersionEndpoint } from '../endpoints/emailVersion'
import { aresExportEndpoint } from '../endpoints/aresExport'
import { lessonOpenedEndpoint } from '../endpoints/lessonOpened'
import { cascadeDeleteVersionFavorites } from './Favorites'
import { cascadeDeleteVersionRecovery } from './EditRecovery'
import { recoveryEndpoints } from '../endpoints/recovery'
import { holdBeforeDelete, requireCompleteDelete } from '../hooks/deletedItems'
import { refreshMutationAuthority } from '../hooks/mutationAuthority'
import { MAX_LINEAGE, stampVersionLineage } from '../lib/combine/lineage'
import { combinePreviewEndpoint } from '../endpoints/combinePreview'
import {
  ancestryKeyFields,
  aresReleaseField,
  originInstallationField,
  releaseFingerprintField,
  worldwideIdField,
} from '../fields/identity'
import {
  collapseOnEntry,
  lessonEditableContentFields,
  lessonPlanDetailFields,
  structureCondition,
} from '../fields/lessonContent'

export const LessonBundleVersions: CollectionConfig = {
  slug: 'lesson-bundle-versions',
  // Edit-view cleanup (2026-07-18): "Duplicate" makes no sense here — every Save already writes a new
  // version (save-as-new), and a clone would land a provenance-less default 1.0.0 (systemOnly
  // semver/author) that collides on the unique (lessonPlan, semver) index. Denying it from ALL APIs
  // (not just hiding the button) is the honest guard. "Create New" is likewise gone (access.create is
  // denied — Payload gates both actions on create permission); Delete is promoted out of the native
  // kebab into an explicit LessonControls button, and the now-empty popup is hidden in custom.scss.
  disableDuplicate: true,
  // Invariant #4 backstop: semver is unique per plan and round. `nextSemverForPlan` computes the next
  // free patch on fork, but this compound unique index is the hard guarantee against a race (two
  // forks of the same source persisting concurrently). The round (issue 770) lets a replaced plan
  // start again at 1.0.0. `planSeries.semverIndex` names it for the conflict retry.
  indexes: [{ fields: ['lessonPlan', 'round', 'semver'], unique: true }],
  // User-facing name (IA redesign PR ③): the data-model word "bundle" never appears in the UI —
  // breadcrumbs/titles read "Lesson plan version".
  labels: { singular: 'Lesson plan version', plural: 'Lesson plan versions' },
  admin: {
    useAsTitle: 'title',
    group: 'Lesson plans',
    // No collection description: "Saving creates a new version. The original does not change." is
    // stated once in LessonControls' "Help" modal — a passive banner here duplicated it.
    components: {
      // IA redesign PR ③: no admin versions LIST — versions are reached from a lesson page (Edit)
      // or Manage (Your saved versions), so the list route redirects to Manage. The DOCUMENT view is
      // the editor and stays. Nav entry hidden in custom.scss (`nav-group-Lesson plans`).
      views: {
        list: { Component: '@/components/RedirectToManage#default' },
        edit: {
          default: { tab: { condition: () => false } },
          api: { tab: { condition: () => false } },
          versions: { tab: { condition: () => false } },
        },
      },
      // Working-copy edit-view controls: content preview (current form state, unsaved included —
      // SPEC §5) and per-export DOCX/PDF download (every retained version is inherently exportable —
      // SPEC §9, Official-version model).
      edit: {
        beforeDocumentControls: ['@/components/LessonControls/server#default'],
      },
    },
  },
  access: {
    read: lessonBundleVersionRead,
    create: lessonBundleVersionCreate,
    // NOT a write grant — one half of the immutability mechanism (renders the form editable; every
    // write it appears to allow is rejected by `enforceVersionImmutable` below). The pair lives,
    // deliberately colocated, in access/versionImmutability.ts — read its header before touching.
    update: versionUpdateGrantForFormRenderOnly,
    delete: lessonBundleVersionDelete,
  },
  hooks: {
    beforeOperation: [refreshMutationAuthority],
    beforeValidate: [
      numberBundleVersionRows,
      enforceVersionPlanConsistency,
      enforceBundleVersionGeneratable,
    ],
    // Stage 2 model: versions are IMMUTABLE — `enforceVersionImmutable` rejects every authenticated
    // in-place `update` (a stray/direct PATCH included); it pairs with the form-render-only update
    // grant above (see access/versionImmutability.ts). Authoring goes through the save-as-new
    // endpoint (a CREATE, applying the field-split + stale-check itself). `enforceVersionFieldSplit`
    // still exists for the preview endpoint's direct use; not wired here.
    beforeChange: [enforceVersionImmutable, protectCurationApproval, stampVersionLineage],
    // Retention: the Official version cannot be deleted (would orphan the plan pointer). Favorites
    // are per-version (§10) with a NOT NULL version FK — cascade them before the row goes; this
    // runs per row on bulk deletes too, so the plan-delete cascade path is covered here as well.
    beforeDelete: [
      enforceOfficialNotDeletable,
      holdBeforeDelete(
        'lesson-bundle-versions',
        cascadeDeleteVersionFavorites,
        cascadeDeleteVersionRecovery,
      ),
    ],
    afterOperation: [requireCompleteDelete],
  },
  endpoints: [
    // Edit recovery (SPEC §5): seven operations across five URL paths. Each re-authorizes on every call.
    ...recoveryEndpoints,
    // GET /:id/combine-preview?with=:otherId — Combine versions, read-only (SPEC §6).
    combinePreviewEndpoint,
    // GET /:id/export — serve-only download (idempotent). Warm → 200 .zip; cold → 409. SPEC §9.
    exportVersionEndpoint,
    // GET /:id/export/doc?doc=<tag> — serve ONE deliverable: PDF inline, DOCX attachment (T1).
    exportVersionDocEndpoint,
    // POST /:id/export — prepare: warm → 200 {ready}; cold → 202 + enqueue generateVersionArtifact.
    exportVersionPrepareEndpoint,
    // GET /:id/export/status?jobId=… — poll an enqueued export job.
    exportVersionStatusEndpoint,
    // GET /:id/preview — READ-gated HTML content view of the stored version (SPEC §5).
    previewVersionEndpoint,
    // POST /:id/preview — same gate; renders the editor's current UNSAVED working-copy state (SPEC §5).
    previewVersionUnsavedEndpoint,
    // POST /:id/preview-pdf?doc=<tag> — same gate; the FORMATTED (DOCX→PDF) view of the unsaved
    // working copy, ONE chosen deliverable, served inline (SPEC §5/§9).
    previewVersionPdfEndpoint,
    // POST /:id/save-as-new — save the editor's form content as a new candidate version (no pointer move).
    saveAsNewEndpoint,
    // GET /:id/next-version — the number that save would get now, for the save box (issue 1296).
    nextVersionEndpoint(planSeries),
    // POST /:id/make-official — point this version's plan at it (no content copy). Admin-gated.
    makeOfficialEndpoint,
    curationApprovalEndpoint(planSeries),
    // POST /:id/email — send the export zip to any address (READ-gated, daily-capped). SPEC §10.
    emailVersionEndpoint,
    // GET /:id/ares-export — download the version as ARES-format JSON (same shape as ingest input).
    aresExportEndpoint,
    // POST /:id/lesson-opened?lesson=<n> — the lesson page's beacon: count one opened lesson (issue 877).
    lessonOpenedEndpoint,
  ],
  fields: [
    ...curationApprovalFields,
    {
      name: 'setupFileDate',
      type: 'text',
      admin: { hidden: true },
      access: { create: () => false, update: () => false },
    },

    // Worldwide identity (2026-10-19, `fields/identity.ts`): not content — `DROP_KEYS` excludes both
    // from copies and comparisons, so a teacher's save gets a fresh uid and no release fingerprint.
    worldwideIdField(),
    releaseFingerprintField,
    originInstallationField(),
    aresReleaseField('aresReleaseId'),
    aresReleaseField('aresReleaseDate'),
    // A named R2 release can bind IDs to an existing version without changing its original release.
    aresIdentityField('aresIdentityReleaseId'),
    aresIdentityField('aresIdentityReleaseDate'),
    {
      name: 'lessonKeys',
      type: 'text',
      hasMany: true,
      access: { create: systemOnly, update: systemOnly },
      admin: { hidden: true },
    },
    {
      // ⚑ IDENTITY, NOT CONTENT — and it was a control that could not do what it offered. Save
      // sets both this and `subjectGrade` FROM THE SOURCE version and discards whatever the form
      // submitted (`SERVER_REL_KEYS` in `lib/versionContent.ts`: "never from the submission…
      // they carry no edit signal"). So a Subject Administrator was shown a dropdown over every
      // plan whose only possible effect was none. A control that silently ignores you is worse
      // than no control.
      //
      // `systemOnly` + hidden rather than deleted: the relationship IS the categorisation truth
      // (SPEC §5 — fixed at ingest), the column is indexed and required, and the save-as-new path
      // writes it under `overrideAccess`, which field access does not gate. Moving a version to
      // another plan or subject-grade is not an editing operation and has no route here by design.
      //
      // ⚑ Field `access` is safe HERE, unlike on the array subfields `storedNotEdited` wraps: the
      // array-nulling limitation that rule guards against (DECISIONS 2026-07-04) applies to optional
      // subfields inside open arrays, and these are required top-level relationships.
      name: 'lessonPlan',
      type: 'relationship',
      relationTo: 'lesson-plans' as CollectionSlug,
      required: true,
      index: true,
      access: { create: systemOnly, update: systemOnly },
      // No `position: 'sidebar'`: it named a slot a hidden field no longer occupies.
      admin: { hidden: true },
    },
    {
      // Provenance, not content: save-as-new stamps the actual source itself (a submitted value is
      // in its DROP_KEYS) via overrideAccess. System-set only — no authenticated create/update may
      // set or change it (before 2026-07-05 this rendered as an editable dropdown over EVERY version).
      name: 'sourceVersion',
      type: 'relationship',
      relationTo: 'lesson-bundle-versions' as CollectionSlug,
      access: { create: systemOnly, update: systemOnly },
      label: 'Based on version',
      admin: {
        position: 'sidebar',
        readOnly: true,
      },
    },
    {
      name: 'mergedFrom',
      type: 'relationship',
      relationTo: 'lesson-bundle-versions',
      access: { create: systemOnly, update: systemOnly },
      admin: { hidden: true },
    },
    {
      name: 'lineage',
      type: 'number',
      hasMany: true,
      maxRows: MAX_LINEAGE,
      access: { create: systemOnly, update: systemOnly },
      admin: { hidden: true },
    },
    // The same ancestry by worldwide key (2026-10-29), stamped with `lineage` by stampVersionLineage.
    ...ancestryKeyFields,
    // What a save changed, and why (issue 1296). Written only by `endpoints/versionEdit.ts`.
    ...savedChangeFields(changedPlanPartFields),
    versionAuthorField,
    versionNumberField,
    // Issue 770: the round this version is numbered in, and when an upload replaced it.
    versionRoundField(planSeries),
    replacedAtField,
    {
      // Read-only display of the native timestamps, relocated into the sidebar below Version (the
      // native "Last Modified / Created" row in the doc controls is hidden via custom.scss, scoped to
      // this collection). UI field → no DB column.
      name: 'timestampsDisplay',
      type: 'ui',
      admin: {
        position: 'sidebar',
        components: { Field: '@/components/VersionTimestamps#default' },
      },
    },
    {
      // Identity, same as `lessonPlan` above — see the ⚑ there for why this is system-only and
      // hidden rather than an editable relationship.
      name: 'subjectGrade',
      type: 'relationship',
      relationTo: 'subject-grades',
      required: true,
      index: true,
      access: { create: systemOnly, update: systemOnly },
      admin: { hidden: true },
    },
    /**
     * The administrator-only identity panel, so LESSONS is the first thing anyone scrolls to.
     *
     * ⚑ `collapsible`, not `group`: it omits `name`, so it introduces NO data key — `title`, `meta`
     * and `unit` stay exactly where they were in the stored shape and no migration is needed. The
     * regenerated `payload-types.ts` shows a key REORDER and nothing else, which is the evidence.
     *
     * ⚑ The condition here is a LAYOUT convenience — it stops a teacher being shown an empty shell.
     * It is NOT the authority: `meta` and `unit` carry the same gate themselves (see
     * `lessonPlanDetailFields`), deliberately, so the role rule survives any future re-layout. Do not
     * "de-duplicate" one of the two levels.
     *
     * ⚑ AND `title` IS NESTED HERE ON PURPOSE, which looks like a required field waiting to break a
     * save and is not. Payload's `addFieldStatePromise` exempts presentational containers (`row`,
     * `collapsible`, unnamed `group`) from its hidden short-circuit precisely so it can "recurse to
     * preserve child values without rendering" — read from the installed source 2026-08-25. So a
     * teacher's form carries the title it never draws. Hoisting `title` back out to the identity
     * fields with a bare `condition` of its own would look like a tidy-up and would move that
     * guarantee onto `applyEditorFieldSplit` alone.
     */
    {
      type: 'collapsible',
      label: 'Plan and sub-strand details',
      admin: {
        condition: structureCondition,
        initCollapsed: true,
      },
      fields: [
        // ⚑ `initCollapsed` ALONE DOES NOT HOLD THIS PANEL SHUT. Payload prefers a stored per-user
        // preference over it and rewrites that preference on every toggle, so an administrator who
        // opened this panel once got it opened on every later visit to the same document. Same defect
        // and same remedy as the two content panels — see `collapseOnEntry`.
        collapseOnEntry(),
        {
          name: 'title',
          type: 'text',
          label: 'Document title',
          required: true,
          access: { update: canEditStructure },
        },
        ...lessonPlanDetailFields,
      ],
    },
    ...lessonEditableContentFields,
  ],
}
