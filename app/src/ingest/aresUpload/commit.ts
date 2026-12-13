import { commitTransaction, initTransaction, killTransaction } from 'payload'

import { removeReplacedDeckArt } from '../../decks/art'
import { prewarmDeckArtifacts } from '../../jobs/prewarmDeckArtifacts'
import { prewarmVersionArtifacts } from '../../jobs/prewarmVersionArtifacts'
import { lockRows, takeAdvisoryLock } from '../../lib/txDb'
import { IngestError } from '../errors'
import { removeRolledBackFiles } from '../importSupportingFiles'
import type { UploadContext, UploadReport, UploadTransaction } from './types'

export const staleUpload =
  'Check the files again. The files, choices or saved versions may have changed.'

/** What the import compares under its locks. The first check's files need not be kept. */
export type CheckSummary = {
  ctx: Pick<UploadContext, 'req' | 'locks'>
  report: Pick<UploadReport, 'rows' | 'missing' | 'checkToken'>
}

export async function commitAresUpload(
  { ctx, report }: CheckSummary,
  selected: ReadonlySet<string>,
  recheck: () => Promise<{ ctx: UploadContext; report: UploadReport }>,
  authorization?: {
    before: () => Promise<void>
    after: (ctx: UploadContext) => Promise<void>
    /** Setup prepares the full school library after the import. */
    deferPrewarm?: boolean
  },
) {
  const { req } = ctx
  const tx: UploadTransaction = {
    req,
    ids: new Map(),
    written: [],
    pictures: [],
    messages: { bundles: [] },
    created: [],
    createdTaxonomy: [],
    planVersions: [],
    deckVersions: [],
    deckPictureChanges: [],
  }
  if (!(await initTransaction(req))) throw new Error('The ARES upload needs its own transaction.')
  try {
    if (report.rows.some((row) => row.kind === 'lesson-plan' && selected.has(row.id)))
      await takeAdvisoryLock(req, 'aresPlanIdentity')
    if (report.missing.length) await takeAdvisoryLock(req, 'taxonomyCreate')
    await lockRows(req, 'subject_grades', ctx.locks.grades)
    await lockRows(req, 'lesson_plans', ctx.locks.plans)
    await lockRows(req, 'decks', ctx.locks.decks)
    await authorization?.before()
    const current = await recheck()
    if (current.report.checkToken !== report.checkToken) throw new IngestError(staleUpload)
    for (const write of current.ctx.write) await write(tx, selected)
    await authorization?.after(current.ctx)
    await commitTransaction(req)
  } catch (error) {
    await killTransaction(req)
    await removeRolledBackFiles(req.payload, tx.written)
    throw error
  }
  await removeReplacedDeckArt(req.payload, tx.pictures, req.user?.name)
  for (const { kept, replaced } of tx.documents ?? []) {
    if (
      await req.payload.findByID({
        collection: 'supporting-files',
        id: kept,
        disableErrors: true,
        depth: 0,
      })
    ) {
      const deleted = await req.payload.delete({
        collection: 'supporting-files',
        where: { id: { in: replaced } },
        context: { deletedItemActorName: req.user?.name },
      })
      if (deleted.errors.length)
        throw new Error('Could not put the older supporting documents in Recently deleted.')
    }
  }
  if (!authorization?.deferPrewarm) {
    for (const id of tx.planVersions) await prewarmVersionArtifacts(req, id)
    await prewarmDeckArtifacts(req.payload, {
      versions: tx.deckVersions,
      pictures: tx.deckPictureChanges,
    })
  }
  return tx
}
