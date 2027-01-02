import { confirmationRequired } from '../../src/ingest/releaseDecision'
import { planCheckToken } from '../helpers/planIngest'
import { expect, it } from 'vitest'
import type { PayloadRequest } from 'payload'
import fixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { checkPlanUpload, validatePlanContent, type IngestReq } from '../../src/ingest'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint'
import { indexAresFiles } from '../../src/ingest/aresUpload/folder'

const unitId = 'ARES-U-00009101'
const lessonId = 'ARES-L-00009101'
const raw = (number: string, name: string, id?: string) => ({
  ...fixture,
  schemaVersion: id ? '1.2.0' : '1.0.0',
  META: { ...fixture.META, substrand_id: number, substrand_name: name, ...(id && { unitId: id }) },
  UNIT: null,
  FINAL_EXPLANATION: null,
  SUMMARY_TABLE: null,
  LESSONS: [
    {
      ...fixture.LESSONS[0],
      ...(id && { lessonId: id === unitId ? lessonId : id.replace('ARES-U-', 'ARES-L-') }),
    },
  ],
})
const item = (name: string, data: ReturnType<typeof raw>) => ({ name, extract: () => data })

function request(bound = false) {
  const makeVersion = (id: number, number: string) => {
    const data = validatePlanContent(raw(number, 'Pressure', bound ? unitId : undefined))
    return {
      ...data,
      id,
      semver: `${id}.0.0`,
      lessonPlan: 7,
      releaseFingerprint: releaseFingerprint(data),
    }
  }
  const versions = bound ? [makeVersion(1, '1.1'), makeVersion(2, '1.2')] : [makeVersion(1, '1.1')]
  const plan = {
    id: 7,
    subjectGrade: 9,
    officialVersion: versions.at(-1)!.id,
    ...(bound ? { aresUnitId: unitId, aresLessons: [{ lessonId }] } : {}),
  }
  type Filters = {
    id?: { in?: number[] }
    officialVersion?: unknown
    subjectGrade?: unknown
    or?: { aresUnitId?: { equals: string } }[]
    and?: { 'meta.substrand_id'?: { contains: string } }[]
  }
  const find = async ({ collection, where }: { collection: string; where: Filters }) => {
    switch (collection) {
      case 'subjects':
        return { docs: [{ id: 4 }] }
      case 'subject-grades':
        return { docs: [{ id: 9 }] }
      case 'lesson-plans':
        if (where.id || where.officialVersion) return { docs: [plan] }
        if (where.subjectGrade) return { docs: bound ? [] : [plan] }
        return { docs: bound && where.or?.[0].aresUnitId?.equals === unitId ? [plan] : [] }
      case 'lesson-bundle-versions': {
        const historicalNumber = where.and?.[1]?.['meta.substrand_id']?.contains
        if (historicalNumber)
          return {
            docs: versions.filter(
              ({ meta }) => (meta as { substrand_id: string }).substrand_id === historicalNumber,
            ),
          }
        const ids = where.id?.in
        return { docs: Array.isArray(ids) ? versions.filter((v) => ids.includes(v.id)) : versions }
      }
      default:
        return { docs: [] }
    }
  }
  const db = { drizzle: { execute: async () => ({ rows: [] }) } }
  return { payload: { db, find, findByID: async () => plan } } as unknown as IngestReq
}

const intro = (id = 'ARES-U-00009102') =>
  item('intro.json', raw('1.1', 'Introduction to Physics', id))
const move = item('pressure.json', raw('1.2', 'Pressure', unitId))

it('leaves a bound plan’s old number free for a new identified plan', async () => {
  const checked = await checkPlanUpload(request(true), [intro()])
  expect(checked.base.rejected).toEqual([])
  expect(checked.prepared).toMatchObject([{ name: 'intro.json', existingPlanId: null }])
})

it('previews a new plan and the name match that frees its number', async () => {
  const { base, prepared, official } = await checkPlanUpload(request(), [intro(), move])
  expect(base.rejected).toEqual([])
  expect(prepared).toMatchObject([
    { name: 'intro.json', existingPlanId: null, requires: ['pressure.json'] },
    { name: 'pressure.json', existingPlanId: 7 },
  ])
  expect(official).toMatchObject([{ plan: 7, willMove: true, decision: 'new' }])
})

it('preserves the historical number match for a legacy file alongside a refused R2 file', async () => {
  const legacy = item('legacy.json', raw('1.1', 'Pressure'))
  const { base, prepared } = await checkPlanUpload(request(), [intro(), legacy])
  expect(prepared).toMatchObject([{ name: 'legacy.json', existingPlanId: 7 }])
  expect(base.rejected).toMatchObject([
    { file: 'intro.json', error: expect.stringContaining('has a different name') },
  ])
})

it.each([
  { reason: 'missing', claims: [] },
  { reason: 'duplicated', claims: [move, { ...move, name: 'copy.json' }] },
])(
  'keeps a number occupied when the file that could bind its current plan is $reason',
  async ({ claims }) => {
    const { base, prepared } = await checkPlanUpload(request(), [intro(), ...claims])
    expect(prepared).toEqual([])
    expect(base.rejected).toContainEqual({
      file: 'intro.json',
      error:
        'The saved plan at sub-strand 1.1 has a different name. Check which plan belongs to this ARES unit ID before uploading again.',
    })
  },
)

it('asks for confirmation again if the new unit ID changes after checking a renumber', async () => {
  const req = request()
  const checked = await checkPlanUpload(req, [intro(), move])
  const token = planCheckToken(checked)
  const changed = await checkPlanUpload(req, [move, intro('ARES-U-00009103')])
  expect(confirmationRequired(checked.official)).toBe(true)
  expect(planCheckToken(changed)).not.toBe(token)
})

it('groups the plans that reuse a number in a large ZIP or folder and leaves other units independent', async () => {
  const files = new Map([
    ['a-intro.json', intro().extract()],
    ['z-pressure.json', move.extract()],
    ['other.json', raw('4.1', 'Other topic', 'ARES-U-00009109')],
  ])
  const index = await indexAresFiles(request() as PayloadRequest, {
    set: 'test',
    names: [...files.keys()],
    read: async (name) => Buffer.from(JSON.stringify(await files.get(name))),
  })
  const groups = index.units.map(({ files }) => files.map(({ path }) => path).sort())
  expect(groups).toEqual([['a-intro.json', 'z-pressure.json'], ['other.json']])
})
