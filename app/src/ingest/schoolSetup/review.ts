import type { PayloadRequest } from 'payload'

import { canonicalJson } from '../../lib/canonicalJson'
import { pushTo } from '../../lib/pushTo'
import { checkAresUpload } from '../aresUpload/check'
import { notKept } from '../aresUpload/documentsById'
import { recogniseFile } from '../aresUpload/registry'
import { notKeptLines, placementCounts } from '../aresUpload/reviewGroups'
import type {
  PictureUse,
  PlanDestination,
  ReplacedDocument,
  SetupUploadCheck,
  UploadChoices,
  UploadInput,
  UploadRow,
} from '../aresUpload/types'
import {
  claimedDocumentIds,
  documentConflicts,
  planDocumentConflicts,
  planDocumentIds,
  type AresDocument,
  type PlanDocumentClaim,
} from '../documentIdentity'
import { sha256 } from '../lessonManifest'
import { installedMaterials } from './installed'
import {
  INSTALLED,
  legacyUnit,
  materialKey,
  missingPresentations,
  newestMaterials,
  withoutRetired,
  type Material,
  type MaterialKind,
} from './plan'
import { inspectSetupSource, type SetupSource } from './sources'

const choices: UploadChoices = {
  destinations: {},
  replace: [],
  replaceAll: true,
  planUpdate: 'replace',
}
const keepable = new Set(['new', 'replace', 'unchanged'])
type Batch = Awaited<ReturnType<typeof checkAresUpload>>
type SourceBatch = Awaited<ReturnType<typeof inspectSetupSource>> & {
  plans: UploadInput[]
  other: UploadInput[]
  items: Material[]
  contents: MaterialKind[]
  issues: Map<string, string>
  notKept: UploadRow[]
  art: Map<string, PictureUse[]>
}
function addArt(usesByName: Map<string, PictureUse[]>, use: PictureUse, artIds: Set<string>) {
  for (const id of artIds) {
    const uses = usesByName.get(id) ?? []
    if (!uses.some(({ plan, lesson }) => plan.id === use.plan.id && lesson === use.lesson))
      usesByName.set(id, [...uses, use])
  }
}

const materialKinds: Record<string, MaterialKind> = {
  'lesson-plan': 'plan',
  'lesson-deck': 'deck',
  'deck-spec': 'deck',
  'deck-art': 'picture',
  'supporting-file': 'document',
}

function counts(kinds: MaterialKind[]) {
  const result = { plan: 0, deck: 0, picture: 0, document: 0 }
  for (const kind of kinds) result[kind]++
  return result
}

function linkLegacyPlans(plans: PlanDestination[]) {
  const byLegacyKey = new Map<string, Set<string>>()
  for (const plan of plans) {
    if (!plan.unitId) continue
    const key = legacyUnit(plan)
    const ids = byLegacyKey.get(key) ?? new Set()
    ids.add(plan.unitId)
    byLegacyKey.set(key, ids)
  }
  for (const plan of plans) {
    if (plan.id > 0 || plan.unitId) continue
    const ids = byLegacyKey.get(legacyUnit(plan))
    if (ids?.size === 1) plan.setupUnitId = [...ids][0]
  }
}

function projectedPlans(
  installed: PlanDestination[],
  winners: Iterable<Material>,
  moving: Set<string>,
) {
  const plans = new Map(installed.map((plan) => [plan.id, plan]))
  for (const {
    row,
    match: { plan },
  } of winners) {
    if (row && moving.has(row)) plans.set(plan.id, plan)
  }
  return [...plans.values()]
}

function projectLesson(plan: PlanDestination, lesson: number, projected: PlanDestination) {
  const id = plan.lessonIds?.[lesson - 1]
  if (id) {
    const index = projected.lessonIds?.indexOf(id) ?? -1
    return index < 0 ? null : index + 1
  }
  if (projected.previousNumbers) {
    return (
      projected.lessons.find(({ number }) => projected.previousNumbers?.[number] === lesson)
        ?.number ?? null
    )
  }
  return projected.lessons.some(({ number }) => number === lesson) ? lesson : null
}

const aresDocument = ({ identity }: UploadInput): AresDocument | undefined =>
  identity && !('problem' in identity) ? identity : undefined

export async function reviewTeachingMaterials(
  req: PayloadRequest,
  sources: SetupSource[],
  selected?: string[],
) {
  const enabled = (id: string) => !selected || selected.includes(id)
  const stock = await installedMaterials(req)
  const batches: SourceBatch[] = []
  const planClaims: PlanDocumentClaim<UploadInput>[] = []
  let nextId = 0
  for (const source of sources) {
    const inspection = await inspectSetupSource(source)
    const contents: MaterialKind[] = []
    const plans: UploadInput[] = []
    const other: UploadInput[] = []
    if (inspection.upload) {
      for (const file of inspection.upload.inputs) {
        file.id = String(++nextId)
        file.set = source.id
        if (inspection.dating.guessed) file.setupFileDate = inspection.dating.date ?? undefined
        const kind = (await recogniseFile(file)).match?.kind
        const material = kind && materialKinds[kind]
        const identity = aresDocument(file)
        if (material && !(identity && notKept(identity))) contents.push(material)
        if (enabled(source.id) && kind === 'lesson-plan' && !file.error && !file.refusedSet)
          for (const claim of planDocumentIds(file.json))
            planClaims.push({ ...claim, item: file, file: file.file })
        if (kind === 'lesson-plan' || file.declared === 'lesson-plan') plans.push(file)
        else other.push(file)
      }
    }
    batches.push({
      ...inspection,
      plans,
      other,
      contents,
      items: [] as Material[],
      issues: new Map<string, string>(),
      notKept: [] as UploadRow[],
      art: new Map<string, PictureUse[]>(),
    })
  }
  // The files of each ZIP are compared in its own check. One ID can also differ between ZIPs.
  for (const [file, reason] of planDocumentConflicts(planClaims)) file.documentConflict = reason
  const documents = batches
    .filter(({ source }) => enabled(source.id))
    .flatMap(({ other }) =>
      other.flatMap((file) => {
        const identity = aresDocument(file)
        const hash = file.document?.hash ?? sha256(file.bytes)
        return identity ? [{ file, id: file.id, identity, hash }] : []
      }),
    )
  const claimed = batches
    .filter(({ source }) => enabled(source.id))
    .flatMap(({ plans, other }) =>
      [...plans, ...other].flatMap(({ json }) => claimedDocumentIds(json)),
    )
  const conflicts = documentConflicts(documents, new Set(claimed), true)
  for (const { file, id } of documents) file.documentConflict = conflicts.get(id)
  const ordered = [...batches].sort((a, b) =>
    (a.dating?.date ?? '').localeCompare(b.dating?.date ?? ''),
  )
  const planChecks: Batch[] = []
  const moving = new Set<string>()
  const check = async (
    batch: SourceBatch,
    inputs: UploadInput[],
    setup: Omit<SetupUploadCheck, 'matches'>,
    catalogue = false,
  ) => {
    const items: Material[] = []
    const args: SetupUploadCheck = {
      ...setup,
      matches: (row, match) =>
        items.push({ row, match, source: batch.source.id, ...batch.dating! }),
    }
    const digest = batch.upload!.digest
    const scan = () => checkAresUpload(req, inputs, digest, choices, { setup: args })
    let result = await scan()
    if (result.report.missing.length) {
      items.length = 0
      result = await checkAresUpload(
        req,
        inputs,
        digest,
        { ...choices, taxonomy: result.report.missing },
        { setup: args },
      )
    }
    if (catalogue) {
      const valid = new Set<string>()
      for (const row of result.report.rows) {
        if (keepable.has(row.status) && !row.olderRelease) valid.add(row.id)
        else if (
          ['check', 'refused', 'waiting'].includes(row.status) ||
          (row.status === 'unrecognised' && row.detail) ||
          (row.kind === 'supporting-file' && row.olderRelease)
        )
          batch.issues.set(row.id, `${row.file} · ${row.detail ?? row.sentence}`)
      }
      batch.items.push(...items.filter(({ row }) => valid.has(row!)))
      batch.notKept.push(...result.report.rows.filter((row) => row.notKept))
    }
    return result
  }

  for (const batch of ordered) {
    if (!batch.plans.length) continue
    const result = await check(batch, batch.plans, {}, true)
    for (const { id, status, planUpdate } of result.report.rows) {
      const plan = batch.items.find(({ row }) => row === id)?.match.plan
      if (
        plan &&
        (plan.id < 0 || planUpdate || result.ctx.plans.some(({ from }) => from === id)) &&
        status !== 'unchanged'
      )
        moving.add(id)
    }
    if (enabled(batch.source.id)) planChecks.push(result)
  }
  linkLegacyPlans(ordered.flatMap(({ items }) => items.map(({ match }) => match.plan)))
  const planWinners = newestMaterials([
    ...stock.materials.filter(({ match, source }) => match.kind === 'plan' && enabled(source)),
    ...ordered.filter(({ source }) => enabled(source.id)).flatMap(({ items }) => items),
  ])
  const destinations = projectedPlans(stock.plans, planWinners.values(), moving)
  const destinationsById = new Map(destinations.map((plan) => [plan.id, plan]))
  const project = ({ plan, lesson }: { plan: PlanDestination; lesson?: number | null }) => {
    const target = destinationsById.get(plan.id)
    if (!target) return null
    const number = lesson == null ? null : projectLesson(plan, lesson, target)
    return lesson != null && number == null ? null : { plan: target, lesson: number }
  }

  const stockItems = stock.materials.flatMap((item) => {
    const place = project(item.match)
    return place ? [{ ...item, match: { ...item.match, ...place } }] : []
  })
  const deckUses = new Map<string, PictureUse[]>()
  const arts = new Map<string, { use: PictureUse; artIds: Set<string> }>()
  for (const art of stock.arts) {
    const place = project(art)
    if (place?.lesson)
      arts.set(materialKey({ kind: 'deck', ...place }), {
        use: { ...place, lesson: place.lesson, waiting: art.waiting },
        artIds: art.artIds,
      })
  }
  for (const batch of ordered) {
    if (!batch.other.length) continue
    await check(
      batch,
      batch.other.filter((file) => !file.picture),
      {
        plans: destinations,
        deckUses: (id, plan, lesson, artIds, waiting) => {
          const use = { plan, lesson, waiting }
          arts.set(id, { use, artIds })
          addArt(batch.art, use, artIds)
        },
      },
      true,
    )
  }
  const deckWinners = newestMaterials([
    ...stockItems.filter(({ match, source }) => match.kind === 'deck' && enabled(source)),
    ...ordered
      .filter(({ source }) => enabled(source.id))
      .flatMap(({ items }) => items.filter(({ match }) => match.kind === 'deck')),
  ])
  for (const [key, winner] of deckWinners) {
    const art = arts.get(winner.row ?? key)
    if (art) addArt(deckUses, art.use, art.artIds)
  }
  // A local spec narrows the picture to its own lessons, even when another ZIP wins that spec.
  function pictureUses(batch: SourceBatch) {
    const uses = new Map(deckUses)
    for (const [id, placements] of batch.art) {
      const keys = new Set(
        placements.map(({ plan, lesson }) => materialKey({ kind: 'deck', plan, lesson })),
      )
      const matching = (deckUses.get(id) ?? []).filter(({ plan, lesson }) =>
        keys.has(materialKey({ kind: 'deck', plan, lesson })),
      )
      uses.set(id, matching)
    }
    return uses
  }

  for (const batch of ordered) {
    if (!batch.other.some(({ picture }) => picture)) continue
    await check(
      batch,
      batch.other.filter(({ picture }) => picture),
      {
        plans: destinations,
        pictureUses: pictureUses(batch),
        ambiguousPicture: (id) => !batch.art.has(id) && (deckUses.get(id)?.length ?? 0) > 1,
      },
      true,
    )
  }

  const winners = withoutRetired(
    newestMaterials([
      ...stockItems.filter(({ source }) => enabled(source)),
      ...ordered.filter(({ source }) => enabled(source.id)).flatMap(({ items }) => items),
    ]),
  )
  const selectedRows = new Set([...winners.values()].flatMap(({ row }) => (row ? [row] : [])))
  const checks = [...planChecks]
  /** The stored documents without an ID that each chosen file replaces, by its row. */
  const legacyMoves = new Map<string, string[]>()
  for (const batch of ordered) {
    if (!enabled(batch.source.id) || !batch.other.length) continue
    const lostSpecs = new Set(
      batch.items
        .filter(({ match, row }) => match.kind === 'deck' && row && !selectedRows.has(row))
        .map(({ row }) => row),
    )
    const replaceDocuments = new Map<string, ReplacedDocument[]>()
    for (const { item, id, title } of stock.attachments) {
      if (item.match.kind !== 'document') continue
      const place = project(item.match)
      const winner = place && winners.get(materialKey({ ...item.match, ...place }))
      if (!winner || winner.source !== batch.source.id || !winner.row) continue
      // The import of a document with an ID moves the older copies itself, in its own transaction.
      if (winner.match.documentId) continue
      pushTo(replaceDocuments, winner.row, { id, title })
      pushTo(legacyMoves, winner.row, title)
    }
    const result = await check(
      batch,
      batch.other.filter(({ id }) => !lostSpecs.has(id)),
      {
        plans: destinations,
        pictureUses: pictureUses(batch),
        ambiguousPicture: (id) => !batch.art.has(id) && (deckUses.get(id)?.length ?? 0) > 1,
        keepPicture: (id, match) => winners.get(materialKey(match))?.row === id,
        replaceDocuments,
      },
    )
    for (const row of result.report.rows) {
      if (row.requires?.some((id) => !selectedRows.has(id))) continue
      if (row.kind === 'teacher-aids' && row.status === 'new') selectedRows.add(row.id)
    }
    checks.push(result)
  }
  const rows = checks.flatMap(({ report }) => report.rows)
  for (const row of rows) {
    if (
      (row.status !== 'new' && row.status !== 'replace') ||
      row.requires?.some((id) => !selectedRows.has(id))
    )
      selectedRows.delete(row.id)
  }
  const grouped = new Map<
    string,
    { source: string; kind: MaterialKind; date: string | null; guessed?: boolean; count: number }
  >()
  for (const {
    source,
    match: { kind },
    date,
    guessed,
  } of winners.values()) {
    const key = JSON.stringify([source, kind, date, guessed])
    const group = grouped.get(key) ?? { source, kind, date, guessed, count: 0 }
    group.count++
    grouped.set(key, group)
  }
  const summary = {
    systemJunkSkipped: batches.reduce(
      (total, batch) => total + (batch.upload?.systemJunkSkipped ?? 0),
      0,
    ),
    sources: [
      {
        id: INSTALLED,
        label: 'Already on this server',
        date: null,
        guessed: false,
        error: undefined,
        counts: counts(stock.materials.map(({ match }) => match.kind)),
        subjects: [...new Set(stock.plans.map(({ subject }) => subject))].sort(),
        issues: [] as string[],
        notKept: [] as string[],
      },
      ...batches.map(({ source, dating, error, items, contents, issues, notKept }) => ({
        id: source.id,
        label: source.label,
        date: dating?.date ?? null,
        guessed: Boolean(dating?.guessed),
        error,
        counts: counts(contents),
        subjects: [...new Set(items.map(({ match }) => match.plan.subject))].sort(),
        issues: [...issues.values()],
        notKept: notKeptLines(notKept),
      })),
    ],
    groups: [...grouped.values()],
    placed: placementCounts(rows),
    // Every stored document that "Use these" moves to Recently deleted, under the file replacing it.
    replaced: rows.flatMap(({ id, sentence, moves = [] }) => {
      const titles = [...moves, ...(legacyMoves.get(id) ?? [])]
      return selectedRows.has(id) && titles.length ? [{ sentence, titles }] : []
    }),
    missing: missingPresentations([
      ...[...winners.values()].filter(({ match }) => match.kind === 'plan'),
      ...stockItems.filter(({ match }) => match.kind === 'deck'),
      ...batches.flatMap(({ items }) => items.filter(({ match }) => match.kind === 'deck')),
    ]),
    requiresPassword:
      rows.some((row) => row.status === 'replace' && selectedRows.has(row.id)) ||
      stock.attachments.some(({ item }) => {
        if (item.match.kind !== 'document') return false
        const place = project(item.match)
        const winner = place && winners.get(materialKey({ ...item.match, ...place }))
        return Boolean(winner && winner.row && selectedRows.has(winner.row))
      }),
    total: [...winners.values()].filter(
      ({ match }) => match.kind === 'plan' || match.kind === 'deck',
    ).length,
  }
  const report = {
    rows,
    plans: [],
    missing: checks.flatMap(({ report }) => report.missing),
    taxonomyDecided: true,
    checkToken: sha256(
      canonicalJson([
        summary,
        [...selectedRows],
        checks.map(({ report }) => report.checkToken),
        batches.map(({ source, upload }) => [source.id, source.snapshot, upload?.digest]),
      ]),
    ),
  }
  const ctx = {
    req,
    choices,
    rows: new Map(),
    plans: destinations,
    missing: report.missing,
    refusedSets: new Map(),
    signatures: [],
    claimedIds: new Set<string>(),
    missingDestination: false,
    locks: {
      grades: checks.flatMap(({ ctx }) => ctx.locks.grades),
      plans: checks.flatMap(({ ctx }) => ctx.locks.plans),
      decks: checks.flatMap(({ ctx }) => ctx.locks.decks),
    },
    write: checks.flatMap(({ ctx }) => ctx.write),
  }
  return { ctx, report, selectedRows, summary }
}

export type TeachingMaterialsReview = Awaited<ReturnType<typeof reviewTeachingMaterials>>['summary']
