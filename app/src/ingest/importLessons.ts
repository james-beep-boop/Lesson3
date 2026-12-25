/** Trusted server-folder import. The shell operator supplies approval and no messages are sent. */
import { createLocalReq, type Payload } from 'payload'

import { restoreAfterDelete } from '../lib/deletedItemsCopy'
import { deletedItemsRetentionDays } from '../lib/deletedItemsRetention'
import { checkAresUpload } from './aresUpload/check'
import { commitAresUpload, staleUpload } from './aresUpload/commit'
import { indexAresFolder, indexedReleaseRefusal } from './aresUpload/folder'
import { notKeptLines, placementCounts, placementLine } from './aresUpload/reviewGroups'
import { selectedRows } from './aresUpload/selection'
import type { UploadChoices, UploadRow } from './aresUpload/types'
import { IngestError } from './errors'
import { LessonSetRefused } from './lessonManifest'
import type { PlanUpdate } from './releaseDecision'

type ImportIO = {
  yes: boolean
  planUpdate?: PlanUpdate
  ask: (question: string, defaultYes: boolean) => Promise<boolean>
  print: (line: string) => void
}

const reasons = (rows: UploadRow[]) =>
  rows.map(({ file, detail, sentence }) => `${file}: ${detail ?? sentence}`).join(' / ')

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function importLessons(
  payload: Payload,
  directory: string,
  io: ImportIO,
): Promise<number> {
  let folder
  try {
    const req = await createLocalReq({}, payload)
    folder = await indexAresFolder(req, directory)
    const refusal = await indexedReleaseRefusal(req, folder, true)
    if (refusal) throw new LessonSetRefused(refusal)
  } catch (error) {
    io.print(message(error))
    return error instanceof LessonSetRefused ? 3 : 1
  }
  if (folder.warnings.length) io.print(folder.warnings.join(' / '))
  let exitCode = 0
  for (const unit of folder.units) {
    const print = (status: string) => io.print(`${unit.label}: ${status}`.replace(/[\r\n]+/g, ' '))
    try {
      const req = await createLocalReq({}, payload)
      const choices: UploadChoices = {
        destinations: {},
        replace: [],
        replaceAll: false,
        planUpdate: io.planUpdate,
      }
      const makeCheck = async () => {
        const { inputs, digest } = await folder.readUnit(unit)
        return checkAresUpload(req, inputs, digest, choices, { folder: true })
      }
      let checked = await makeCheck()
      if (!checked.report.taxonomyDecided) {
        choices.taxonomy = []
        for (const { subject, grade, similarTo } of checked.report.missing) {
          const similar = similarTo.length ? ` Similar names: ${similarTo.join(', ')}.` : ''
          const accept = io.yes
            ? !similar
            : await io.ask(`Create ${subject}, Grade ${grade}?${similar}`, !similar)
          if (accept) choices.taxonomy.push({ subject, grade })
        }
        if (!choices.taxonomy.length) {
          const similar = checked.report.missing.flatMap(({ similarTo }) => similarTo)
          print(
            io.yes && similar.length
              ? `refused. Similar subject names already exist: ${[...new Set(similar)].join(', ')}.`
              : 'refused. The subject and grade were not approved.',
          )

          exitCode ||= io.yes ? 2 : 4
          continue
        }
        checked = await makeCheck()
      }

      const rows = checked.report.rows
      const rejected = rows.filter(
        ({ status }) => status === 'refused' || status === 'check' || status === 'unrecognised',
      )
      // As in the web upload, a document left out because of its ARES ID holds back nothing else.
      const refused = rejected.filter(({ heldById }) => !heldById)
      const held = rejected.filter(({ heldById }) => heldById)
      if (refused.length) {
        print(`refused. ${reasons(rejected)}`)
        if (checked.ctx.refusedSets.size) return 3
        exitCode ||= 2
        continue
      }
      if (held.length) exitCode ||= 2
      const notes = rows.flatMap((row) => [
        ...(row.olderRelease || row.status === 'waiting' ? [reasons([row])] : []),
        ...(row.warnings ?? []).map((warning) => `${row.file}: ${warning}`),
      ])
      if (held.length) notes.push(`Not imported: ${reasons(held)}`)
      notes.push(...notKeptLines(rows))
      const placement = placementLine(placementCounts(rows))
      if (placement) notes.push(placement)
      // A document from an older release than the copy here is kept out: its note says so.
      const replacements = rows.filter(
        ({ status, olderRelease }) => status === 'replace' && !olderRelease,
      )
      const individual = replacements.filter((row) => row.individual)
      if (io.yes && individual.length) {
        print(`refused. Confirm these changes one at a time without --yes. ${reasons(individual)}`)
        exitCode ||= 4
        continue
      }
      const bulk = replacements.filter((row) => !row.individual)
      // A replaced plan or presentation deletes nothing (issue 772); an older picture still goes.
      const restoreNote = bulk.some((row) => row.kind !== 'lesson-plan' && !row.planUpdate)
        ? ` ${restoreAfterDelete(deletedItemsRetentionDays)}`
        : ''
      const confirmed =
        io.yes ||
        !bulk.length ||
        (await io.ask(
          `${unit.label}. ${reasons(bulk)} Confirm these replacements?${restoreNote}`,
          false,
        ))
      if (confirmed) {
        for (const row of individual) {
          const question = row.retirement
            ? `${row.warnings?.join(' ')} Accept this release?`
            : `Replace this presentation? ${restoreAfterDelete(deletedItemsRetentionDays)}`
          if (!(await io.ask(`${unit.label}. ${reasons([row])} ${question}`, false))) break
          choices.replace.push(row.id)
        }
      }
      if (!confirmed || choices.replace.length !== individual.length) {
        print(`refused. The replacements were not confirmed. ${reasons(replacements)}`)
        exitCode ||= 4
        continue
      }
      // The check token binds the report independently of these selection flags.
      choices.replaceAll = true
      const selected = selectedRows(rows, choices)
      if (!selected.size) {
        print(['unchanged.', ...notes].join(' '))
        continue
      }
      const tx = await commitAresUpload(checked, selected, makeCheck)
      const replaced = replacements.filter(({ id }) => selected.has(id))
      if (replaced.length) notes.unshift(reasons(replaced))
      for (const { message, documents } of tx.cleanupWarnings) {
        notes.push(
          documents?.length
            ? `${message} (${documents.map(({ title }) => title).join(', ')})`
            : message,
        )
      }
      print(
        [`imported ${selected.size} ${selected.size === 1 ? 'file' : 'files'}.`, ...notes].join(
          ' ',
        ),
      )
    } catch (error) {
      print(`refused. ${message(error)}`)
      if (error instanceof LessonSetRefused) return 3
      if (error instanceof IngestError) exitCode ||= error.message === staleUpload ? 4 : 2
      else exitCode = 1
    }
  }
  return exitCode
}
