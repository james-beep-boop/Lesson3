import type { Payload, PayloadRequest } from 'payload'

import type { AresRelease } from './lessonManifest'
import type { AresPlanIdentity, PlanBinding } from './planIdentity'
import type { TaxonomyKey } from './taxonomy'
import type { IngestBundleData } from './toBundle'

/** A minimal Local-API request carrier (no user = trusted system path). */
/** A minimal Local-API request carrier — also the shape `prewarmVersionArtifacts` accepts. */
export type IngestReq = Partial<PayloadRequest> & { payload: Payload }

export interface IngestResult {
  file: string
  id: number
  title: string
  subjectGrade: number
  semver: string
  official: boolean
  /** 'identified' saves IDs on a retained version. A new plan starts at Official 1.0.0.
   * A revision creates the next major and may become Official after confirmation (SPEC §7). */
  action: 'created' | 'revised' | 'identified'
  /** Non-blocking deliverable warnings (e.g. missing FINAL_EXPLANATION / SUMMARY_TABLE). */
  warnings: string[]
  outcome?: 'officialMoved' | 'officialKept'
  previousSemver?: string | null
  releaseDate?: string | null
  reason?: string
}

/** A saved version that was given its lesson or document IDs. Its cached Word and PDF files were made without them. */
export type RestampedVersion = { id: number; official: boolean }

/** A Subject or SubjectGrade this upload created. */
export type CreatedTaxonomy = TaxonomyKey & { newSubject: boolean }
export type CreatedTaxonomyRecord = CreatedTaxonomy & { subjectId: number; subjectGradeId: number }

export type Prepared = {
  name: string
  label?: string
  release?: AresRelease
  setId?: string
  data: IngestBundleData
  /** Null = approved new taxonomy, created and filled in by `writePrepared`. */
  subjectGrade: number | null
  taxonomy: TaxonomyKey
  /** The sub-strand identity, for intra-batch duplicate detection. */
  substrandId: string
  /** Existing plan to attach to as the next major (SPEC §7 re-ingest), or null to create a new one. */
  existingPlanId: number | null
  binding: PlanBinding | null
  /** Occupants of this number when a file with IDs has no match by ID or name. */
  numberMatches?: number[]
  requires?: string[]
  identity: AresPlanIdentity | null
  warnings: string[]
  /** `releaseFingerprint(data)`, computed once: the release decision and the create both use it. */
  fingerprint: string
}

/**
 * One ingest input: a named source plus a thunk that produces its raw bundle. `extract` is
 * a thunk (not an eagerly-parsed object) so a parse failure is caught and AGGREGATED in
 * pre-flight alongside validation/taxonomy problems, rather than aborting the whole batch on
 * the first bad file. The thunk also lets each caller choose the safe parser: the CLI picks
 * by extension (`.js` AST / `.json` JSON.parse); the upload endpoint always uses
 * `extractAresJson`. Neither path ever executes the input.
 */
export type IngestItem = {
  name: string
  label?: string
  release?: AresRelease
  setId?: string
  extract: () => Record<string, unknown> | Promise<Record<string, unknown>>
}

export type IngestRejection = { file: string; error: string }
