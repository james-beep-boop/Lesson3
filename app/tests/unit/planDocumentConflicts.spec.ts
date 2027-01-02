import type { PayloadRequest } from 'payload'
import { expect, it } from 'vitest'

import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { indexAresFiles } from '../../src/ingest/aresUpload/folder'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import type { SetupSource } from '../../src/ingest/schoolSetup/sources'
import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'

const req = {
  user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
  payload: {
    find: async () => ({ docs: [] }),
    db: { drizzle: { execute: async () => ({ rows: [] }) } },
    secret: 'plan-document-conflicts',
  },
} as unknown as PayloadRequest
const documentId = 'ARES-D-TEST0001'

function plan(unit: number, documents: Record<string, string>) {
  return {
    ...sample,
    META: {
      ...sample.META,
      unitId: `ARES-U-TEST000${unit}`,
      substrand_id: `1.${unit}`,
      substrand_name: `Unit ${unit}`,
      documents,
    },
    LESSONS: sample.LESSONS.map((lesson, index) => ({
      ...lesson,
      lessonId: `ARES-L-TEST0${unit}${String(index).padStart(2, '0')}`,
    })),
  }
}

const first = plan(1, { LessonSequence: documentId })
const second = plan(2, { LessonSequence: documentId })
const otherKind = { LessonSequence: 'ARES-D-TEST0003', SummaryTable: documentId }
const third = plan(3, otherKind)
const free = plan(4, { LessonSequence: 'ARES-D-TEST0004' })

it('refuses every clashing plan before checking units separately', async () => {
  const files = {
    'first/plan.json': first,
    'second/plan.json': second,
    'third/plan.json': third,
    'free/plan.json': free,
  }
  const index = await indexAresFiles(req, {
    set: 'upload',
    names: Object.keys(files),
    read: async (name) => Buffer.from(JSON.stringify(files[name as keyof typeof files])),
  })
  expect(index.units).toHaveLength(4)
  const rows = []
  for (const unit of index.units) {
    const { inputs, digest } = await index.readUnit(unit)
    const { report } = await checkAresUpload(req, inputs, digest, {
      destinations: {},
      replace: [],
      replaceAll: false,
    })
    rows.push(...report.rows)
  }
  expect(rows).toMatchObject([
    {
      file: 'first/plan.json',
      status: 'refused',
      detail: expect.stringContaining('second/plan.json'),
    },
    { file: 'free/plan.json', status: 'new' },
    {
      file: 'second/plan.json',
      status: 'refused',
      detail: expect.stringContaining('first/plan.json'),
    },
    {
      file: 'third/plan.json',
      status: 'refused',
      detail: expect.stringContaining('first/plan.json'),
    },
  ])
})

function source(id: string, date: string, ...plans: ReturnType<typeof plan>[]): SetupSource {
  return {
    id,
    label: `${id}.zip`,
    read: async () => ({
      digest: id,
      inputs: plans.map((raw, index) => {
        const path = `plan-${index + 1}.json`
        return {
          id: '',
          path,
          file: `${id}.zip/${path}`,
          set: id,
          bytes: Buffer.from(JSON.stringify(raw)),
          fileDate: date,
          warnings: [],
        }
      }),
    }),
  }
}

it('compares the selected setup ZIPs and still allows a newer copy of the same document', async () => {
  const sources = [
    source('first', '2026-12-01', first, free),
    source('copy', '2026-12-02', first),
    source('other-unit', '2026-12-03', second),
    source('other-kind', '2026-12-04', plan(1, otherKind)),
  ]
  const rows = async (selected?: string[]) => {
    const review = await reviewTeachingMaterials(req, sources, selected)
    return review.report.rows.map(({ id, file, status, detail }) => ({
      file,
      status,
      detail,
      selected: review.selectedRows.has(id),
    }))
  }
  const refused = (file: string, other: string) => ({
    file,
    status: 'refused',
    detail: expect.stringContaining(other),
    selected: false,
  })
  expect(await rows()).toMatchObject([
    refused('first.zip/plan-1.json', 'other-unit.zip/plan-1.json'),
    { file: 'first.zip/plan-2.json', status: 'new', selected: true },
    refused('copy.zip/plan-1.json', 'other-unit.zip/plan-1.json'),
    refused('other-unit.zip/plan-1.json', 'first.zip/plan-1.json'),
    refused('other-kind.zip/plan-1.json', 'first.zip/plan-1.json'),
  ])
  expect(await rows(['first', 'copy', 'other-kind'])).toMatchObject([
    refused('first.zip/plan-1.json', 'other-kind.zip/plan-1.json'),
    { file: 'first.zip/plan-2.json', status: 'new', selected: true },
    refused('copy.zip/plan-1.json', 'other-kind.zip/plan-1.json'),
    refused('other-kind.zip/plan-1.json', 'first.zip/plan-1.json'),
  ])
  expect(await rows(['first', 'copy'])).toMatchObject([
    { file: 'first.zip/plan-1.json', status: 'new', selected: false },
    { file: 'first.zip/plan-2.json', status: 'new', selected: true },
    { file: 'copy.zip/plan-1.json', status: 'new', selected: true },
  ])
})
