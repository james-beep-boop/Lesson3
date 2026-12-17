import { basename, dirname } from 'node:path'

import { isSiteAdmin, isSubjectAdminFor } from '../../access'
import { deckAidsErrors, deckAidsWarnings } from '../../decks/aids'
import { artWhere, readDeckArt } from '../../decks/art'
import {
  deckImportHistory,
  findImportDeck,
  heldPictureMessage,
  isNewestDeckImport,
  replacedDeckVersion,
  replacedPresentationMessage,
  replacePresentationRefusal,
  writeImportDeck,
} from '../../decks/importDeck'
import {
  deckIdsAgree,
  deckSidecarKind,
  readImportPicture,
  type DeckImportSpec,
} from '../../decks/importFiles'
import { artIdPattern, deckArtIds, deckSpecErrors } from '../../decks/spec'
import { officialAttachmentLayout } from '../../hooks/derivedDocumentAttachment'
import { lessonKeysAt } from '../../lib/derivedLessonEffects'
import { relId } from '../../lib/relId'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import { deckSeries } from '../../lib/versionSeries'
import { writeImportAttachment } from '../importSupportingFiles'
import { sha256 } from '../lessonManifest'
import {
  aidReferences,
  deckDestinations,
  deckFileKey,
  deckIdentityKnown,
  deckPlacementWarnings,
  deckTitles,
  fileLesson,
  folderSubstrand,
  hintsAgree,
  matchingAidSpec,
} from './deckMatching'
import { fileStem, pictureBytes } from './inputs'
import {
  addRow,
  lessonLabel,
  planLabel,
  resolvedPlan,
  shortFileName,
  trackPlan,
  type PlanDestination,
  type UploadContext,
  type UploadInput,
  type UploadKind,
  type UploadRow,
} from './types'

const refusal = 'You can upload presentations only for subjects and grades you administer.'
const aidsDescription = 'Teacher handouts and notes.'
const pictureDescription = 'Presentation picture.'
const missingLesson = (lessonId: string) =>
  `Its lesson isn't in this app yet. Upload the lesson plan for this sub-strand first, or in the same upload. ${TECHNICAL_DETAILS} lesson ID ${lessonId}.`
// Names the presentation, since the report keeps the order of the files in the upload.
const presentationFirst = (presentation: UploadInput) =>
  `Decide on its presentation (${shortFileName(presentation.file)}) first.`
// The review groups presentations waiting for their lesson plans by sub-strand.
const waitingForPlan = (file: UploadInput) => ({
  display: { waitingForPlan: folderSubstrand(file.path) },
})
const otherSubstrand = (unitId: unknown, lessonId: unknown) =>
  `This presentation belongs to a different sub-strand from its lesson plan here. Ask whoever made the files. ${TECHNICAL_DETAILS} unit ID ${unitId}${lessonId ? `, lesson ID ${lessonId}` : ''}.`

// Ends a sentence with a full stop unless a lesson title already ended it ("…Wilt?").
const sentence = (text: string) => (/[.?!]$/.test(text) ? text : `${text}.`)

// The presentation's own short title says which file this is before it has a lesson.
function deckDescription(file: UploadInput) {
  const title = file.json?.lesson_title_short
  return typeof title === 'string' && title.trim()
    ? sentence(`Presentation: ${title.trim()}`)
    : 'Presentation.'
}

// "Lesson 3", "Lessons 3 and 4", "Lessons 2, 3 and 4".
function lessonsPhrase(numbers: number[]) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b)
  if (sorted.length === 1) return `Lesson ${sorted[0]}`
  return `Lessons ${sorted.slice(0, -1).join(', ')} and ${sorted[sorted.length - 1]}`
}

// "Picture used in Chemistry Grade 10 · 2.1 Acids and Bases, Lessons 3 and 4."
export function pictureSentence(uses: { plan: PlanDestination; lesson: number }[]) {
  const byPlan = new Map<string, number[]>()
  for (const { plan, lesson } of uses) {
    const label = planLabel(plan)
    byPlan.set(label, [...(byPlan.get(label) ?? []), lesson])
  }
  const places = [...byPlan].map(([label, lessons]) => `${label}, ${lessonsPhrase(lessons)}`)
  return `Picture used in ${places.join('; ')}.`
}

type Match = { plan: PlanDestination; lesson: number; manual?: boolean; byId?: boolean }
type LoadLayout = (planId: number) => ReturnType<typeof officialAttachmentLayout>

function previousLessonNumber({ plan, lesson }: Match, official: Awaited<ReturnType<LoadLayout>>) {
  const id = plan.lessonIds?.[lesson - 1]
  if (plan.from && id && official?.lessons?.some((row) => row.lessonId))
    return official.lessons.find((row) => row.lessonId === id)?.number
  return plan.previousNumbers ? plan.previousNumbers[lesson] : lesson
}

function mayUpload(ctx: UploadContext, plan: PlanDestination) {
  return (
    ctx.folder ||
    isSiteAdmin(ctx.req.user) ||
    isSubjectAdminFor(ctx.req.user, plan.subjectGrade ?? undefined)
  )
}

function denyDeck(ctx: UploadContext, file: UploadInput, plan: PlanDestination, lesson?: number) {
  if (mayUpload(ctx, plan)) return false
  addRow(ctx, file, {
    status: 'refused',
    denied: true,
    sentence: sentence(`Presentation for ${lessonLabel(plan, lesson)}`),
    detail: refusal,
  })
  return true
}

function matchDeck(ctx: UploadContext, file: UploadInput): Match | undefined {
  const raw = file.json!
  const { lessonId, unitId } = raw
  const choice = ctx.choices.destinations[file.id]
  const chosen = choice && ctx.plans.find(({ id }) => id === choice.plan)
  const matches = deckDestinations(raw, ctx.plans)
  const [match] = matches
  if (typeof lessonId === 'string' && ctx.plans.some((plan) => deckIdentityKnown(raw, plan))) {
    if (matches.length === 1) {
      if (denyDeck(ctx, file, match.plan, match.lesson)) return
      if (!choice || (choice.plan === match.plan.id && choice.lesson === match.lesson))
        return { ...match, byId: true }
      addRow(ctx, file, {
        status: 'refused',
        sentence: deckDescription(file),
        detail: `This presentation is for ${lessonLabel(match.plan, match.lesson)}, not the lesson you chose.`,
      })
      return
    }
    const otherUnit = ctx.plans.some((plan) => plan.lessonIds?.includes(lessonId))
    addRow(ctx, file, {
      status: 'check',
      sentence: deckDescription(file),
      detail:
        matches.length > 1
          ? `Two lesson plans here claim this lesson. Ask a Site administrator. ${TECHNICAL_DETAILS} lesson ID ${lessonId}.`
          : unitId && otherUnit
            ? otherSubstrand(unitId, lessonId)
            : missingLesson(lessonId),
    })
    return
  }
  if (
    typeof lessonId === 'string' &&
    (choice ? chosen?.lessonIds?.some(Boolean) : !matches.length)
  ) {
    addRow(ctx, file, {
      status: 'check',
      sentence: deckDescription(file),
      detail: missingLesson(lessonId),
      // No lesson plan here knows this presentation yet; a chosen plan that lacks it is not one.
      ...(choice ? {} : waitingForPlan(file)),
    })
    return
  }

  if (choice) {
    const plan = chosen
    if (plan && denyDeck(ctx, file, plan)) return
    if (plan?.substrandId && plan.lessons.some(({ number }) => number === choice.lesson)) {
      return { plan, lesson: choice.lesson, manual: true }
    }
    ctx.missingDestination = true
    addRow(ctx, file, {
      status: 'check',
      sentence: deckDescription(file),
      picker: true,
      detail: "The sub-strand or lesson you chose isn't here any more. Choose another.",
    })
    return
  }

  const detail =
    matches.length === 0
      ? "Couldn't tell which lesson this is for. Choose the lesson."
      : matches.length > 1
        ? 'The titles fit more than one lesson. Choose the lesson.'
        : !hintsAgree(file.path, match.plan, match.lesson)
          ? 'The titles and the folder disagree about the lesson. Choose the right lesson.'
          : undefined

  if (matches.length === 1 && denyDeck(ctx, file, match.plan, match.lesson)) return
  if (!detail) return match
  addRow(ctx, file, {
    status: 'check',
    sentence:
      matches.length === 1
        ? `Presentation for ${lessonLabel(match.plan, match.lesson)} (matched by lesson title; check it's the right lesson).`
        : deckDescription(file),
    detail,
    picker: true,
  })
}

type Attempt = {
  file: UploadInput
  match?: Match
  aid?: UploadInput
  artIds: Set<string>
  /** After this upload, the presentation waits behind a person's Official (issue 772). */
  waiting?: boolean
}

function pairAids(ctx: UploadContext, aids: UploadInput[], specs: Attempt[]) {
  const pairs = new Map<Attempt, UploadInput[]>()
  const candidates = specs.map((spec) => ({
    spec,
    titles: deckTitles(spec.file.json!),
    lesson: fileLesson(spec.file.path) ?? spec.match?.lesson ?? null,
    lessonId: spec.file.json!.lessonId,
    unitId: spec.file.json!.unitId,
  }))
  for (const file of aids) {
    const folder = candidates.filter(
      ({ spec }) => spec.file.set === file.set && dirname(spec.file.path) === dirname(file.path),
    )
    const match = matchingAidSpec(
      aidReferences(file.json!),
      fileLesson(file.path),
      folder,
      file.json!,
    )
    if (match) {
      const { spec } = match
      pairs.set(spec, [...(pairs.get(spec) ?? []), file])
      continue
    }
    // Handouts pair only within a folder, so say where the presentation is when it is elsewhere.
    const elsewhere = matchingAidSpec(
      aidReferences(file.json!),
      fileLesson(file.path),
      candidates.filter(({ spec }) => !folder.some((other) => other.spec === spec)),
      file.json!,
    )
    addRow(ctx, file, {
      status: 'check',
      sentence: aidsDescription,
      detail: elsewhere
        ? `Its presentation is in another folder (${shortFileName(elsewhere.spec.file.file)}). Put the two files in the same folder and upload again.`
        : "Its presentation isn't in this upload. Upload the two files together, in the same folder.",
      display: { companionKey: deckFileKey(file) },
    })
  }
  for (const [spec, files] of pairs) {
    if (files.length === 1) spec.aid = files[0]
    else
      for (const file of files)
        addRow(ctx, file, {
          status: 'check',
          sentence: aidsDescription,
          detail: 'Two handout files match this presentation. Keep one.',
        })
  }
}

async function checkDeck(ctx: UploadContext, attempt: Attempt, loadLayout: LoadLayout) {
  const { file, match, aid, artIds } = attempt
  if (!match) {
    if (aid) {
      const row = ctx.rows.get(file.id)
      addRow(ctx, aid, {
        status: row?.status === 'refused' ? 'refused' : 'check',
        sentence: aidsDescription,
        detail: presentationFirst(file),
        display: { follows: file.id },
      })
    }
    return
  }
  const { plan, lesson, manual, byId } = match
  const label = lessonLabel(plan, lesson)
  const byTitle = !byId && !manual
  const description = sentence(
    `Presentation for ${label}${manual ? ' (your choice)' : byTitle ? " (matched by lesson title; check it's the right lesson)" : ''}`,
  )
  const spec: DeckImportSpec = {
    raw: file.json!,
    title: file.json!.lesson_title_short as string,
    lessonNumber: lesson,
    artIds,
    aids: aid?.json,
    aresReleaseDate: file.release?.date,
    setupFileDate: file.setupFileDate,
  }
  const key = {
    lessonPlan: plan.id,
    subjectGrade: plan.subjectGrade ?? 0,
    substrandId: plan.substrandId,
    lessonNumber: lesson,
  }
  const official = plan.id > 0 ? await loadLayout(plan.id) : null
  const previousNumber = previousLessonNumber(match, official)
  const existing =
    plan.subjectGrade == null || previousNumber == null
      ? undefined
      : await findImportDeck(
          ctx.req,
          {
            ...key,
            substrandId: official?.meta?.substrand_id?.trim() || key.substrandId,
            lessonNumber: previousNumber,
          },
          official,
        )
  trackPlan(ctx, plan)
  ctx.signatures.push([
    plan.id,
    plan.official,
    plan.from,
    lesson,
    existing?.id,
    existing?.importFingerprint,
  ])
  if (existing && relId(existing.lessonPlan) !== plan.id) {
    addRow(ctx, file, {
      status: 'check',
      sentence: description,
      picker: true,
      detail:
        'Another lesson plan uses this sub-strand number and already has a presentation for this lesson. Choose the lesson.',
    })
    if (aid)
      addRow(ctx, aid, {
        status: 'check',
        sentence: aidsDescription,
        detail: presentationFirst(file),
        display: { follows: file.id },
      })
    return
  }

  const history = existing ? await deckImportHistory(ctx.req, existing) : undefined
  // "Already here" only while the files are still the newest import: a deleted waiting version
  // leaves its fingerprint on the presentation (review R4).
  const unchanged = Boolean(
    existing && history && (await isNewestDeckImport(ctx.req, existing, history, spec)),
  )
  if (existing && !unchanged && !ctx.folder && !isSiteAdmin(ctx.req.user)) {
    addRow(ctx, file, {
      status: 'refused',
      denied: true,
      sentence: description,
      detail: replacePresentationRefusal,
    })
    if (aid)
      addRow(ctx, aid, {
        status: 'refused',
        denied: true,
        sentence: aidsDescription,
        detail: `Goes with the presentation ${shortFileName(file.file)}, which only a Site administrator can replace.`,
        display: { follows: file.id },
      })
    return
  }
  const requires = plan.from ? [plan.from] : []
  let detail = unchanged
    ? 'You already have this presentation. Nothing changes.'
    : 'Added as the Official presentation.'
  let takesOver = false
  let planUpdate: UploadRow['planUpdate']
  if (existing) ctx.locks.decks.push(existing.id)
  // An unchanged presentation may still be waiting, which holds its changed pictures.
  if (existing && history && unchanged) {
    attempt.waiting = history.waiting
    ctx.signatures.push([existing.id, history.waiting, history.latestImport?.id])
  }
  if (existing && history && !unchanged) {
    ctx.signatures.push([relId(existing.officialVersion), existing.round, history.versions])
    // Old files can't creep back (issue 772): the presentation a replace archived is refused.
    const replaced = await replacedDeckVersion(ctx.req, history.versions, spec)
    if (replaced) {
      addRow(ctx, file, {
        status: 'refused',
        sentence: description,
        detail: replacedPresentationMessage(replaced.replacedAt!),
      })
      if (aid)
        addRow(ctx, aid, {
          status: 'refused',
          sentence: aidsDescription,
          detail: `Goes with the presentation ${shortFileName(file.file)}, which was not imported.`,
          display: { follows: file.id },
        })
      return
    }
    const { nextMajor, people } = history
    takesOver = history.officialImported
    attempt.waiting = !takesOver && Boolean(history.official)
    if (takesOver) {
      const stay =
        people === 0
          ? ''
          : ` ${people} saved ${people === 1 ? 'version stays' : 'versions stay'}, marked '${deckSeries.olderLabel}'.`
      const details = {
        replace: `Replaces the Official (version ${history.official!.semver}) with a new version 1.0.0.${stay}`,
        'add-version': `This becomes the new Official version (${nextMajor}). Earlier versions are kept.`,
      }
      planUpdate = { nextVersion: nextMajor, details }
      // The checked row is the same under either choice, so a review's tokens for both options
      // stay valid; the report shows the chosen option's text (`checkAresUpload`).
      detail = details['add-version']
    } else {
      detail = history.official
        ? `A teacher's version is Official, so this comes in as version ${nextMajor} for the subject-grade administrator.`
        : `Saved as version ${nextMajor}. It becomes Official when the subject-grade administrator chooses.`
    }
  }
  ctx.setup?.matches(file.id, { kind: 'deck', plan, lesson })
  ctx.setup?.deckUses?.(file.id, plan, lesson, artIds, Boolean(attempt.waiting))
  addRow(ctx, file, {
    status: unchanged ? 'unchanged' : takesOver ? 'replace' : 'new',
    sentence: description,
    detail,
    ...(planUpdate ? { planUpdate } : {}),
    warnings: byId ? deckPlacementWarnings(file.path, spec.raw, plan, lesson) : [],
    picker: manual,
    requires,
    ...(byTitle ? { display: { review: true } } : {}),
  })
  if (aid)
    addRow(ctx, aid, {
      status: unchanged ? 'unchanged' : 'new',
      sentence: sentence(`Teacher handouts and notes for ${label}`),
      detail: unchanged
        ? 'You already have these. Nothing changes.'
        : 'Kept with its presentation.',
      warnings: deckAidsWarnings(aid.json, spec.raw),
      requires: [file.id],
    })
  if (!unchanged)
    ctx.write.push(async (tx, selected) => {
      if (!selected.has(file.id)) return
      const target = resolvedPlan(tx, plan)
      const { versionId, official } = await writeImportDeck(
        tx.req,
        { ...key, lessonPlan: target.plan, subjectGrade: target.subjectGrade },
        spec,
        existing && { deck: existing, update: ctx.choices.planUpdate ?? 'add-version' },
        ctx.folder,
      )
      if (official) tx.deckVersions.push(versionId)
    })
}

async function checkPictures(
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

const deckCheck = ({ json }: UploadInput) =>
  !json
    ? 'The presentation needs a JSON object.'
    : deckSpecErrors(json).slice(0, 4).join(' · ') || null

export const lessonDecks: UploadKind = {
  checks: {
    'lesson-deck': deckCheck,
    'deck-spec': deckCheck,
    'teacher-aids': ({ json }) =>
      !json
        ? 'The teacher aids need a JSON object.'
        : deckAidsErrors(json).slice(0, 4).join(' · ') || null,
    'presentation-ids': ({ path }) =>
      deckSidecarKind(path) === 'presentation-ids' ? null : 'Use a presentation ID file.',
    'presentation-layout': ({ path }) =>
      deckSidecarKind(path) === 'presentation-layout' ? null : 'Use a presentation layout file.',
    'deck-art': async (file) => {
      const id = fileStem(file.path)
      if (file.picture) return null
      if (
        !artIdPattern.test(id) ||
        file.bytes.length > 10 * 1024 * 1024 ||
        !pictureBytes(file.bytes)
      )
        return 'Choose a PNG, JPEG or WebP presentation picture.'
      const picture = await readImportPicture(id, file.bytes)
      if (!picture) return 'The picture could not be read.'
      file.picture = picture
      return null
    },
  },
  async preflight(ctx, files) {
    const specFiles = files.filter(({ kind }) => kind === 'lesson-deck' || kind === 'deck-spec')
    const counts = new Map<unknown, number>()
    for (const { file } of specFiles) {
      const id = file.json!.lessonId
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const sidecars = new Map<string, UploadInput[]>()
    // An ID file is used when a presentation in this upload sits beside it with the same lesson.
    const specKeys = new Set(specFiles.map(({ file }) => deckFileKey(file)))
    for (const { file, kind } of files) {
      if (kind === 'presentation-layout')
        addRow(ctx, file, {
          status: 'info',
          sentence: 'Layout file. It describes how the presentation is laid out. It is not kept.',
        })
      if (kind !== 'presentation-ids') continue
      const key = deckFileKey(file)
      if (key) sidecars.set(key, [...(sidecars.get(key) ?? []), file])
      const used = !!key && specKeys.has(key)
      addRow(ctx, file, {
        status: 'info',
        sentence: used
          ? 'ID file. It checks that its presentation goes with the right lesson plan. It is not kept.'
          : 'ID file. No presentation in this upload goes with it, so it was not used. It is not kept.',
        display: { idFile: used ? 'used' : 'unused' },
      })
    }
    const specs: Attempt[] = specFiles.map(({ file }) => {
      let match = matchDeck(ctx, file)
      const { lessonId, unitId } = file.json!
      const key = deckFileKey(file)
      const ids = key ? sidecars.get(key) : undefined
      const detail =
        file.duplicateDeckLessonId || (counts.get(lessonId) ?? 0) > 1
          ? `Two presentations in this upload have the same lesson ID. Keep one. ${TECHNICAL_DETAILS} lesson ID ${lessonId}.`
          : ids?.some(({ json }) => !deckIdsAgree(file.json!, json))
            ? "This presentation and its ID file don't agree. Ask whoever made the files."
            : unitId && match?.plan.unitId && unitId !== match.plan.unitId
              ? otherSubstrand(unitId, lessonId)
              : undefined
      if (detail && ctx.rows.get(file.id)?.status !== 'refused') {
        addRow(ctx, file, { status: 'check', sentence: deckDescription(file), detail })
        match = undefined
      }
      return {
        file,
        match,
        artIds: deckArtIds(file.json!),
      }
    })
    const groups = new Map<string, Attempt[]>()
    for (const spec of specs) {
      if (!spec.match) continue
      const { plan, lesson } = spec.match
      const key = JSON.stringify([plan.subject, plan.grade, plan.substrandId, lesson])
      groups.set(key, [...(groups.get(key) ?? []), spec])
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue
      for (const spec of group) {
        const { plan, lesson } = spec.match!
        addRow(ctx, spec.file, {
          status: 'check',
          sentence: sentence(`Presentation for ${lessonLabel(plan, lesson)}`),
          detail: 'Two presentations in this upload are for the same lesson. Keep one.',
          picker: true,
        })
        spec.match = undefined
      }
    }
    pairAids(
      ctx,
      files.filter(({ kind }) => kind === 'teacher-aids').map(({ file }) => file),
      specs,
    )
    const layouts = new Map<number, ReturnType<LoadLayout>>()
    const loadLayout: LoadLayout = async (planId) => {
      if (planId <= 0) return null
      const layout = layouts.get(planId) ?? officialAttachmentLayout(ctx.req, planId)
      layouts.set(planId, layout)
      return layout
    }
    for (const spec of specs) await checkDeck(ctx, spec, loadLayout)
    await checkPictures(
      ctx,
      files.filter(({ kind }) => kind === 'deck-art').map(({ file }) => file),
      specs,
      loadLayout,
    )
  },
}
