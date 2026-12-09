import { isSiteAdmin } from '../../access'
import { SUPPORTING_FILE_KINDS } from '../../lib/supportingFiles'
import { checkSupportingFiles, writeSupportingFile } from '../importSupportingFiles'
import { sha256 } from '../lessonManifest'
import { parseSupportingFileName, type SupportingFileTarget } from '../supportingFileNames'
import { hasDocumentContent } from './inputs'
import { addRow, lessonLabel, resolvedPlan, trackPlan, type UploadKind } from './types'

export const supportingFiles: UploadKind = {
  checks: {
    'supporting-file': async ({ path, bytes }) => {
      const name = parseSupportingFileName(path)
      return name && (await hasDocumentContent(bytes, name.mimeType))
        ? null
        : 'Use an ARES supporting file name and a matching Word or PDF file.'
    },
  },
  async preflight(ctx, files) {
    if (!ctx.folder && !isSiteAdmin(ctx.req.user)) {
      for (const { file } of files)
        addRow(ctx, file, {
          status: 'refused',
          denied: true,
          sentence: 'This appears to be an ARES supporting file.',
          detail: 'Only a site administrator can upload a set of supporting files.',
        })
      return
    }

    const plans = new Map(ctx.plans.map((plan) => [plan.id, plan]))
    const targets = new Map<string, SupportingFileTarget[]>()
    for (const plan of plans.values()) {
      if (!plan.prefix) continue
      const target = {
        id: plan.id,
        title: plan.title,
        lessons: new Set(plan.lessons.map(({ number }) => number)),
        previousNumbers: plan.previousNumbers,
      }
      targets.set(plan.prefix, [...(targets.get(plan.prefix) ?? []), target])
    }

    const inputs = files.map(({ file }) => ({
      file: file.id,
      name: parseSupportingFileName(file.path)!,
      bytes: file.bytes,
      hash: sha256(file.bytes),
    }))
    const { pending, report } = await checkSupportingFiles(inputs, ctx.req, targets)
    for (const row of report.rows) {
      const file = files.find(({ file }) => file.id === row.file)!.file
      if (row.status === 'unmatched') {
        addRow(ctx, file, {
          status: 'check',
          sentence: 'This appears to be an ARES supporting file.',
          detail: row.reason,
        })
        continue
      }
      const { lessonPlan, lessonNumber, kind } = row.attachment
      const plan = plans.get(lessonPlan)!
      trackPlan(ctx, plan)
      ctx.signatures.push([plan.id, plan.official, plan.from, lessonNumber, kind])
      const label =
        SUPPORTING_FILE_KINDS.find(({ value }) => value === kind)?.label ?? 'supporting file'
      addRow(ctx, file, {
        status: row.status === 'alreadyHere' ? 'unchanged' : 'new',
        sentence: `This appears to be the ${label} for ${lessonLabel(plan, lessonNumber)}.`,
        detail:
          row.reason ?? (row.status === 'alreadyHere' ? 'This file is already here.' : undefined),
        requires: plan.from ? [plan.from] : [],
      })
    }
    ctx.write.push(async (tx, selected) => {
      for (const { input, attachment } of pending) {
        if (!selected.has(input.file)) continue
        const { plan } = resolvedPlan(tx, plans.get(attachment.lessonPlan)!)
        await writeSupportingFile(tx.req, { ...attachment, lessonPlan: plan }, input, tx.written)
      }
    })
  },
}
