import {
  APIError,
  commitTransaction,
  initTransaction,
  killTransaction,
  type Endpoint,
  type PayloadRequest,
} from 'payload'

import { canImportDecks, isSiteAdmin, isStaffUser, isSubjectAdminFor, toId } from '../access'
import { findDeckArt, readDeckArt, removeReplacedDeckArt, type DeckArtKey } from '../decks/art'
import { deckImportFingerprint, readDeckUpload } from '../decks/importFiles'
import {
  deckImportHistory,
  findImportDeck,
  heldPictureMessage,
  isNewestDeckImport,
  replacePresentationRefusal,
  writeImportDeck,
} from '../decks/importDeck'
import { IngestError } from '../ingest/errors'
import { deckLesson, deckPlacementWarnings, fileLesson } from '../ingest/aresUpload/deckMatching'
import { planDestination } from '../ingest/aresUpload/plans'
import { lessonLabel } from '../ingest/aresUpload/types'
import { MAX_ZIP_BYTES } from '../ingest/uploadFiles'
import { prewarmDeckArtifacts } from '../jobs/prewarmDeckArtifacts'
import { relId } from '../lib/relId'
import { lessonAttachmentSelect, lessonKeysAt } from '../lib/derivedLessonEffects'
import { lockRows } from '../lib/txDb'
import { assertDeclaredBodyWithin, json, refreshCaller } from './respond'

async function destination(req: PayloadRequest, id: number) {
  const plan = await req.payload.findByID({
    collection: 'lesson-plans',
    id,
    depth: 0,
    overrideAccess: false,
    disableErrors: true,
    req,
  })
  if (!plan) throw new APIError('Sub-strand not found.', 404)
  const subjectGrade = toId(plan.subjectGrade)
  if (subjectGrade == null || !isSubjectAdminFor(req.user, subjectGrade)) {
    throw new APIError(
      'You can upload presentations only for subjects and grades you administer.',
      403,
    )
  }
  return { subjectGrade, officialVersion: relId(plan.officialVersion) }
}

export const uploadDecksEndpoint: Endpoint = {
  path: '/upload',
  method: 'post',
  handler: async (req) => {
    if (!isStaffUser(req.user)) throw new APIError('Sign in to upload presentations.', 401)
    if (!canImportDecks(req.user)) {
      throw new APIError('Only administrators can upload presentations.', 403)
    }

    assertDeclaredBodyWithin(req, MAX_ZIP_BYTES + 256 * 1024, 'The upload is too large.')
    const form = await req.formData?.().catch(() => null)
    const lessonPlan = relId(form?.get('lessonPlan'))
    if (lessonPlan == null) throw new APIError('Choose a sub-strand.', 400)
    const { subjectGrade } = await destination(req, lessonPlan)

    const files = form?.getAll('file').filter((file): file is File => typeof file !== 'string')
    if (!files?.length) throw new APIError('Choose a JSON or ZIP file.', 400)
    const lessonNumber = form?.get('lessonNumber')
    const enteredNumber = relId(lessonNumber)
    if (lessonNumber && enteredNumber === null) {
      throw new APIError('Enter a whole lesson number.', 400)
    }
    let input: Awaited<ReturnType<typeof readDeckUpload>>
    try {
      input = await readDeckUpload(files, enteredNumber ?? undefined)
    } catch (error) {
      if (error instanceof IngestError) throw new APIError(error.message, 400)
      throw error
    }

    const results: { id: number; lessonNumber: number; status: string; semver?: string }[] = []
    // Lessons whose presentation waits behind a person's Official after this upload (issue 772).
    const waiting = new Set<number>()
    const pictures: DeckArtKey[] = []
    const written: number[] = []
    // New pictures: an Official deck that uses one renders differently, so it is prewarmed too.
    const newPictures: DeckArtKey[] = []
    const shouldCommit = await initTransaction(req)
    try {
      // Match the plan import lock order so first imports serialize, even before a deck exists.
      await lockRows(req, 'subject_grades', [subjectGrade])
      await lockRows(req, 'lesson_plans', [lessonPlan])
      await refreshCaller(req)
      const { officialVersion } = await destination(req, lessonPlan)
      const planVersion =
        officialVersion == null
          ? null
          : await req.payload.findByID({
              collection: 'lesson-bundle-versions',
              id: officialVersion,
              select: { meta: true, ...lessonAttachmentSelect },
              depth: 0,
              overrideAccess: true,
              disableErrors: true,
              req,
            })
      const substrandId = planVersion?.meta?.substrand_id?.trim()
      if (!planVersion || !substrandId) {
        throw new APIError('Choose a sub-strand with an Official plan and a sub-strand ID.', 400)
      }
      const destinationPlan = planDestination(planVersion, {
        id: lessonPlan,
        official: officialVersion,
        subjectGrade,
        title: '',
      })
      const lessonNumbers = new Set(planVersion.lessons?.map(({ number }) => number))
      const occupied = new Set<number>()
      for (const spec of input.specs) {
        const { lessonId, unitId } = spec.raw
        if (typeof lessonId === 'string' && destinationPlan.lessonIds?.some(Boolean)) {
          const lesson = planVersion.lessons?.find((row) => row.lessonId === lessonId)
          if (!lesson?.number || (unitId && unitId !== destinationPlan.unitId)) {
            throw new APIError(
              `This presentation was made for ${spec.title}. Check the unit and lesson IDs against the Official plan.`,
              400,
            )
          }
          if (enteredNumber !== null && lesson.number !== enteredNumber)
            throw new APIError(
              `This presentation is for ${lessonLabel(destinationPlan, lesson.number)}, not the lesson you chose.`,
              400,
            )
          input.warnings.push(
            ...deckPlacementWarnings(spec.name, spec.raw, destinationPlan, lesson.number),
          )
          spec.lessonNumber = lesson.number
        } else if (unitId && destinationPlan.unitId && unitId !== destinationPlan.unitId) {
          throw new APIError(`Unit ID ${unitId} does not match the selected Official plan.`, 400)
        } else if (lessonId) {
          const namedNumber = fileLesson(spec.name)
          if (namedNumber && enteredNumber !== null && namedNumber !== enteredNumber) {
            throw new APIError('The lesson number does not match the file name.', 400)
          }
          if (!spec.lessonNumber) spec.lessonNumber = deckLesson(spec.raw, destinationPlan) ?? 0
        }
        if (!lessonNumbers.has(spec.lessonNumber)) {
          throw new APIError(`Lesson ${spec.lessonNumber} is not in the selected sub-strand.`, 404)
        }
        if (occupied.has(spec.lessonNumber))
          throw new APIError(
            `More than one presentation would go to Lesson ${spec.lessonNumber}.`,
            400,
          )
        occupied.add(spec.lessonNumber)
      }

      for (const spec of input.specs) {
        const { lessonNumber } = spec
        const fingerprint = deckImportFingerprint(spec)
        const target = { lessonPlan, subjectGrade, substrandId, lessonNumber }
        const existing = await findImportDeck(req, target, planVersion)
        if (existing && relId(existing.lessonPlan) !== lessonPlan) {
          throw new APIError(
            'More than one plan uses this sub-strand ID. Choose the plan that already has the presentation.',
            409,
          )
        }
        if (existing?.importFingerprint === fingerprint) {
          // Decided under the presentation's lock: the files must still be its newest import.
          await lockRows(req, 'decks', [existing.id])
          const deck = await req.payload.findByID({
            collection: 'decks',
            id: existing.id,
            select: { officialVersion: true, round: true, importFingerprint: true },
            depth: 0,
            overrideAccess: true,
            req,
          })
          const history = await deckImportHistory(req, deck)
          if (await isNewestDeckImport(req, deck, history, spec)) {
            if (history.waiting) waiting.add(lessonNumber)
            results.push({ id: existing.id, lessonNumber, status: 'already here' })
            continue
          }
        }
        if (existing && !isSiteAdmin(req.user)) throw new APIError(replacePresentationRefusal, 403)
        if (existing && form?.get('replace') !== 'yes') {
          throw new APIError(
            'Select “Replace changed presentations” and try again to replace them.',
            409,
          )
        }
        // This form always starts a changed presentation again at 1.0.0 (issue 772). Nothing is
        // deleted: saved versions stay, and over a person's Official the new one waits.
        const { deckId, versionId, semver, official } = await writeImportDeck(
          req,
          target,
          spec,
          existing && { deck: existing, update: 'replace' },
        )
        if (official) written.push(versionId)
        if (existing) {
          const deck = await req.payload.findByID({
            collection: 'decks',
            id: deckId,
            select: { officialVersion: true, round: true },
            depth: 0,
            overrideAccess: true,
            req,
          })
          if ((await deckImportHistory(req, deck)).waiting) waiting.add(lessonNumber)
        }
        results.push({
          id: deckId,
          lessonNumber,
          status: !existing ? 'imported' : official ? 'replaced' : 'added',
          semver,
        })
      }

      for (const spec of input.specs) {
        const { lessonNumber } = spec
        for (const artId of spec.artIds) {
          const art = input.art.get(artId)
          if (!art) continue
          const lessonIndex =
            planVersion?.lessons?.findIndex(({ number }) => number === lessonNumber) ?? -1
          const lessonKeys = planVersion ? lessonKeysAt(planVersion, lessonIndex) : []
          const key = { lessonPlan, lessonNumber, artId, lessonKeys }
          pictures.push(key)
          const previous = await findDeckArt(req, lessonPlan, lessonNumber, artId, lessonKeys)
          const previousBytes = previous?.filename
            ? await readDeckArt(req, previous.filename)
            : null
          if (previousBytes?.equals(art.data)) continue
          // New bytes under a picture already here would change what a person's Official shows.
          if (previous && waiting.has(lessonNumber)) {
            input.warnings.push(
              heldPictureMessage(artId, lessonLabel(destinationPlan, lessonNumber)),
            )
            continue
          }
          newPictures.push(key)
          await req.payload.create({
            collection: 'supporting-files',
            data: { lessonPlan, lessonNumber, title: artId, kind: 'deck-art' },
            file: { ...art },
            overrideAccess: true,
            req,
          })
        }
      }
      const caller = await refreshCaller(req)
      if (
        results.some(({ status }) => status === 'replaced' || status === 'added') &&
        !isSiteAdmin(caller)
      ) {
        throw new APIError(replacePresentationRefusal, 403)
      }
      if (!isSubjectAdminFor(caller, subjectGrade)) {
        throw new APIError(
          'You can upload presentations only for subjects and grades you administer.',
          403,
        )
      }
      if (shouldCommit) await commitTransaction(req)
    } catch (error) {
      await killTransaction(req)
      throw error
    }
    // Clean up only after confirming the new pictures committed.
    if (shouldCommit) {
      await removeReplacedDeckArt(req.payload, pictures, req.user?.name)
      await prewarmDeckArtifacts(req.payload, { versions: written, pictures: newPictures })
    }
    return json({ decks: results, warnings: input.warnings })
  },
}
