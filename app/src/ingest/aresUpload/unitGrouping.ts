import path from 'node:path'

import { pushTo } from '../../lib/pushTo'
import { documentConflicts, planDocumentConflicts } from '../documentIdentity'
import {
  isQuizDocument,
  matchSupportingFileName,
  parseSupportingFileName,
  type SupportingFileTarget,
} from '../supportingFileNames'
import {
  deckDestinations,
  deckFileKey,
  fileLesson,
  matchingAidSpec,
  type deckTitles,
} from './deckMatching'
import type { IndexedFile } from './indexFile'
import { fileStem } from './inputs'
import { indexQuizStems, officialQuizFilePrefix } from './quizLists'
import { knownUploadKind } from './registry'
import type { PlanDestination, UploadChoices } from './types'

type IndexedUnit = { label: string; files: IndexedFile[] }

function legacyKey(plan: PlanDestination) {
  return JSON.stringify([plan.subject.trim(), plan.grade, plan.substrandId])
}

function nameKey(plan: PlanDestination) {
  return JSON.stringify([plan.subject.trim(), plan.grade, plan.title.trim()])
}

function unitLabel(plan: PlanDestination) {
  return plan.unitId ? `${plan.unitId} (${plan.title})` : plan.title
}

export function groupIntoUnits(
  indexedFiles: readonly IndexedFile[],
  official: readonly PlanDestination[],
  listUnknown?: true,
) {
  // Routing adds errors and duplicate flags. Keep the caller's index intact and use the same
  // copy of a file in every unit that needs it.
  const files = indexedFiles.map((file) => ({ ...file }))
  // A shared ID must refuse both files even when they go into separate units.
  const planConflicts = planDocumentConflicts(
    files.flatMap((item) =>
      (item.planDocuments ?? []).map(({ kind, id }) => ({ item, file: item.file, kind, id })),
    ),
  )
  for (const [file, reason] of planConflicts) file.documentConflict = reason
  const incoming = files.flatMap(({ plan }) => (plan ? [plan] : []))

  const plans = [...incoming, ...official]
  const officialByLegacy = new Map(official.map((plan) => [legacyKey(plan), plan]))
  const boundIds = new Set(official.map((plan) => plan.boundUnitId ?? plan.unitId))
  const unbound = official.filter((plan) => !plan.boundUnitId && !plan.unitId)
  const named = new Map<string, PlanDestination[]>()
  const numbered = new Map<string, PlanDestination[]>()
  for (const saved of unbound) {
    const name = nameKey(saved)
    const number = legacyKey(saved)
    pushTo(named, name, saved)
    if (saved.substrandId) pushTo(numbered, number, saved)
  }
  const claimants = new Map<number, string[]>()
  const touching = new Map<number, string[]>()
  const incomingNumbers = new Map<string, string[]>()
  for (const file of files) {
    const plan = file.plan
    if (
      file.kind !== 'lesson-plan' ||
      file.error ||
      file.documentConflict ||
      !plan?.unitId ||
      boundIds.has(plan.unitId)
    )
      continue
    const number = legacyKey(plan)
    if (plan.substrandId) pushTo(incomingNumbers, number, plan.unitId)
    const matches = named.get(nameKey(plan)) ?? []
    const candidates = matches.length ? matches : (numbered.get(number) ?? [])
    for (const saved of candidates) {
      pushTo(touching, saved.id, plan.unitId)
      if (matches.length === 1) pushTo(claimants, saved.id, plan.unitId)
    }
  }
  function keyOf(plan: PlanDestination) {
    const unitId = plan.boundUnitId || plan.unitId
    if (unitId) return unitId
    const claims = claimants.get(plan.id)
    if (claims?.length === 1) return claims[0]
    if (!plan.substrandId) return `plan ${plan.id}`
    const legacy = legacyKey(plan)
    const counterpart = plan.id > 0 ? undefined : officialByLegacy.get(legacy)
    return counterpart?.unitId || legacy
  }
  const incomingKeys = new Set(incoming.map(keyOf))
  const byId = new Map(plans.map((plan) => [plan.id, plan]))
  const byFolder = new Map<string, Set<string>>()
  const labels = new Map([...official, ...incoming].map((plan) => [keyOf(plan), unitLabel(plan)]))
  function rememberFolder(folder: string, key: string) {
    if (folder === '.') return
    const keys = byFolder.get(folder) ?? new Set()
    keys.add(key)
    byFolder.set(folder, keys)
  }
  for (const { plan, path: name } of files) {
    if (plan) rememberFolder(path.posix.dirname(name), keyOf(plan))
  }
  for (const plan of plans) {
    if (typeof plan.outputDir === 'string' && plan.outputDir)
      rememberFolder(plan.outputDir.replaceAll('\\', '/').replace(/\/$/, ''), keyOf(plan))
  }

  function nearby(name: string) {
    let folder = path.posix.dirname(name)
    while (folder !== '.') {
      const keys = byFolder.get(folder)
      if (keys?.size) return keys.size === 1 ? [...keys][0] : undefined
      folder = path.posix.dirname(folder)
    }
    return incomingKeys.size === 1 ? [...incomingKeys][0] : undefined
  }

  const plansByLesson = new Map<string, IndexedFile>()
  for (const file of files) {
    if (file.kind !== 'lesson-plan' || file.documentConflict || !file.plan) continue
    for (const lessonId of file.plan.lessonIds ?? []) {
      if (!lessonId) continue
      const previous = plansByLesson.get(lessonId)
      if (previous?.plan && keyOf(previous.plan) !== keyOf(file.plan)) {
        file.error = previous.error = `More than one unit gives lesson ID ${lessonId}.`
      }
      plansByLesson.set(lessonId, file)
    }
  }

  const units = new Map<string, IndexedUnit>()
  function add(file: IndexedFile, key = nearby(file.path) ?? file.path) {
    const unit = units.get(key) ?? { label: labels.get(key) ?? key, files: [] }
    unit.files.push(file)
    units.set(key, unit)
  }

  // Index the whole folder's destinations so splitting it cannot hide an ambiguous title or prefix.
  const quizStems = indexQuizStems(files.flatMap(({ quizList }) => (quizList ? [quizList] : [])))
  const quizUnits = new Map<string, Set<string>>()
  const targets = new Map<string, SupportingFileTarget[]>()
  for (const plan of plans) {
    for (const prefix of new Set([plan.prefix, officialQuizFilePrefix(plan)])) {
      if (!prefix) continue
      const units = quizUnits.get(prefix) ?? new Set<string>()
      units.add(keyOf(plan))
      quizUnits.set(prefix, units)
    }
    if (!plan.prefix) continue
    const target = {
      id: plan.id,
      lessons: new Set(plan.lessons.map(({ number }) => number)),
    }
    const entries = targets.get(plan.prefix) ?? []
    const sameUnit = entries.find((entry) => keyOf(byId.get(entry.id)!) === keyOf(plan))
    if (sameUnit)
      entries[entries.indexOf(sameUnit)] = {
        ...target,
        lessons: new Set([...sameUnit.lessons, ...target.lessons]),
      }
    else entries.push(target)
    targets.set(plan.prefix, entries)
  }
  const art = new Map<string, Set<string>>()
  const decksByFile = new Map<string, Set<string>>()
  const decksByLesson = new Map<string, IndexedFile>()
  const decks: {
    file: IndexedFile
    unit: string
    titles: ReturnType<typeof deckTitles>
    lesson: number | null
    lessonId?: unknown
    unitId?: unknown
  }[] = []
  for (const file of files) {
    if (file.plan) {
      add(file, keyOf(file.plan))
    } else if (file.deck) {
      const { lessonId, unitId } = file.deck.match
      const matches = deckDestinations(file.deck.match, plans)
      const keys = new Set(matches.map(({ plan }) => keyOf(plan)))
      const key = keys.size === 1 ? [...keys][0] : (nearby(file.path) ?? file.path)
      if (keys.size > 1) file.error = 'This presentation matches more than one unit.'
      add(file, key)
      if (file.deck.titles) {
        const fileKey = deckFileKey(file)
        if (fileKey !== undefined) {
          const units = decksByFile.get(fileKey) ?? new Set()
          units.add(key)
          decksByFile.set(fileKey, units)
        }
        if (typeof lessonId === 'string') {
          const previous = decksByLesson.get(lessonId)
          if (previous) file.duplicateDeckLessonId = previous.duplicateDeckLessonId = true
          decksByLesson.set(lessonId, file)
        }
        decks.push({
          file,
          unit: key,
          titles: file.deck.titles,
          lesson: fileLesson(file.path) ?? matches[0]?.lesson ?? null,
          lessonId,
          unitId,
        })
        for (const id of file.deck.art) {
          const keys = art.get(id) ?? new Set()
          keys.add(key)
          art.set(id, keys)
        }
      }
    }
  }
  // Compared over the whole upload: files that share an ID may name different units.
  const conflicts = documentConflicts(
    files.flatMap(({ id, hash, identity }) =>
      identity && !('problem' in identity) ? [{ id, hash, identity }] : [],
    ),
    new Set(files.flatMap(({ claimedIds }) => claimedIds ?? [])),
  )
  for (const file of files) {
    if (file.plan || file.deck) continue
    const { kind, path: name, aid, identity } = file
    if (identity) {
      file.documentConflict = conflicts.get(file.id)
      add(file, 'problem' in identity ? undefined : identity.unitId)
      continue
    }
    const pictureUnits =
      !file.declared || knownUploadKind(file.declared) ? art.get(fileStem(name)) : undefined
    const supporting = parseSupportingFileName(name)
    if (kind === 'deck-art' || (pictureUnits && !kind)) {
      if (!kind) file.error ??= 'The presentation picture could not be read.'
      if (pictureUnits?.size) for (const key of pictureUnits) add(file, key)
      else add(file)
    } else if (file.quizList) {
      add(file, file.quizList.unitId)
    } else if (kind === 'presentation-ids') {
      const fileKey = deckFileKey(file)
      const units = fileKey && decksByFile.get(fileKey)
      if (units && units.size) for (const unit of units) add(file, unit)
      else add(file)
    } else if (supporting && (kind === 'supporting-file' || !file.declared)) {
      if (isQuizDocument(supporting.kind) && supporting.lessonNumber !== null) {
        const quiz = quizStems.get(supporting.stem)
        const keys = quizUnits.get(supporting.prefix)
        if (quiz === null) file.error ??= 'More than one quiz-list entry matches this file name.'
        if (quiz === undefined) {
          if (supporting.literalPrefix && quizUnits.has(supporting.literalPrefix))
            file.error ??= 'The name also matches a whole sub-strand.'
          else if (keys && keys.size > 1)
            file.error ??= 'More than one sub-strand has this file prefix.'
        }
        if (!kind) file.error ??= 'Use a matching Word or PDF file.'
        add(file, quiz?.list.unitId ?? (keys?.size === 1 ? [...keys][0] : undefined))
        continue
      }
      const match = matchSupportingFileName(supporting, targets)
      if (!kind) file.error ??= 'Use a matching Word or PDF file.'
      if ('target' in match) add(file, keyOf(byId.get(match.target.id)!))
      else {
        file.error ??= match.reason
        add(file)
      }
    } else if (aid) {
      const folder = decks.filter(
        (deck) => path.posix.dirname(deck.file.path) === path.posix.dirname(name),
      )
      const match = matchingAidSpec(aid.references, fileLesson(name), folder, aid.ids)
      add(file, match?.unit)
    } else if (file.error || kind || file.declared || listUnknown) {
      add(file)
    }
  }

  function unitsFor(destinations: UploadChoices['destinations']) {
    const pairs: [string, string][] = []
    // Check and save a reused number with the upload that claims its previous plan by name.
    // Keep other units independent so a large ZIP still fits in memory.
    for (const keys of [...touching.values(), ...incomingNumbers.values()]) {
      for (const key of keys.slice(1)) pairs.push([key, keys[0]])
    }
    for (const [key, unit] of units) {
      for (const file of unit.files) {
        const choice = file.deck && destinations[file.id]
        const plan = choice && byId.get(choice.plan)
        if (!plan) continue
        pairs.push([key, keyOf(plan)])
      }
    }
    return mergeUnits(units, labels, pairs)
  }

  return { units: unitsFor({}), unitsFor }
}

function mergeUnits(
  units: ReadonlyMap<string, IndexedUnit>,
  labels: ReadonlyMap<string, string>,
  pairs: [string, string][],
) {
  const parents = new Map<string, string>()
  function group(key: string) {
    while (parents.has(key)) key = parents.get(key)!
    return key
  }
  function join(fromKey: string, toKey: string) {
    const from = group(fromKey)
    const to = group(toKey)
    if (from !== to) parents.set(from, to)
  }
  for (const [from, to] of pairs) join(from, to)
  if (!parents.size) return [...units.values()]
  // Keep related plans and their chosen presentations in the same check and transaction.
  const grouped = new Map<string, IndexedUnit>()
  for (const [key, unit] of units) {
    const target = group(key)
    const combined = grouped.get(target)
    if (!combined)
      grouped.set(target, { label: labels.get(target) ?? unit.label, files: [...unit.files] })
    else {
      const present = new Set(combined.files)
      combined.files.push(...unit.files.filter((file) => !present.has(file)))
    }
  }
  return [...grouped.values()]
}
