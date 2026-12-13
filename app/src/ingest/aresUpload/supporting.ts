import { isSiteAdmin } from '../../access'
import { SUPPORTING_FILE_KINDS } from '../../lib/supportingFiles'
import { checkSupportingFiles, writeSupportingFile } from '../importSupportingFiles'
import { documentKey } from '../schoolSetup/plan'
import { sha256 } from '../lessonManifest'
import {
  isQuizDocument,
  matchSupportingFileName,
  parseSupportingFileName,
  type SupportingFileTarget,
} from '../supportingFileNames'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import type { SupportingDocument } from '../supportingFileInputs'
import { hasDocumentContent } from './inputs'
import { indexQuizStems, officialQuizFilePrefix, parseQuizList } from './quizLists'
import { addRow, lessonLabel, resolvedPlan, trackPlan, type UploadKind } from './types'

const unstoredQuizDocument = (path: string) => {
  if (!/\.(pptx|html)$/i.test(path)) return null
  const name = parseSupportingFileName(path.replace(/\.[^.]+$/, '.pdf'))
  return name && isQuizDocument(name.kind) ? name : null
}

export const supportingFiles: UploadKind = {
  checks: {
    'quick-check-list': ({ id, json }) => {
      if (parseQuizList(id, json)) return null
      return json && Object.hasOwn(json, 'quizSchemaVersion')
        ? { candidateError: 'The Quick Check list is missing unit or lesson details.' }
        : 'This file does not contain a Quick Check list.'
    },
    'supporting-file': async ({ path, bytes, json, document }) => {
      if (document) return null
      if (!json && unstoredQuizDocument(path)) return null
      const name = parseSupportingFileName(path)
      return name && (await hasDocumentContent(bytes, name.mimeType))
        ? null
        : 'Use an ARES supporting file name and a matching Word or PDF file.'
    },
  },
  async preflight(ctx, files) {
    if (!ctx.folder && !isSiteAdmin(ctx.req.user)) {
      for (const { file, kind } of files)
        addRow(ctx, file, {
          status: 'refused',
          denied: true,
          sentence: kind === 'quick-check-list' ? 'Quick Check list.' : 'Supporting document.',
          detail: 'Only a Site administrator can upload supporting files in bulk.',
        })
      return
    }

    const plans = new Map(ctx.plans.map((plan) => [plan.id, plan]))
    const units = new Map<string, typeof ctx.plans>()
    const targets = new Map<string, SupportingFileTarget[]>()
    const quizTargets = new Map<string, SupportingFileTarget[]>()
    for (const plan of plans.values()) {
      if (plan.unitId) units.set(plan.unitId, [...(units.get(plan.unitId) ?? []), plan])
      const target: SupportingFileTarget = {
        id: plan.id,
        title: plan.title,
        lessons: new Set(plan.lessons.map(({ number }) => number)),
        previousNumbers: plan.previousNumbers,
        quizListName: plan.lessonIds?.some(Boolean)
          ? plan.prefix
            ? `${plan.prefix}_quiz.json`
            : null
          : undefined,
      }
      if (plan.prefix) targets.set(plan.prefix, [...(targets.get(plan.prefix) ?? []), target])
      for (const prefix of new Set([plan.prefix, officialQuizFilePrefix(plan)])) {
        if (prefix) quizTargets.set(prefix, [...(quizTargets.get(prefix) ?? []), target])
      }
    }

    const lists = files.flatMap(({ file, kind }) =>
      kind === 'quick-check-list' ? [parseQuizList(file.id, file.json)!] : [],
    )
    const stems = indexQuizStems(lists)
    const filesById = new Map(files.map(({ file }) => [file.id, file]))
    const inputs = files.flatMap<SupportingDocument>(({ file, kind }) => {
      if (kind === 'quick-check-list') return []
      const name = parseSupportingFileName(file.path)
      if (name) {
        const contents = file.document ?? { bytes: file.bytes, hash: sha256(file.bytes) }
        return [{ file: file.id, name, ...contents }]
      }
      addRow(ctx, file, {
        status: 'info',
        sentence: 'Quick Check / Answer Key source file. Upload the Word or PDF copy instead.',
      })
      return []
    })
    const quizMatch = (name: (typeof inputs)[number]['name']) =>
      isQuizDocument(name.kind) ? stems.get(name.stem) : undefined
    const { pending, report } = await checkSupportingFiles(inputs, ctx.req, (name) => {
      const match = quizMatch(name)
      if (match === null) return { reason: 'More than one quiz-list entry matches this file name.' }
      if (!match) {
        const names =
          isQuizDocument(name.kind) && name.lessonNumber !== null ? quizTargets : targets
        return { ...matchSupportingFileName(name, names), lessonNumber: name.lessonNumber }
      }

      const { list, lesson } = match
      const candidates = units.get(list.unitId) ?? []
      if (candidates.length > 1)
        return {
          reason: `Two lesson plans here claim this sub-strand. Ask a Site administrator. ${TECHNICAL_DETAILS} unit ID ${list.unitId}.`,
        }
      const [plan] = candidates
      const index = plan?.lessonIds?.indexOf(lesson.lessonId) ?? -1
      const destination = plan?.lessons[index]
      if (plan && destination)
        return {
          target: plan,
          lessonNumber: destination.number,
          lessonKey: `ares:${lesson.lessonId}`,
        }

      const prefixMatches = quizTargets.get(name.prefix) ?? []
      const other = ctx.plans.find((other) => other.lessonIds?.includes(lesson.lessonId))
      if (other || (prefixMatches.length === 1 && prefixMatches[0].id !== plan?.id))
        return {
          reason: `This file belongs to a different sub-strand from its lesson plan here. Ask whoever made the files. ${TECHNICAL_DETAILS} quiz list unit ID ${list.unitId}, lesson ID ${lesson.lessonId}.`,
        }
      if (!plan)
        return {
          reason: `Its sub-strand isn't in this app yet. Upload its lesson plan first, or in the same upload. ${TECHNICAL_DETAILS} quiz list unit ID ${list.unitId}.`,
        }
      return {
        reason: `Its lesson isn't in this app's lesson plan. Upload the newer lesson plan first. ${TECHNICAL_DETAILS} lesson ID ${lesson.lessonId}.`,
      }
    })

    const namesById = new Map(inputs.map(({ file, name }) => [file, name]))
    const placed = new Map<string, number>()
    for (const row of report.rows) {
      const file = filesById.get(row.file)!
      if (row.status === 'unmatched') {
        addRow(ctx, file, {
          status: 'check',
          sentence: 'Supporting document.',
          detail: row.reason,
        })
        continue
      }
      const { lessonPlan, lessonNumber, lessonKey, kind } = row.attachment
      const plan = plans.get(lessonPlan)!
      const name = namesById.get(row.file)!
      ctx.setup?.matches(file.id, {
        kind: 'document',
        plan,
        lesson: lessonNumber,
        name: documentKey(kind, name.mimeType),
      })
      const quiz = quizMatch(name)
      if (quiz) placed.set(quiz.list.file, (placed.get(quiz.list.file) ?? 0) + 1)
      const title = plan.lessons.find(({ number }) => number === lessonNumber)?.title
      trackPlan(ctx, plan)
      ctx.signatures.push([plan.id, plan.official, plan.from, lessonNumber, lessonKey, kind])
      const label =
        SUPPORTING_FILE_KINDS.find(({ value }) => value === kind)?.label ?? 'supporting file'
      addRow(ctx, file, {
        status: row.status === 'alreadyHere' ? 'unchanged' : 'new',
        sentence: `${label[0].toUpperCase()}${label.slice(1)} for ${lessonLabel(plan, lessonNumber)}.`,
        detail:
          row.reason ??
          (row.status === 'alreadyHere'
            ? 'You already have this file. Nothing changes.'
            : undefined),
        warnings:
          quiz && quiz.lesson.title !== title
            ? ['The titles differ. The plan may be newer or older than this Quick Check.']
            : [],
        requires: plan.from ? [plan.from] : [],
      })
    }
    for (const list of lists) {
      const candidates = units.get(list.unitId) ?? []
      const count = placed.get(list.file) ?? 0
      const sentence = `Quick Check list for ${list.substrandName}.`
      addRow(
        ctx,
        filesById.get(list.file)!,
        candidates.length === 1
          ? {
              status: 'info',
              sentence: `${sentence} It finds the lesson for ${count} ${count === 1 ? 'file' : 'files'} in this upload. It is not kept.`,
            }
          : {
              status: 'check',
              sentence,
              detail: candidates.length
                ? `Two lesson plans here claim this sub-strand. Ask a Site administrator. ${TECHNICAL_DETAILS} unit ID ${list.unitId}.`
                : `Its sub-strand isn't in this app yet. Upload its lesson plan first, or in the same upload. ${TECHNICAL_DETAILS} quiz list unit ID ${list.unitId}.`,
            },
      )
    }
    ctx.write.push(async (tx, selected) => {
      for (const { input, attachment } of pending) {
        if (!selected.has(input.file)) continue
        const { plan } = resolvedPlan(tx, plans.get(attachment.lessonPlan)!)
        const file = filesById.get(input.file)!
        const doc = await writeSupportingFile(
          tx.req,
          { ...attachment, lessonPlan: plan },
          input,
          tx.written,
          {
            aresReleaseDate: file.release?.date,
            setupFileDate: file.setupFileDate,
          },
        )
        const replaced = ctx.setup?.replaceDocuments?.get(input.file)
        if (replaced?.length) (tx.documents ??= []).push({ kept: doc.id, replaced })
      }
    })
  },
}
