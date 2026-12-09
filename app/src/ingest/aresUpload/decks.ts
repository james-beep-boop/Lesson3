import { officialAttachmentLayout } from '../../hooks/derivedDocumentAttachment'
import { lessonKeysAt } from '../../lib/derivedLessonEffects'
import { dirname } from 'node:path'

import { isSiteAdmin, isSubjectAdminFor } from '../../access'
import { deckAidsErrors, deckAidsWarnings } from '../../decks/aids'
import { artWhere, readDeckArt } from '../../decks/art'
import { findImportDeck, replacePresentationRefusal, writeImportDeck } from '../../decks/importDeck'
import {
  deckImportFingerprint,
  readImportPicture,
  type DeckImportSpec,
} from '../../decks/importFiles'
import { artIdPattern, deckArtIds, deckSpecErrors } from '../../decks/spec'
import { deckDraftsForReplacement } from '../../lib/editRecovery/kernel'
import { relId } from '../../lib/relId'
import { writeImportAttachment } from '../importSupportingFiles'
import { sha256 } from '../lessonManifest'
import {
  aidReferences,
  deckDestinations,
  deckTitles,
  fileLesson,
  hintsAgree,
  matchingAidSpec,
} from './deckMatching'
import { fileStem, pictureBytes } from './inputs'
import {
  addRow,
  lessonLabel,
  resolvedPlan,
  trackPlan,
  type PlanDestination,
  type UploadContext,
  type UploadInput,
  type UploadKind,
} from './types'

const refusal = 'You can upload presentations only for subjects and grades you administer.'
const deckDescription = 'This appears to be a presentation.'
const aidsDescription = 'This appears to be a teacher aids file.'
const pictureDescription = 'This appears to be a presentation picture.'

type Match = { plan: PlanDestination; lesson: number; manual?: boolean }
type LoadLayout = (planId: number) => ReturnType<typeof officialAttachmentLayout>
function mayUpload(ctx: UploadContext, plan: PlanDestination) {
  return (
    ctx.folder ||
    isSiteAdmin(ctx.req.user) ||
    isSubjectAdminFor(ctx.req.user, plan.subjectGrade ?? undefined)
  )
}

function matchDeck(ctx: UploadContext, file: UploadInput): Match | undefined {
  const choice = ctx.choices.destinations[file.id]
  if (choice) {
    const plan = ctx.plans.find(({ id }) => id === choice.plan)
    if (plan && !mayUpload(ctx, plan)) {
      addRow(ctx, file, {
        status: 'refused',
        denied: true,
        sentence: deckDescription,
        detail: refusal,
      })
      return
    }
    if (plan?.substrandId && plan.lessons.some(({ number }) => number === choice.lesson)) {
      return { plan, lesson: choice.lesson, manual: true }
    }
    ctx.missingDestination = true
    addRow(ctx, file, {
      status: 'check',
      sentence: deckDescription,
      picker: true,
      detail: 'That sub-strand or lesson could not be found. Choose another.',
    })
    return
  }

  const lessonId = ctx.folder ? file.lessonId : undefined
  const matches = deckDestinations(file.json!, ctx.plans, lessonId)
  const [match] = matches
  const detail =
    matches.length === 0
      ? lessonId
        ? 'The lesson ID does not match a lesson in an Official plan.'
        : 'The lesson titles do not match a lesson plan.'
      : matches.length > 1
        ? 'The lesson titles match more than one destination.'
        : !lessonId && !hintsAgree(file.path, match.plan, match.lesson)
          ? 'The lesson titles match, but the folder or file name points somewhere else.'
          : undefined

  if (matches.length === 1 && !mayUpload(ctx, match.plan)) {
    addRow(ctx, file, {
      status: 'refused',
      denied: true,
      sentence: `This appears to be the presentation for ${lessonLabel(match.plan, match.lesson)}.`,
      detail: refusal,
    })
    return
  }
  if (!detail) return match
  addRow(ctx, file, {
    status: 'check',
    sentence:
      matches.length === 1
        ? `This appears to be the presentation for ${lessonLabel(match.plan, match.lesson)}, based on its lesson titles.`
        : deckDescription,
    detail,
    picker: true,
  })
}

type Attempt = { file: UploadInput; match?: Match; aid?: UploadInput; artIds: Set<string> }

function pairAids(ctx: UploadContext, aids: UploadInput[], specs: Attempt[]) {
  const pairs = new Map<Attempt, UploadInput[]>()
  const candidates = specs.map((spec) => ({
    spec,
    titles: deckTitles(spec.file.json!),
    lesson: fileLesson(spec.file.path) ?? spec.match?.lesson ?? null,
  }))
  for (const file of aids) {
    const folder = candidates.filter(
      ({ spec }) => spec.file.set === file.set && dirname(spec.file.path) === dirname(file.path),
    )
    const match = matchingAidSpec(aidReferences(file.json!), fileLesson(file.path), folder)
    if (match) {
      const { spec } = match
      pairs.set(spec, [...(pairs.get(spec) ?? []), file])
    } else {
      addRow(ctx, file, {
        status: 'check',
        sentence: aidsDescription,
        detail: 'Put this file beside its matching presentation in the same folder.',
      })
    }
  }
  for (const [spec, files] of pairs) {
    if (files.length === 1) spec.aid = files[0]
    else
      for (const file of files)
        addRow(ctx, file, {
          status: 'check',
          sentence: aidsDescription,
          detail: 'More than one teacher aids file matches this presentation.',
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
        detail:
          'This file goes with the matching presentation. Check that presentation’s destination first.',
      })
    }
    return
  }
  const { plan, lesson, manual } = match
  const label = lessonLabel(plan, lesson)
  const sentence = `This appears to be the presentation for ${label}${manual ? ', using your choice' : ', matched by its lesson titles'}.`
  const spec: DeckImportSpec = {
    raw: file.json!,
    title: file.json!.lesson_title_short as string,
    lessonNumber: lesson,
    artIds,
    aids: aid?.json,
  }
  const key = {
    lessonPlan: plan.id,
    subjectGrade: plan.subjectGrade ?? 0,
    substrandId: plan.substrandId,
    lessonNumber: lesson,
  }
  const previousNumber = plan.previousNumbers ? plan.previousNumbers[lesson] : lesson
  const existing =
    plan.subjectGrade == null || previousNumber === undefined
      ? undefined
      : await findImportDeck(
          ctx.req,
          { ...key, lessonNumber: previousNumber },
          await loadLayout(plan.id),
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
      sentence,
      picker: true,
      detail:
        'Another plan uses this sub-strand ID and already has a presentation for this lesson.',
    })
    if (aid)
      addRow(ctx, aid, {
        status: 'check',
        sentence: aidsDescription,
        detail: 'Check the matching presentation first.',
      })
    return
  }

  const unchanged = existing?.importFingerprint === deckImportFingerprint(spec)
  if (existing && !unchanged && !ctx.folder && !isSiteAdmin(ctx.req.user)) {
    addRow(ctx, file, {
      status: 'refused',
      denied: true,
      sentence,
      detail: replacePresentationRefusal,
    })
    if (aid)
      addRow(ctx, aid, {
        status: 'refused',
        denied: true,
        sentence: aidsDescription,
        detail: 'This file goes with the presentation that needs replacing.',
      })
    return
  }
  const requires = plan.from ? [plan.from] : []
  let detail = unchanged
    ? 'The matching presentation and its saved versions stay as they are.'
    : 'Adds version 1.0.0 as Official.'
  let individual = false
  if (existing && !unchanged) {
    ctx.locks.decks.push(existing.id)
    const { docs: versions } = await ctx.req.payload.find({
      collection: 'deck-versions',
      where: { deck: { equals: existing.id } },
      select: { semver: true, author: true },
      sort: 'id',
      pagination: false,
      depth: 0,
      req: ctx.req,
    })
    const versionIds = versions.map(({ id }) => id)
    ctx.locks.versions.push(...versionIds)
    const drafts = await deckDraftsForReplacement(ctx.req, versionIds)
    const draftCount = drafts.filter((draft) => draft.has_work === true).length
    ctx.signatures.push([relId(existing.officialVersion), versions, drafts])
    // Every imported deck starts at 1.0.0. The version number also identifies a person's save
    // when its author's account has since been removed.
    const person = versions.filter((version) => version.author || version.semver !== '1.0.0').length
    individual = person > 0 || draftCount > 0
    const official = versions.find(({ id }) => id === relId(existing.officialVersion))?.semver
    detail = `Replaces the presentation for Lesson ${lesson} and deletes ${versions.length} saved ${versions.length === 1 ? 'version' : 'versions'}${person ? `, including ${person} saved by a person` : ''}.`
    if (draftCount)
      detail += ` It also deletes ${draftCount} ${draftCount === 1 ? 'draft' : 'drafts'}.`
    detail += ` ${official ? `Official changes from ${official} to 1.0.0.` : 'Adds version 1.0.0 as Official.'}`
  }
  addRow(ctx, file, {
    status: unchanged ? 'unchanged' : existing ? 'replace' : 'new',
    sentence,
    detail,
    individual,
    picker: manual,
    requires,
  })
  if (aid)
    addRow(ctx, aid, {
      status: unchanged ? 'unchanged' : 'new',
      sentence: `This appears to be the teacher aids file for ${label}.`,
      detail: unchanged
        ? 'The teacher aids are already here.'
        : 'This file is saved with the matching presentation.',
      warnings: deckAidsWarnings(aid.json, spec.raw),
      requires: [file.id],
    })
  if (!unchanged)
    ctx.write.push(async (tx, selected) => {
      if (!selected.has(file.id)) return
      const target = resolvedPlan(tx, plan)
      const { versionId } = await writeImportDeck(
        tx.req,
        { ...key, lessonPlan: target.plan, subjectGrade: target.subjectGrade },
        spec,
        existing,
        ctx.folder,
      )
      tx.deckVersions.push(versionId)
    })
}

async function checkPictures(
  ctx: UploadContext,
  pictures: UploadInput[],
  specs: Attempt[],
  loadLayout: LoadLayout,
) {
  for (const file of pictures) {
    const artId = fileStem(file.path)
    const attached = specs.filter((spec) => spec.file.set === file.set && spec.artIds.has(artId))
    const usable = attached.filter(({ file }) => {
      const row = ctx.rows.get(file.id)
      return row?.status === 'new' || row?.status === 'replace' || row?.status === 'unchanged'
    })
    const picture = file.picture!
    if (!usable.length) {
      addRow(ctx, file, {
        status: attached.some(({ file }) => ctx.rows.get(file.id)?.status === 'refused')
          ? 'refused'
          : 'check',
        sentence: pictureDescription,
        detail: 'Include the matching presentation and check where it goes.',
      })
      continue
    }
    if (
      pictures.some(
        (other) => other !== file && other.set === file.set && fileStem(other.path) === artId,
      )
    ) {
      addRow(ctx, file, {
        status: 'check',
        sentence: pictureDescription,
        detail: 'More than one picture has this art name.',
      })
      continue
    }

    const changes: {
      plan: PlanDestination
      key: Parameters<typeof artWhere>[0]
      same: boolean
      replaceIds: number[]
      spec: UploadInput
    }[] = []
    const labels = []
    for (const { file: spec, match } of usable) {
      const { plan, lesson } = match!
      const official = await loadLayout(plan.id)
      const previousNumber = plan.previousNumbers ? plan.previousNumbers[lesson] : lesson
      const index = official?.lessons?.findIndex(({ number }) => number === previousNumber) ?? -1
      const lessonKeys = official ? lessonKeysAt(official, index) : []
      const lessonId = plan.lessonIds?.[lesson - 1]
      const key = {
        lessonPlan: plan.id,
        lessonNumber: lesson,
        artId,
        lessonKeys: plan.previousNumbers ? (lessonId ? [`ares:${lessonId}`] : []) : lessonKeys,
      }
      labels.push(lessonLabel(plan, lesson))
      const { docs: previous } =
        plan.id > 0 && previousNumber !== undefined
          ? await ctx.req.payload.find({
              collection: 'supporting-files',
              where: artWhere({ ...key, lessonNumber: previousNumber, lessonKeys }),
              sort: '-id',
              select: { filename: true },
              pagination: false,
              depth: 0,
              req: ctx.req,
            })
          : { docs: [] }
      const bytes = previous[0]?.filename ? await readDeckArt(ctx.req, previous[0].filename) : null
      const same =
        bytes !== null &&
        ('data' in picture ? bytes.equals(picture.data) : sha256(bytes) === picture.hash)
      ctx.signatures.push([key, previous, same])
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
      sentence: `This appears to be the presentation picture ${artId} for ${labels.join(' / ')}.`,
      detail: deletes
        ? `Deletes ${deletes} older ${deletes === 1 ? 'copy' : 'copies'} of this picture.`
        : undefined,
      requires: [
        ...new Set(
          changes.flatMap(({ plan, spec }) => [
            ...(ctx.rows.get(spec.id)?.status === 'unchanged' ? [] : [spec.id]),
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
    const specs = files
      .filter(({ kind }) => kind === 'lesson-deck' || kind === 'deck-spec')
      .map(({ file }) => ({
        file,
        match: matchDeck(ctx, file),
        artIds: deckArtIds(file.json!),
      }))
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
          sentence: `This appears to be the presentation for ${lessonLabel(plan, lesson)}.`,
          detail: 'More than one file would go to this lesson.',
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
