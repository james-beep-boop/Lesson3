import { expect, it } from 'vitest'

import type { IndexedFile } from '../../src/ingest/aresUpload/indexFile'
import type { PlanDestination } from '../../src/ingest/aresUpload/types'
import { groupIntoUnits } from '../../src/ingest/aresUpload/unitGrouping'
import type { AresDocument } from '../../src/ingest/documentIdentity'

function plan(id: number, title: string, substrandId: string): PlanDestination {
  return {
    id,
    official: null,
    subjectGrade: 1,
    subject: 'Biology',
    grade: 10,
    title,
    substrandId,
    prefix: '',
    outputDir: '',
    lessons: [{ number: 1, title }],
  }
}

function file(id: string, path: string, kind: string, details?: Partial<IndexedFile>): IndexedFile {
  return { id, file: path, path, kind, set: 'folder', hash: '', warnings: [], ...details }
}

it('groups a presentation by its lesson and keeps its sidecar with it when choosing another plan', () => {
  const incoming = plan(-1, 'Cells', '1.1')
  const saved = plan(2, 'Tissues', '1.2')
  const files = [
    file('1', 'cells/plan.json', 'lesson-plan', { plan: incoming }),
    file('2', 'presentations/L01.spec.json', 'lesson-deck', {
      deck: {
        match: { lesson_title_short: 'Tissues', unit_map_titles: ['Tissues'] },
        titles: { own: 'tissues', slides: new Set() },
        art: new Set(),
      },
    }),
    file('3', 'presentations/L01.ids.json', 'presentation-ids'),
  ]
  const { units, unitsFor } = groupIntoUnits(files, [saved])

  expect(units.map(({ label, files }) => [label, files.map(({ id }) => id)])).toEqual([
    ['Cells', ['1']],
    ['Tissues', ['2', '3']],
  ])
  expect(unitsFor({ '2': { plan: incoming.id, lesson: 1 } })).toEqual([{ label: 'Cells', files }])
})

it('groups a file with ARES IDs by its unit ID, whatever its name and folder say', () => {
  const cells = { ...plan(1, 'Cells', '1.1'), unitId: 'ARES-U-TEST0001', prefix: 'Biology_Cells' }
  const tissues = {
    ...plan(2, 'Tissues', '1.2'),
    unitId: 'ARES-U-TEST0002',
    prefix: 'Biology_Tissues',
  }
  const quickCheck = (
    id: string,
    name: string,
    unitId: string,
    documentId: string,
    lessonId = 'ARES-L-TEST0001',
  ) =>
    file(id, name, 'supporting-file', {
      hash: id,
      identity: {
        documentId,
        kind: 'QuickCheck',
        unitId,
        lessonId,
        mimeType: 'application/pdf',
      } satisfies AresDocument,
    })
  const files = [
    file('1', 'cells/plan.json', 'lesson-plan', { plan: cells }),
    // The lesson plan of one unit has the ID of a Quick Check in the other.
    file('2', 'tissues/plan.json', 'lesson-plan', {
      plan: tissues,
      claimedIds: ['ARES-D-TEST0004'],
    }),
    quickCheck('7', 'c.pdf', cells.unitId, 'ARES-D-TEST0004', 'ARES-L-TEST0003'),
    quickCheck('3', 'tissues/Biology_Tissues_L1_QuickCheck.pdf', cells.unitId, 'ARES-D-TEST0001'),
    quickCheck('4', 'cells/renamed.pdf', tissues.unitId, 'ARES-D-TEST0002'),
    // The same ID in two units: neither is imported, though each unit is checked on its own.
    quickCheck('5', 'a.pdf', cells.unitId, 'ARES-D-TEST0003', 'ARES-L-TEST0002'),
    quickCheck('6', 'b.pdf', tissues.unitId, 'ARES-D-TEST0003', 'ARES-L-TEST0002'),
  ]
  const { units } = groupIntoUnits(files, [])

  expect(units.map(({ label, files }) => [label, files.map(({ id }) => id)])).toEqual([
    ['ARES-U-TEST0001 (Cells)', ['1', '7', '3', '5']],
    ['ARES-U-TEST0002 (Tissues)', ['2', '4', '6']],
  ])
  expect(
    units.flatMap(({ files }) => files.flatMap((f) => (f.documentConflict ? [f.id] : []))),
  ).toEqual(['7', '5', '6'])
})
