/** Trusted server-folder import. The shell operator supplies approval and no messages are sent. */
import { createLocalReq, type Payload } from 'payload'

import { checkAresUpload } from './aresUpload/check'
import { commitAresUpload, staleUpload } from './aresUpload/commit'
import { indexAresFolder } from './aresUpload/folder'
import { selectedRows } from './aresUpload/selection'
import type { UploadChoices, UploadRow } from './aresUpload/types'
import { IngestError } from './errors'
import { LessonSetRefused } from './lessonManifest'

export type ImportIO = {
  yes: boolean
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
    folder = await indexAresFolder(await createLocalReq({}, payload), directory)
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
      const choices: UploadChoices = { destinations: {}, replace: [], replaceAll: false }
      const makeCheck = async () => {
        const { inputs, digest } = await folder.readUnit(unit)
        return checkAresUpload(req, inputs, digest, choices, true)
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
      const refused = rows.filter(
        ({ status }) => status === 'refused' || status === 'check' || status === 'unrecognised',
      )
      if (refused.length) {
        print(`refused. ${reasons(refused)}`)
        exitCode ||= checked.ctx.refusedSets.size ? 3 : 2
        continue
      }
      const notes = rows.flatMap(({ file, status, detail, warnings }) => [
        ...(status === 'waiting' && detail ? [`${file}: ${detail}`] : []),
        ...(warnings ?? []).map((warning) => `${file}: ${warning}`),
      ])
      const suffix = notes.length ? ` ${notes.join(' / ')}` : ''
      const older = rows.find(({ olderRelease }) => olderRelease)
      if (older) {
        print(`unchanged. ${reasons([older])}${suffix}`)
        continue
      }
      const replacements = rows.filter(({ status }) => status === 'replace')
      if (replacements.length) {
        if (
          !io.yes &&
          !(await io.ask(
            `${unit.label}. ${reasons(replacements)} Confirm these replacements?`,
            false,
          ))
        ) {
          print('refused. The replacements were not confirmed.')
          exitCode ||= 4
          continue
        }
        // The check token binds the report independently of these selection flags.
        choices.replaceAll = true
        choices.replace = replacements.map(({ id }) => id)
      }
      const selected = selectedRows(rows, choices)
      if (!selected.size) {
        print(`unchanged.${suffix}`)
        continue
      }
      await commitAresUpload(checked, selected, makeCheck)
      print(`imported ${selected.size} ${selected.size === 1 ? 'file' : 'files'}.${suffix}`)
    } catch (error) {
      print(`refused. ${message(error)}`)
      if (error instanceof IngestError) exitCode ||= error.message === staleUpload ? 4 : 2
      else exitCode = 1
    }
  }
  return exitCode
}
