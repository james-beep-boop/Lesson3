import { commitTransaction, initTransaction, killTransaction } from 'payload'

import { staffUser } from '../../access'
import { removeReplacedDeckArt } from '../../decks/art'
import { prewarmDeckArtifacts } from '../../jobs/prewarmDeckArtifacts'
import {
  prewarmVersionArtifacts,
  replaceVersionArtifacts,
} from '../../jobs/prewarmVersionArtifacts'
import { lockRows, takeAdvisoryLock } from '../../lib/txDb'
import { IngestError } from '../errors'
import { removeRolledBackFiles } from '../importSupportingFiles'
import type {
  CleanupWarning,
  ReplacedDocument,
  UploadContext,
  UploadReport,
  UploadTransaction,
} from './types'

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
    restamped: [],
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
  // The materials are installed. Each cleanup step reports its own failure and lets the next run.
  const cleanupWarnings: CleanupWarning[] = []
  const actorName = staffUser(req.user)?.name
  // Setup prepares every Official itself after the import, but the old files must go either way.
  for (const { id, official, title } of tx.restamped) {
    try {
      await replaceVersionArtifacts(req, id, official && !authorization?.deferPrewarm)
    } catch (err) {
      req.payload.logger.error(
        { err, versionId: id },
        'Could not replace the cached files of a plan',
      )
      cleanupWarnings.push({
        message: `Your materials are installed. The Word and PDF files already prepared for ${title} could not be removed, so downloads may not carry its document IDs. Tell the person who looks after the server.`,
      })
    }
  }
  try {
    const failedPictures = await removeReplacedDeckArt(req.payload, tx.pictures, actorName)
    if (failedPictures.length)
      cleanupWarnings.push({
        message: `Your materials are installed. Some older presentation pictures could not be moved to Recently deleted (${failedPictures.join(', ')}).`,
      })
  } catch (err) {
    req.payload.logger.error({ err }, 'Could not tidy up older presentation pictures after import')
    cleanupWarnings.push({
      message:
        'Your materials are installed. Older presentation pictures could not be checked for removal.',
    })
  }
  const failedDocuments: ReplacedDocument[] = []
  for (const { kept, replaced } of tx.documents ?? []) {
    const ids = replaced.map(({ id }) => id)
    try {
      const saved = await req.payload.findByID({
        collection: 'supporting-files',
        id: kept,
        disableErrors: true,
        depth: 0,
      })
      if (!saved) continue
      const deleted = await req.payload.delete({
        collection: 'supporting-files',
        where: { id: { in: ids } },
        context: { deletedItemActorName: actorName },
      })
      if (deleted.errors.length) {
        req.payload.logger.error(
          { kept, errors: deleted.errors },
          'Could not move some older supporting documents to Recently deleted',
        )
        const failedIds = new Set(deleted.errors.map(({ id }) => id))
        failedDocuments.push(...replaced.filter(({ id }) => failedIds.has(id)))
      }
    } catch (err) {
      req.payload.logger.error(
        { err, kept, ids },
        'Could not move older supporting documents to Recently deleted',
      )
      failedDocuments.push(...replaced)
    }
  }
  const count = failedDocuments.length
  if (count)
    cleanupWarnings.push({
      message: `Your materials are installed. ${count} older supporting ${count === 1 ? 'document' : 'documents'} could not be moved to Recently deleted. Delete ${count === 1 ? 'it' : 'them'} in Manage.`,
      documents: failedDocuments,
    })
  if (!authorization?.deferPrewarm) {
    try {
      for (const id of tx.planVersions) await prewarmVersionArtifacts(req, id)
      await prewarmDeckArtifacts(req.payload, {
        versions: tx.deckVersions,
        pictures: tx.deckPictureChanges,
      })
    } catch (err) {
      req.payload.logger.error({ err }, 'Could not prepare files after import')
    }
  }
  return { ...tx, cleanupWarnings }
}
