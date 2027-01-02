import { basename } from 'node:path'
import type { PayloadRequest } from 'payload'

import { canonicalJson } from '../../lib/canonicalJson'
import { PRODUCT_NAME } from '../../lib/productName'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import { claimedDocumentIds } from '../documentIdentity'
import { sha256 } from '../lessonManifest'
import type { PlanUpdate } from '../releaseDecision'
import { deckFileKey, presentationName } from './deckMatching'
import { isBuildLogFile } from './inputs'
import { loadOfficialPlans } from './plans'
import { recogniseFile, uploadKinds } from './registry'
import {
  addRow,
  mayUploadTo,
  planLabel,
  shortFileName,
  type PlanDestination,
  type UploadChoices,
  type UploadContext,
  type UploadInput,
  type UploadReport,
  type UploadRow,
} from './types'

// A presentation's own file (`L09.spec.json`) that couldn't be read: the review groups these.
function unreadableDeck(file: UploadInput) {
  return /^L\d+\.spec\.json$/i.test(basename(file.path))
    ? { display: { unreadable: presentationName(file.path), companionKey: deckFileKey(file) } }
    : {}
}

export async function checkAresUpload(
  req: PayloadRequest,
  inputs: UploadInput[],
  digest: string,
  choices: UploadChoices,
  {
    officialPlans,
    ...options
  }: Pick<UploadContext, 'folder' | 'setup' | 'createdHere' | 'background'> & {
    officialPlans?: readonly PlanDestination[]
  } = {},
) {
  const ctx: UploadContext = {
    ...options,
    req,
    choices,
    rows: new Map(),
    plans: [],
    missing: [],
    refusedSets: new Map(),
    signatures: [],
    claimedIds: new Set(),
    locks: { grades: [], plans: [], decks: [] },
    missingDestination: false,
    write: [],
  }
  const matched = new Map<(typeof uploadKinds)[number], { file: UploadInput; kind: string }[]>()
  const recognised = new Map<string, Pick<UploadRow, 'kind' | 'format'>>()
  for (const file of inputs) {
    if (isBuildLogFile(file.path)) {
      addRow(ctx, file, {
        status: 'info',
        sentence: 'Build log. ARES writes it while it makes a presentation. It is not kept.',
        display: { skipped: 'build-log' },
      })
      continue
    }
    // The list of files carries the reason a lesson set was refused; its other files point to it.
    if (file.refusedSet) {
      addRow(ctx, file, {
        status: 'refused',
        sentence: `This file comes with a lesson set that couldn't be uploaded (see ${shortFileName(file.refusedSet)}).`,
      })
      continue
    }
    if (file.error || file.manifest) {
      addRow(ctx, file, {
        sentence: file.manifest
          ? file.error
            ? 'List of the files in this ARES release. The lesson set was not uploaded.'
            : 'List of the files in this ARES release. It is used to check them and is not kept.'
          : "This file couldn't be read.",
        status: file.error ? 'refused' : 'info',
        detail: file.error,
        ...(!file.manifest && unreadableDeck(file)),
      })
      continue
    }
    const result = await recogniseFile(file)
    for (const id of claimedDocumentIds(file.json)) ctx.claimedIds.add(id)
    if (result.match) {
      const { entry, kind, format } = result.match
      recognised.set(file.id, { kind, format })
      if (kind === 'lesson-plan' && file.documentConflict) {
        addRow(ctx, file, {
          status: 'refused',
          sentence: 'Lesson plan.',
          detail: file.documentConflict,
          display: { heldById: true },
        })
        continue
      }
      const group = matched.get(entry) ?? []
      group.push({ file, kind })
      matched.set(entry, group)
    } else if (result.waiting) {
      addRow(ctx, file, {
        status: 'waiting',
        sentence: `This app can't read this kind of file yet. Ask your technician to update ${PRODUCT_NAME}, then upload again.`,
        detail: `${TECHNICAL_DETAILS} file kind ${result.waiting}.`,
      })
    } else {
      addRow(ctx, file, {
        status: result.ambiguous ? 'check' : 'unrecognised',
        sentence: result.ambiguous
          ? 'This file looks like more than one kind of ARES file, so it is not uploaded.'
          : "This isn't a known kind of ARES file, so it is not uploaded.",
        detail: result.reason?.slice(0, 1000),
        ...unreadableDeck(file),
      })
    }
  }

  if (ctx.setup?.plans) ctx.plans = ctx.setup.plans
  else if (uploadKinds.slice(1).some((kind) => matched.has(kind)))
    ctx.plans = officialPlans ? [...officialPlans] : await loadOfficialPlans(req)
  for (const entry of uploadKinds) {
    const files = matched.get(entry)
    if (!files) continue
    const allowed = files.filter(({ file }) => {
      if (!ctx.refusedSets.has(file.set)) return true
      // The lesson plan rows of the set carry the reason.
      const source = inputs.find(
        (other) => other.set === file.set && ctx.rows.get(other.id)?.status === 'refused',
      )
      addRow(ctx, file, {
        status: 'refused',
        sentence: `This file comes with a lesson set that couldn't be uploaded (see ${source ? shortFileName(source.file) : 'its lesson plan'}).`,
      })
      return false
    })
    if (allowed.length) await entry.preflight(ctx, allowed)
    // When an uploaded release will become Official, it defines the lesson numbers in that plan.
    ctx.plans = [...new Map(ctx.plans.map((plan) => [plan.id, plan])).values()]
  }
  const rows = inputs.map((file) => ctx.rows.get(file.id)!)
  const plans =
    ctx.background || rows.some(({ picker }) => picker)
      ? ctx.plans
          .filter(
            (plan) =>
              plan.substrandId && mayUploadTo(ctx, plan.subjectGrade, { allowFolder: false }),
          )
          .map((plan) => ({ id: plan.id, label: planLabel(plan), lessons: plan.lessons }))
          .sort((a, b) => a.label.localeCompare(b.label) || a.id - b.id)
      : []
  const taxonomyDecided = choices.taxonomy !== undefined || !ctx.missing.length
  const missing = ctx.missing.map((item) => ({
    ...item,
    files: item.files.map((id) => ctx.rows.get(id)?.file ?? id),
  }))
  const checked = sha256(
    canonicalJson([
      digest,
      // Keep report wording and file kind out of the existing confirmation data.
      rows.map(({ display: _display, ...row }) => row),
      // The background job makes other units' plans available as it goes. Only actual
      // destinations (in the rows and signatures) bind the import, not the picker catalogue.
      ctx.background ? null : plans,
      missing,
      ctx.signatures,
      choices.taxonomy ?? null,
      choices.destinations,
    ]),
  )
  const choice = choices.planUpdate ?? 'add-version'
  const tokenFor = (mode: PlanUpdate) => sha256(canonicalJson([checked, mode]))
  const report: UploadReport = {
    rows: rows.map(({ display, ...row }) => ({
      ...row,
      ...recognised.get(row.id),
      ...display,
      ...(row.planUpdate ? { detail: row.planUpdate.details[choice] } : {}),
    })),
    plans,
    missing,
    taxonomyDecided,
    checkToken: tokenFor(choice),
    ...(rows.some((row) => row.planUpdate)
      ? {
          planUpdateCheckTokens: {
            replace: tokenFor('replace'),
            'add-version': tokenFor('add-version'),
          },
        }
      : {}),
  }
  return { ctx, report, tokenFor }
}
