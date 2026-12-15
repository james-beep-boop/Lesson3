import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import {
  APIError,
  type Access,
  type CollectionConfig,
  type Payload,
  type PayloadRequest,
  type Where,
} from 'payload'

import {
  isSiteAdmin,
  isStaffUser,
  isSubjectAdminFor,
  isSubjectAdminForAny,
  staffUser,
  subjectGradeIdsByRole,
  toId,
} from '@/access'
import { systemOnly } from '@/access/bundle'
import { importSupportingFilesEndpoint } from '@/endpoints/importSupportingFiles'
import { manageRemovedDocumentEndpoint } from '@/endpoints/manageRemovedDocument'
import { holdBeforeDelete, requireCompleteDelete } from '@/hooks/deletedItems'
import { refreshMutationAuthority } from '@/hooks/mutationAuthority'
import { originInstallationField, worldwideIdField } from '@/fields/identity'
import { isPushDatabase } from '@/lib/identity/installationId'
import { relId } from '@/lib/relId'
import { SUPPORTING_FILE_KINDS } from '@/lib/supportingFiles'
import { settleLegacyFolder, storageFromRows } from '@/lib/supportingFileStorage'
import { lockRows, poolDb, rowsOf } from '@/lib/txDb'
import { attachmentAtUpload } from '@/hooks/derivedDocumentAttachment'
import { countUsage, lessonKeyAt, supportingFileAction } from '@/lib/usageCounts'
import { attachedLessonNumber, lessonAttachmentSelect } from '@/lib/derivedLessonEffects'
import type { SupportingFile, User } from '@/payload-types'

const storageRoot = join(process.env.ARTIFACT_CACHE_DIR || '/var/cache/lesson3', 'supporting-files')

// The folder is named by the database's storage key, not its OID: why, and what keeps two databases
// out of one folder, is the ⚑ note in lib/supportingFileStorage.ts. This also does the one-time move of
// the old `<oid>` folder the migration recorded, here because only the app can reach the file volume.
export async function setSupportingFileDirectory(payload: Payload) {
  const upload = payload.collections['supporting-files'].config.upload
  if (!upload) throw new Error('Supporting files have no upload configuration.')
  const db = poolDb(payload)
  // A migrated database got its key from the migration or restore-db.sh. A missing key there is a
  // fault for storageFromRows to report, never a reason to invent one and look in an empty folder.
  // A push database records its OID folder as the migration does, so a dev volume keeps its files.
  if (isPushDatabase(payload)) {
    await db.execute(sql`
      INSERT INTO supporting_files_storage (id, storage_key, legacy_folder)
        SELECT 1, gen_random_uuid(), oid::text FROM pg_database WHERE datname = current_database()
        ON CONFLICT DO NOTHING
    `)
  }
  const query = sql`SELECT storage_key::text, legacy_folder FROM supporting_files_storage`
  const { key, legacyFolder } = storageFromRows(rowsOf(await db.execute(query)))
  if (legacyFolder !== null) {
    // Cleared only once the old folder is gone and the rename is on disk, and only if it is still the
    // one recorded (settleLegacyFolder's ⚑ note).
    const clearRecord = async () => {
      await db.execute(sql`
        UPDATE supporting_files_storage SET legacy_folder = NULL
          WHERE legacy_folder = ${legacyFolder}
      `)
    }
    const outcome = await settleLegacyFolder(storageRoot, key, legacyFolder, clearRecord)
    const old = `supporting-files/${legacyFolder}`
    if (outcome === 'moved') payload.logger.info(`Moved ${old} to ${key}.`)
    if (outcome === 'both-kept') {
      payload.logger.warn(
        `Using supporting-files/${key}. The old folder ${old} also exists and was left ` +
          'untouched; move any file this database needs into the first, then remove the old ' +
          'folder. This warning repeats at every start until then.',
      )
    }
  }
  upload.staticDir = join(storageRoot, key)
}

const read: Access = async ({ req, isReadingStaticFile }) => {
  if (!isStaffUser(req.user) && isReadingStaticFile)
    throw new APIError('Sign in to download this file.', 401)
  if (!isStaffUser(req.user)) return false
  if (isReadingStaticFile) {
    const filename = req.routeParams?.filename
    if (typeof filename !== 'string') throw new APIError('File not found.', 404)
    // Payload can serve a disk file without resolving its document when read access returns true.
    // Require a current row so uncommitted uploads and leftover files have no download URL.
    const { docs } = await req.payload.find({
      collection: 'supporting-files',
      where: { filename: { equals: filename } },
      limit: 1,
      depth: 0,
      select: { lessonPlan: true, lessonNumber: true, lessonKey: true },
      req,
      overrideAccess: true,
    })
    const file = docs[0]
    if (!file) throw new APIError('File not found.', 404)
    if (file.lessonKey && file.lessonNumber == null) {
      const plan = await req.payload.findByID({
        collection: 'lesson-plans',
        id: relId(file.lessonPlan)!,
        select: { subjectGrade: true },
        overrideAccess: true,
        req,
      })
      if (!isSubjectAdminFor(req.user, toId(plan.subjectGrade)))
        throw new APIError('File not found.', 404)
    }
    return true
  }
  const active: Where = {
    or: [{ lessonNumber: { exists: true } }, { lessonKey: { exists: false } }],
  }
  return active
}

/**
 * The lesson a supporting file's download counts against: the lesson's key in the plan's Official
 * version (`lessonKeyAt`), found from the file's stored lesson key or, for an older file with none,
 * its lesson number; else the file's own stored key; else none (the plan's count).
 */
async function supportingFileLessonKey(
  req: PayloadRequest,
  file: Pick<SupportingFile, 'lessonNumber' | 'lessonKey'>,
  planId: number,
): Promise<string | null> {
  const stored = file.lessonKey && !file.lessonKey.startsWith('missing:') ? file.lessonKey : null
  if (file.lessonNumber == null) return stored
  const plan = await req.payload.findByID({
    collection: 'lesson-plans',
    id: planId,
    depth: 0,
    select: { officialVersion: true },
    overrideAccess: true,
    disableErrors: true,
  })
  const officialId = relId(plan?.officialVersion)
  const official =
    officialId == null
      ? null
      : await req.payload.findByID({
          collection: 'lesson-bundle-versions',
          id: officialId,
          depth: 0,
          select: lessonAttachmentSelect,
          overrideAccess: true,
          disableErrors: true,
        })
  const number = official ? attachedLessonNumber(file, official) : null
  return (official && lessonKeyAt(official, number)) || stored
}

/**
 * Usage counts (issue 877): count a supporting file as Payload serves it. `upload.handlers` run after
 * the read access check; this one returns nothing, so Payload goes on to send the file. A failed count
 * is logged and the file is sent anyway. Presentation pictures are never counted
 * (`supportingFileAction`).
 *
 * ⚑ PAYLOAD GAP: there is no hook after Payload has sent a file, and its file handler is not exported
 * to wrap. So this counts only a request Payload will answer with the whole file: it skips a file
 * that cannot be opened for reading (missing or unreadable: Payload answers 500) and any byte-range
 * request (206 or 416: a resumed download or a viewer reading parts, not a new download). A failure
 * after the file opens (the connection dropping mid-download) still counts.
 */
const countSupportingFileDownload = async (
  req: PayloadRequest,
  { params }: { params: { filename: string } },
): Promise<void> => {
  if (!isStaffUser(req.user) || req.headers.get('range')) return
  try {
    const dir = req.payload.collections['supporting-files'].config.upload.staticDir
    // Opened for reading as Payload will open it: a file that is missing, not a file, or that the
    // app may not read (a restore with the wrong owner) is not counted.
    const readable = await open(resolve(dir || 'supporting-files', params.filename), 'r').then(
      async (handle) => {
        try {
          return (await handle.stat()).isFile()
        } finally {
          await handle.close()
        }
      },
      () => false,
    )
    if (!readable) return
    const {
      docs: [file],
    } = await req.payload.find({
      collection: 'supporting-files',
      where: { filename: { equals: params.filename } },
      limit: 1,
      pagination: false,
      depth: 0,
      select: { kind: true, lessonPlan: true, lessonNumber: true, lessonKey: true },
      overrideAccess: true,
    })
    const planId = relId(file?.lessonPlan)
    const action = file ? supportingFileAction(file.kind) : null
    if (!file || !action || planId == null) return
    await countUsage(req.payload, req.user, action, async () => [
      { planId, lessonKey: await supportingFileLessonKey(req, file, planId) },
    ])
  } catch (err) {
    req.payload.logger.error({ err }, 'Could not record a usage count')
  }
}

const create: Access = async ({ req, data }) => {
  const user = staffUser(req.user)
  if (!isSiteAdmin(user) && !isSubjectAdminForAny(user)) return false
  if (!data) return true // Payload asks without a record when drawing the Create button.
  const id = relId(data.lessonPlan)
  if (id === null) throw new APIError('Choose a sub-strand.', 400)
  const plan = await req.payload.findByID({
    collection: 'lesson-plans',
    id,
    depth: 0,
    req,
    disableErrors: true,
    overrideAccess: true,
  })
  if (!plan) throw new APIError('Sub-strand not found.', 404)
  return isSubjectAdminFor(user, toId(plan.subjectGrade))
}

const remove: Access = ({ req }) => {
  const user = staffUser(req.user)
  if (isSiteAdmin(user)) return true
  const grades = subjectGradeIdsByRole(user, ['subjectAdmin'])
  return grades.length > 0 && { 'lessonPlan.subjectGrade': { in: grades } }
}

export const SupportingFiles: CollectionConfig = {
  slug: 'supporting-files',
  labels: { singular: 'Supporting document', plural: 'Supporting documents' },
  lockDocuments: false,
  disableDuplicate: true,
  endpoints: [
    importSupportingFilesEndpoint,
    manageRemovedDocumentEndpoint('supporting-files', 'post'),
    manageRemovedDocumentEndpoint('supporting-files', 'delete'),
  ],
  admin: {
    group: 'Curriculum',
    useAsTitle: 'title',
    baseFilter: () => ({ kind: { not_equals: 'deck-art' } }),
    defaultColumns: ['title', 'lessonPlan', 'lessonNumber', 'kind'],
    hidden: ({ user }) => !isSiteAdmin(user as User) && !isSubjectAdminForAny(user as User),
  },
  upload: {
    staticDir: storageRoot,
    pasteURL: false,
    bulkUpload: false,
    crop: false,
    focalPoint: false,
    mimeTypes: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'image/jpeg',
      'image/png',
      'image/webp',
    ],
    handlers: [countSupportingFileDownload],
    modifyResponseHeaders: ({ headers }) => {
      headers.set('Cache-Control', 'private, no-store')
      headers.set('Content-Disposition', 'attachment')
      headers.set('X-Content-Type-Options', 'nosniff')
      return headers
    },
  },
  access: { read, create, update: () => false, delete: remove },
  hooks: {
    beforeOperation: [
      ({ args, operation, overrideAccess, req }) => {
        if (
          (operation === 'create' || operation === 'delete') &&
          !overrideAccess &&
          !isStaffUser(req.user)
        ) {
          throw new APIError('Sign in to manage supporting files.', 401)
        }
        if (operation === 'create' && req.file) {
          // An immutable, unique disk name also lets the backup copy the exact files in its dump.
          const extension = extname(req.file.name).toLowerCase()
          req.file.name = randomUUID() + (/^\.[a-z0-9]+$/.test(extension) ? extension : '')
        }
        if (operation === 'delete') {
          // Payload unlinks upload files before deleting their rows, even inside a transaction.
          // Use a per-operation copy to keep the immutable bytes through delete and rollback.
          // The registered upload configuration still serves live rows through the read gate.
          return {
            ...args,
            collection: {
              ...args.collection,
              config: {
                ...args.collection.config,
                upload: { ...args.collection.config.upload, staticDir: '' },
              },
            },
          }
        }
        return args
      },
      refreshMutationAuthority,
    ],
    beforeDelete: [holdBeforeDelete('supporting-files')],
    afterOperation: [requireCompleteDelete],
    beforeValidate: [
      async ({ data, operation, req }) => {
        if (operation !== 'create' || !data) return data
        const planId = relId(data.lessonPlan)
        if (planId === null) return data
        await lockRows(req, 'lesson_plans', [planId])
        if (data.lessonNumber == null) return data
        const attachment = await attachmentAtUpload(req, planId, Number(data.lessonNumber))
        if (!attachment) {
          throw new APIError('Enter a lesson number from the current Official version.', 400)
        }
        if (attachment.key) data.lessonKey = attachment.key
        return data
      },
    ],
  },
  fields: [
    {
      name: 'aresReleaseDate',
      type: 'text',
      admin: { hidden: true },
      access: { create: () => false, update: () => false },
    },
    {
      name: 'setupFileDate',
      type: 'text',
      admin: { hidden: true },
      access: { create: () => false, update: () => false },
    },

    worldwideIdField(),
    originInstallationField(),
    {
      name: 'contentHash',
      type: 'text',
      access: { create: systemOnly, update: systemOnly },
      admin: { hidden: true, readOnly: true },
      hooks: {
        beforeChange: [
          async ({ previousValue, req }) => {
            // Payload has already processed the upload. req.file (or its temp file)
            // now contains the bytes Payload writes, including any image transforms.
            const file = req.file
            if (!file) return previousValue ?? null
            const hash = createHash('sha256')
            if (file.tempFilePath) {
              for await (const chunk of createReadStream(file.tempFilePath)) hash.update(chunk)
            } else {
              hash.update(file.data)
            }
            return `sha256:${hash.digest('hex')}`
          },
        ],
      },
    },
    { name: 'title', type: 'text', required: true, maxLength: 200 },
    {
      name: 'lessonPlan',
      label: 'Sub-strand',
      type: 'relationship',
      relationTo: 'lesson-plans',
      required: true,
      index: true,
      filterOptions: ({ req: { context, user } }) => {
        // The server-side importer resolves the target before creating the file.
        if (context.importingSupportingFiles === true || isSiteAdmin(user)) return true
        return { subjectGrade: { in: subjectGradeIdsByRole(user, ['subjectAdmin']) } }
      },
    },
    {
      name: 'lessonNumber',
      type: 'number',
      min: 1,
      admin: { description: 'Leave blank if the file is for the whole sub-strand.' },
    },
    {
      name: 'lessonKey',
      type: 'text',
      access: { create: systemOnly, update: systemOnly },
      admin: { hidden: true },
    },
    {
      name: 'kind',
      type: 'select',
      required: true,
      options: [...SUPPORTING_FILE_KINDS],
    },
  ],
}
