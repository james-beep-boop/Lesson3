import { expect, it } from 'vitest'

import type { IndexedFile } from '../../src/ingest/aresUpload/indexFile'
import type { PlanDestination } from '../../src/ingest/aresUpload/types'
import { groupIntoUnits } from '../../src/ingest/aresUpload/unitGrouping'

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
