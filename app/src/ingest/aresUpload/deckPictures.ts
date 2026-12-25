import { basename } from 'node:path'

import { artWhere, readDeckArt } from '../../decks/art'
import { heldPictureMessage } from '../../decks/importDeck'
import { lessonKeysAt } from '../../lib/derivedLessonEffects'
import { pushTo } from '../../lib/pushTo'
import { writeImportAttachment } from '../importSupportingFiles'
import { sha256 } from '../lessonManifest'
import { presentationFirst, previousLessonNumber, type LoadLayout } from './deckMatching'
import type { Attempt } from './decks'
import { fileStem } from './inputs'
import { listPhrase } from './reviewGroups'
import {
  addRow,
  lessonLabel,
  planLabel,
  resolvedPlan,
  shortFileName,
  type PlanDestination,
  type UploadContext,
  type UploadInput,
} from './types'

const pictureDescription = 'Presentation picture.'

// "Lesson 3", "Lessons 3 and 4", "Lessons 2, 3 and 4".
function lessonsPhrase(numbers: number[]) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b)
  return `${sorted.length === 1 ? 'Lesson' : 'Lessons'} ${listPhrase(sorted.map(String))}`
}

// "Picture used in Chemistry Grade 10 · 2.1 Acids and Bases, Lessons 3 and 4."
export function pictureSentence(uses: { plan: PlanDestination; lesson: number }[]) {
  const byPlan = new Map<string, number[]>()
  for (const { plan, lesson } of uses) {
    const label = planLabel(plan)
    pushTo(byPlan, label, lesson)
  }
  const places = [...byPlan].map(([label, lessons]) => `${label}, ${lessonsPhrase(lessons)}`)
  return `Picture used in ${places.join('; ')}.`
}

export async function checkPictures(
  ctx: UploadContext,
  pictures: UploadInput[],
  specs: Attempt[],
  loadLayout: LoadLayout,
) {
  const byName = new Map<string, UploadInput[]>()
  for (const file of pictures) {
    const artId = fileStem(file.path)
    const copies = byName.get(artId)
    if (copies) copies.push(file)
    else byName.set(artId, [file])
  }
  for (const [artId, copies] of byName) {
    const file = copies[0]!
    const picture = file.picture!
    if (copies.length > 1) {
      const hashes = new Set(
        copies.map((copy) => {
          const picture = copy.picture!
          return 'hash' in picture ? picture.hash : sha256(picture.data)
        }),
      )
      if (hashes.size > 1) {
        for (const copy of copies)
          addRow(ctx, copy, {
            status: 'check',
            sentence: pictureDescription,
            detail: `Two different pictures are both called ${artId}. Keep one and upload again.`,
          })
        continue
      }
    }

    const attached = specs.filter((spec) => spec.artIds.has(artId))
    const usable = attached.filter(({ file }) => {
      const row = ctx.rows.get(file.id)
      return row?.status === 'new' || row?.status === 'replace' || row?.status === 'unchanged'
    })
    const setupUses = ctx.setup?.pictureUses?.get(artId)
    const placements = setupUses
      ? setupUses.map((use) => ({ ...use, spec: undefined }))
      : usable.map(({ file, match, waiting }) => ({ ...match!, waiting, spec: file }))
    if (ctx.setup?.ambiguousPicture?.(artId)) {
      for (const copy of copies)
        addRow(ctx, copy, {
          status: 'check',
          sentence: pictureDescription,
          detail:
            'This picture name matches more than one lesson. Include its presentation in the ZIP.',
        })
      continue
    }
    if (!placements.length) {
      const refused = attached.find(({ file }) => ctx.rows.get(file.id)?.status === 'refused')
      // A picture is placed only with its presentation in the same upload. One already stored under
      // this name means a presentation in the app uses it.
      const stored =
        !attached.length &&
        (
          await ctx.req.payload.find({
            collection: 'supporting-files',
            where: { kind: { equals: 'deck-art' }, title: { equals: artId } },
            select: { title: true },
            limit: 1,
            depth: 0,
            req: ctx.req,
          })
        ).docs.length > 0
      ctx.signatures.push([artId, stored])
      const presentation = refused ?? attached[0]
      for (const copy of copies)
        addRow(ctx, copy, {
          status: refused ? 'refused' : 'check',
          sentence: pictureDescription,
          detail: refused
            ? `Its presentation (${shortFileName(refused.file.file)}) can't be uploaded.`
            : attached.length
              ? presentationFirst(attached[0]!.file)
              : stored
                ? 'A presentation already in the app uses this picture. A picture is added only with its presentation, so upload the two together.'
                : 'No presentation in this upload or in the app uses this picture.',
          display: presentation
            ? { follows: presentation.file.id }
            : stored
              ? undefined
              : { orphan: true },
        })
      continue
    }
    for (const copy of copies.slice(1))
      addRow(ctx, copy, {
        status: 'info',
        sentence: `Same picture as ${shortFileName(file.file)}; uploaded once.`,
      })

    const changes: {
      plan: PlanDestination
      key: Parameters<typeof artWhere>[0]
      same: boolean
      replaceIds: number[]
      spec?: UploadInput
    }[] = []
    const uses = []
    const held: string[] = []
    let pictureHash: string | undefined
    for (const { plan, lesson, spec, waiting } of placements) {
      const match = { plan, lesson }
      const material = { kind: 'picture', plan, lesson, name: artId } as const
      if (ctx.setup?.keepPicture && !ctx.setup.keepPicture(file.id, material)) continue
      const official = await loadLayout(plan.id)
      const previousNumber = previousLessonNumber(match, official)
      const index = official?.lessons?.findIndex(({ number }) => number === previousNumber) ?? -1
      const lessonKeys = official ? lessonKeysAt(official, index) : []
      const lessonId = plan.lessonIds?.[lesson - 1]
      const key = {
        lessonPlan: plan.id,
        lessonNumber: lesson,
        artId,
        lessonKeys: plan.from && lessonId ? [`ares:${lessonId}`] : lessonKeys,
      }
      uses.push({ plan, lesson })
      const { docs: previous } =
        plan.id > 0 && previousNumber != null
          ? await ctx.req.payload.find({
              collection: 'supporting-files',
              where: artWhere({ ...key, lessonNumber: previousNumber, lessonKeys }),
              sort: '-id',
              select: { filename: true, contentHash: true },
              pagination: false,
              depth: 0,
              req: ctx.req,
            })
          : { docs: [] }
      const saved = previous[0]
      let same = false
      if (saved?.filename && basename(saved.filename) === saved.filename) {
        if (saved.contentHash) {
          pictureHash ??= 'data' in picture ? sha256(picture.data) : picture.hash
          same = saved.contentHash === `sha256:${pictureHash}`
        } else {
          const bytes = await readDeckArt(ctx.req, saved.filename)
          same =
            bytes !== null &&
            ('data' in picture ? bytes.equals(picture.data) : sha256(bytes) === picture.hash)
        }
      }
      // Keep the confirmation tied to the same stored rows and comparison result.
      ctx.signatures.push([key, previous.map(({ id, filename }) => ({ id, filename })), same])
      // New bytes under a picture already here would change what a person's Official shows.
      if (waiting && !same && previous.length) {
        held.push(heldPictureMessage(artId, lessonLabel(plan, lesson)))
        continue
      }
      ctx.setup?.matches(file.id, material)
      if (!same || previous.length > 1) {
        changes.push({
          plan,
          key,
          same,
          replaceIds: previous.slice(same ? 1 : 0).map(({ id }) => id),
          spec,
        })
      }
    }
    const deletes = changes.reduce((total, entry) => total + entry.replaceIds.length, 0)
    addRow(ctx, file, {
      status: !changes.length ? 'unchanged' : deletes ? 'replace' : 'new',
      sentence: pictureSentence(uses),
      detail: deletes
        ? `Deletes ${deletes} older ${deletes === 1 ? 'copy' : 'copies'} of this picture.`
        : undefined,
      ...(held.length ? { warnings: held } : {}),
      requires: [
        ...new Set(
          changes.flatMap(({ plan, spec }) => [
            ...(!spec || ctx.rows.get(spec.id)?.status === 'unchanged' ? [] : [spec.id]),
            ...(plan.from ? [plan.from] : []),
          ]),
        ),
      ],
    })
    ctx.write.push(async (tx, selected) => {
      if (!selected.has(file.id)) return
      let data: Buffer | undefined
      for (const { plan, key, same, replaceIds } of changes) {
        const { plan: lessonPlan } = resolvedPlan(tx, plan)
        if (!same) {
          data ??= 'data' in picture ? picture.data : await picture.read()
          await writeImportAttachment(
            tx.req,
            {
              lessonPlan,
              lessonNumber: key.lessonNumber,
              kind: 'deck-art',
              title: artId,
              aresReleaseDate: file.release?.date,
              setupFileDate: file.setupFileDate,
            },
            { name: picture.name, mimetype: picture.mimetype, size: picture.size, data },
            tx.written,
          )
          tx.deckPictureChanges.push({ ...key, lessonPlan })
        }
        if (replaceIds.length) tx.pictures.push({ ...key, lessonPlan, replaceIds })
      }
    })
  }
}
