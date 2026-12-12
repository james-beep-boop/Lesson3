import type { PayloadRequest } from 'payload'

import { isSiteAdmin, isSubjectAdminFor } from '../../access'
import { canonicalJson } from '../../lib/canonicalJson'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import { sha256 } from '../lessonManifest'
import { loadOfficialPlans } from './plans'
import { recogniseFile, uploadKinds } from './registry'
import {
  addRow,
  planLabel,
  type UploadChoices,
  type UploadContext,
  type UploadInput,
  type UploadReport,
  type UploadRow,
} from './types'

export async function checkAresUpload(
  req: PayloadRequest,
  inputs: UploadInput[],
  digest: string,
  choices: UploadChoices,
  folder?: true,
) {
  const ctx: UploadContext = {
    req,
    folder,
    choices,
    rows: new Map(),
    plans: [],
    missing: [],
    refusedSets: new Map(),
    signatures: [],
    locks: { grades: [], plans: [], decks: [], versions: [] },
    missingDestination: false,
    write: [],
  }
  const matched = new Map<(typeof uploadKinds)[number], { file: UploadInput; kind: string }[]>()
  const recognised = new Map<string, Pick<UploadRow, 'kind' | 'format'>>()
  for (const file of inputs) {
    if (file.error || file.manifest) {
      addRow(ctx, file, {
        sentence: file.manifest
          ? 'List of the files in this ARES release. It is used to check them and is not kept.'
          : "This file couldn't be read.",
        status: file.error ? 'refused' : 'info',
        detail: file.error,
      })
      continue
    }
    const result = await recogniseFile(file)
    if (result.match) {
      const { entry, kind, format } = result.match
      recognised.set(file.id, { kind, format })
      const group = matched.get(entry) ?? []
      group.push({ file, kind })
      matched.set(entry, group)
    } else if (result.waiting) {
      addRow(ctx, file, {
        status: 'waiting',
        sentence:
          "This app can't read this kind of file yet. Ask your technician to update ARES Lesson Plans, then upload again.",
        detail: `${TECHNICAL_DETAILS} file kind ${result.waiting}.`,
      })
    } else {
      addRow(ctx, file, {
        status: result.ambiguous ? 'check' : 'unrecognised',
        sentence: result.ambiguous
          ? 'This file looks like more than one kind of ARES file, so it is not uploaded.'
          : "This isn't a known kind of ARES file, so it is not uploaded.",
        detail: result.reason?.slice(0, 1000),
      })
    }
  }

  if (uploadKinds.slice(1).some((kind) => matched.has(kind)))
    ctx.plans = await loadOfficialPlans(req)
  for (const entry of uploadKinds) {
    const files = matched.get(entry)
    if (!files) continue
    const allowed = files.filter(({ file }) => {
      if (!ctx.refusedSets.has(file.set)) return true
      addRow(ctx, file, {
        status: 'refused',
        sentence: "This file comes with a lesson set that couldn't be uploaded (see that row).",
      })
      return false
    })
    if (allowed.length) await entry.preflight(ctx, allowed)
    // When an uploaded release will become Official, it defines the lesson numbers in that plan.
    ctx.plans = [...new Map(ctx.plans.map((plan) => [plan.id, plan])).values()]
  }
  const rows = inputs.map((file) => ctx.rows.get(file.id)!)
  const plans = rows.some(({ picker }) => picker)
    ? ctx.plans
        .filter(
          (plan) =>
            plan.substrandId &&
            (isSiteAdmin(req.user) || isSubjectAdminFor(req.user, plan.subjectGrade ?? undefined)),
        )
        .map((plan) => ({ id: plan.id, label: planLabel(plan), lessons: plan.lessons }))
        .sort((a, b) => a.label.localeCompare(b.label) || a.id - b.id)
    : []
  const taxonomyDecided = choices.taxonomy !== undefined || !ctx.missing.length
  const missing = ctx.missing.map((item) => ({
    ...item,
    files: item.files.map((id) => ctx.rows.get(id)?.file ?? id),
  }))
  const checkToken = sha256(
    canonicalJson([
      digest,
      // Keep report wording and file kind out of the existing confirmation data.
      rows.map(({ display: _display, ...row }) => row),
      plans,
      missing,
      ctx.signatures,
      choices.taxonomy ?? null,
      choices.destinations,
    ]),
  )
  const report: UploadReport = {
    rows: rows.map(({ display, ...row }) => ({ ...row, ...recognised.get(row.id), ...display })),
    plans,
    missing,
    taxonomyDecided,
    checkToken,
  }
  return { ctx, report }
}
