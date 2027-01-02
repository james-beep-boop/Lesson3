import { dirname } from 'node:path'

import { deckAidsErrors, deckAidsWarnings } from '../../decks/aids'
import {
  deckImportHistory,
  findImportDeck,
  matchingNewestImport,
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
import {
  artIdPattern,
  deckArtIds,
  deckDocumentIds,
  deckSpecErrors,
  missingDocumentIds,
  withoutDeckIds,
} from '../../decks/spec'
import {
  addDeckDocumentIds,
  documentIdErrors,
  documentIdHolders,
  documentIdRefusal,
  newDocumentIds,
  refuseTakenDocumentIds,
  type DocumentIdHolder,
} from '../../decks/versionIdentity'
import { officialAttachmentLayout } from '../../hooks/derivedDocumentAttachment'
import { pushTo } from '../../lib/pushTo'
import { relId } from '../../lib/relId'
import { TECHNICAL_DETAILS } from '../../lib/technicalDetails'
import { deckSeries } from '../../lib/versionSeries'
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
  presentationFirst,
  previousLessonNumber,
  type LoadLayout,
  type Match,
} from './deckMatching'
import { checkPictures } from './deckPictures'
import { fileStem, pictureBytes } from './inputs'
import {
  addRow,
  lessonLabel,
  mayUploadTo,
  resolvedPlan,
  shortFileName,
  siteUpload,
  trackPlan,
  versionOutcomeDetails,
  type PlanDestination,
  type UploadContext,
  type UploadInput,
  type UploadKind,
  type UploadRow,
} from './types'

const refusal = 'You can upload presentations only for subjects and grades you administer.'
const aidsDescription = 'Teacher handouts and notes.'
const missingLesson = (lessonId: string) =>
  `Its lesson isn't in this app yet. Upload the lesson plan for this sub-strand first, or in the same upload. ${TECHNICAL_DETAILS} lesson ID ${lessonId}.`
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

function denyDeck(ctx: UploadContext, file: UploadInput, plan: PlanDestination, lesson?: number) {
  if (mayUploadTo(ctx, plan.subjectGrade)) return false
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

export type Attempt = {
  file: UploadInput
  match?: Match
  aid?: UploadInput
  artIds: Set<string>
  /** Document IDs that another presentation in this upload also has (issue 1201). */
  sharedDocumentIds?: string[]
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
      pushTo(pairs, spec, file)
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

/** Refuse a presentation, and its handouts with it. */
function refuseDeck(
  ctx: UploadContext,
  { file, aid }: Attempt,
  sentence: string,
  detail: string,
  denied?: true,
) {
  addRow(ctx, file, { status: 'refused', denied, sentence, detail })
  if (aid)
    addRow(ctx, aid, {
      status: 'refused',
      denied,
      sentence: aidsDescription,
      detail: `Goes with the presentation ${shortFileName(file.file)}, which was not imported.`,
      display: { follows: file.id },
    })
}

async function checkDeck(
  ctx: UploadContext,
  attempt: Attempt,
  loadLayout: LoadLayout,
  holders: DocumentIdHolder[],
) {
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

  const idErrors = [
    ...documentIdErrors(spec, holders, existing?.id),
    ...(attempt.sharedDocumentIds ?? []),
  ]
  if (idErrors.length) return refuseDeck(ctx, attempt, description, documentIdRefusal(idErrors))

  const history = existing ? await deckImportHistory(ctx.req, existing) : undefined
  // "Already here" only while the files are still the newest import: a deleted waiting version
  // leaves its fingerprint on the presentation (review R4).
  const stored =
    existing && history ? await matchingNewestImport(ctx.req, existing, history, spec) : null
  const unchanged = Boolean(stored)
  const newIds = stored && newDocumentIds(stored, spec)
  if (newIds === 'conflict')
    return refuseDeck(
      ctx,
      attempt,
      description,
      'The document IDs do not match this saved presentation. Check the document IDs in the upstream file.',
    )
  const missing = missingDocumentIds(spec.raw, spec.aids)
  if (missing.length)
    return refuseDeck(
      ctx,
      attempt,
      description,
      `Some documents of this presentation have a document ID, but others do not. Ask whoever made the files. ${TECHNICAL_DETAILS} missing ${missing.join(', ')}.`,
    )
  // With document IDs, the builder stops when the handouts name another lesson than the presentation.
  // Pairing compared the IDs both files have; one the presentation leaves out comes from the plan.
  const lessonIds = {
    unitId: spec.raw.unitId ?? plan.unitId,
    lessonId: spec.raw.lessonId ?? plan.lessonIds?.[lesson - 1],
  }
  const otherIds = (['unitId', 'lessonId'] as const).filter(
    (key) => aid?.json?.[key] && lessonIds[key] && aid.json[key] !== lessonIds[key],
  )
  if (spec.raw.documents && otherIds.length)
    return refuseDeck(
      ctx,
      attempt,
      description,
      `The handouts belong to a different lesson from this presentation. Ask whoever made the files. ${TECHNICAL_DETAILS} ${otherIds.map((key) => `the handouts have ${key} ${aid!.json![key]}, not ${lessonIds[key]}`).join(', ')}.`,
    )
  if (newIds && !siteUpload(ctx))
    return refuseDeck(
      ctx,
      attempt,
      description,
      'You already have this presentation. Only a Site administrator can add its document IDs.',
      true,
    )
  if (existing && !unchanged && !siteUpload(ctx)) {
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
  let detail = newIds
    ? `You already have this presentation (version ${history!.latestImport!.semver}). Its document IDs are added to that version. Nothing else changes.`
    : unchanged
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
      refuseDeck(ctx, attempt, description, replacedPresentationMessage(replaced.replacedAt!))
      return
    }
    const { nextMajor, people } = history
    const outcome = versionOutcomeDetails({
      next: nextMajor,
      previous: history.official?.semver,
      saved: people,
      series: deckSeries,
    })
    takesOver = history.officialImported
    attempt.waiting = !takesOver && Boolean(history.official)
    if (takesOver) {
      planUpdate = { nextVersion: nextMajor, details: outcome.updates }
      // The checked row is the same under either choice, so a review's tokens for both options
      // stay valid; the report shows the chosen option's text (`checkAresUpload`).
      detail = outcome.updates['add-version']
    } else {
      detail = outcome.waiting
    }
  }
  ctx.setup?.matches(file.id, { kind: 'deck', plan, lesson })
  ctx.setup?.deckUses?.(file.id, plan, lesson, artIds, Boolean(attempt.waiting))
  addRow(ctx, file, {
    status: unchanged && !newIds ? 'unchanged' : takesOver ? 'replace' : 'new',
    sentence: description,
    detail,
    ...(planUpdate ? { planUpdate } : {}),
    warnings: byId ? deckPlacementWarnings(file.path, spec.raw, plan, lesson) : [],
    picker: manual,
    requires,
    display: {
      ...(byTitle ? { review: true as const } : {}),
      placedBy: byId ? 'id' : byTitle ? 'title' : undefined,
    },
  })
  if (aid)
    addRow(ctx, aid, {
      status: unchanged && !newIds?.aids.length ? 'unchanged' : 'new',
      sentence: sentence(`Teacher handouts and notes for ${label}`),
      detail: newIds?.aids.length
        ? 'You already have these. Their document IDs are added.'
        : unchanged
          ? 'You already have these. Nothing changes.'
          : 'Kept with its presentation.',
      warnings: deckAidsWarnings(aid.json, spec.raw),
      requires: [file.id],
    })
  if (existing && stored && newIds)
    ctx.write.push(async (tx, selected) => {
      if (!selected.has(file.id)) return
      await refuseTakenDocumentIds(tx.req, spec, existing.id)
      await addDeckDocumentIds(tx.req, existing.id, stored.id, newIds)
      if (relId(existing.officialVersion) === stored.id) tx.deckVersions.push(stored.id)
    })
  if (!unchanged)
    ctx.write.push(async (tx, selected) => {
      if (!selected.has(file.id)) return
      const target = resolvedPlan(tx, plan)
      const update = ctx.choices.planUpdate ?? 'add-version'
      const { versionId, official } = await writeImportDeck(
        tx.req,
        { ...key, lessonPlan: target.plan, subjectGrade: target.subjectGrade },
        spec,
        existing && {
          deck: existing,
          update,
          expectedSemver: takesOver && update === 'replace' ? '1.0.0' : history?.nextMajor,
        },
        ctx.folder,
      )
      if (official) tx.deckVersions.push(versionId)
    })
}

/** A file that is right apart from its ARES IDs is still that kind of file, so the report says why. */
function contentErrors(json: Record<string, unknown>, errorsOf: (raw: unknown) => string[]) {
  const errors = errorsOf(json).slice(0, 4).join(' · ')
  if (!errors) return null
  return errorsOf(withoutDeckIds(json)).length ? errors : { candidateError: errors }
}

const deckCheck = ({ json }: UploadInput) =>
  !json ? 'The presentation needs a JSON object.' : contentErrors(json, deckSpecErrors)

export const lessonDecks: UploadKind = {
  checks: {
    'lesson-deck': deckCheck,
    'deck-spec': deckCheck,
    'teacher-aids': ({ json }) =>
      !json ? 'The teacher aids need a JSON object.' : contentErrors(json, deckAidsErrors),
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
      if (key) pushTo(sidecars, key, file)
      const used = !!key && specKeys.has(key)
      addRow(ctx, file, {
        status: 'info',
        sentence: used
          ? 'ID file. It checks that its presentation goes with the right lesson plan. It is not kept.'
          : "ID file. Its presentation is missing from this upload or couldn't be read, so it was not used. It is not kept.",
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
      pushTo(groups, key, spec)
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
    const documentIds = specs
      .filter(({ match }) => match)
      .flatMap((spec) =>
        deckDocumentIds(spec.file.json, spec.aid?.json).map((id) => ({ spec, id })),
      )
    const idOwners = new Map<string, Attempt>()
    for (const { spec, id } of documentIds) {
      const other = idOwners.get(id.id) ?? spec
      idOwners.set(id.id, other)
      if (other === spec) continue
      for (const [attempt, source] of [
        [spec, other],
        [other, spec],
      ])
        (attempt.sharedDocumentIds ??= []).push(
          `${id.id} is also in ${shortFileName(source.file.file)} or its handouts`,
        )
    }
    const holders = await documentIdHolders(
      ctx.req,
      documentIds.map(({ id }) => id),
    )
    for (const spec of specs) await checkDeck(ctx, spec, loadLayout, holders)
    await checkPictures(
      ctx,
      files.filter(({ kind }) => kind === 'deck-art').map(({ file }) => file),
      specs,
      loadLayout,
    )
  },
}
