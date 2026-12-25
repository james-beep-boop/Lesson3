import { beforeEach, expect, it, vi } from 'vitest'
const mock = vi.hoisted(() => ({
  read: vi.fn(),
  find: vi.fn(),
  findByID: vi.fn(),
  hasDraft: vi.fn(),
}))
// The real `findReadableVersionChoices`, so the assertion below checks the query it actually sends.
vi.mock('@/lib/readBundle', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/readBundle')>()),
  findReadableVersion: mock.read,
}))
vi.mock('@/lib/editRecovery/kernel', () => ({ hasUnsavedWork: mock.hasDraft }))
vi.mock('@/lib/systemFlags', () => ({ systemFlagsForRender: async () => ({}) }))
vi.mock('@/components/LessonControls', () => ({ default: () => null }))
import Controls from '@/components/LessonControls/server'
import { lessonEditableContentFields } from '@/fields/lessonContent'
import { draftBaseReadContext } from '@/lib/versionReadAccess'

const payload = {
  find: (args: { collection: string }) =>
    args.collection === 'favorites' ? Promise.resolve({ docs: [] }) : mock.find(args),
  findByID: mock.findByID,
  collections: {
    'lesson-bundle-versions': { config: { fields: lessonEditableContentFields } },
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  mock.hasDraft.mockResolvedValue(false)
  mock.read.mockResolvedValue({ lessonPlan: 7, subjectGrade: 5 })
  mock.find.mockResolvedValue({ docs: [{ id: 1, semver: '1.0.0' }] })
  // The plan's round, for "Based on an older plan" (issue 770).
  mock.findByID.mockResolvedValue({ id: 7, round: 1 })
})
it('only reads version numbers for someone who can combine', async () => {
  const user = { id: 1, roles: ['siteAdmin'] }
  await Controls({ payload, id: 1, user } as never)
  expect(mock.find).toHaveBeenCalledWith(
    expect.objectContaining({
      select: { semver: true, round: true, replacedAt: true, createdAt: true },
      overrideAccess: false,
      user,
      depth: 0,
    }),
  )
})
it('does not list other versions for a Teacher without editing access', async () => {
  await Controls({
    payload,
    id: 1,
    user: { id: 1, roles: [], assignments: [] },
  } as never)
  expect(mock.find).not.toHaveBeenCalled()
})

it('optional suggestion failure preserves the normal controls', async () => {
  mock.hasDraft.mockResolvedValue(true)
  mock.read.mockResolvedValue({ id: 1, lessonPlan: 7, subjectGrade: 5, semver: '1.0.0' })
  mock.find
    .mockResolvedValueOnce({ docs: [{ id: 1, semver: '1.0.0' }] })
    .mockRejectedValueOnce(new Error('suggestion unavailable'))
  const controls = await Controls({
    payload,
    id: 1,
    user: { id: 1, roles: ['siteAdmin'] },
  } as never)
  expect(controls.props.draftCombineSuggestion).toBeNull()
  expect(controls.props.hasDraft).toBe(true)
})
// Issue 770: the history is a system read, so a replaced shared ancestor still links the draft to
// the new Official; only versions the caller may read are suggested (draftCombineSuggestion.spec).
it('queries a common-history suggestion with a system read and same-plan filter', async () => {
  mock.hasDraft.mockResolvedValue(true)
  mock.read.mockResolvedValue({ id: 1, lessonPlan: 7, subjectGrade: 5, semver: '1.0.0' })
  mock.find.mockResolvedValueOnce({ docs: [] }).mockResolvedValueOnce({
    docs: [
      { id: 1, semver: '1.0.0' },
      { id: 2, semver: '1.0.2', lineage: [1] },
    ],
  })
  const user = { id: 1, roles: ['siteAdmin'] }
  const controls = await Controls({
    payload,
    id: 1,
    user,
  } as never)
  expect(mock.find).toHaveBeenLastCalledWith(
    expect.objectContaining({
      where: { lessonPlan: { equals: 7 } },
      select: {
        round: true,
        semver: true,
        lineage: true,
        author: true,
        mergedFrom: true,
        replacedAt: true,
      },
      overrideAccess: true,
    }),
  )
  expect(controls.props.draftCombineSuggestion).toEqual({
    id: 2,
    semver: '1.0.2',
    kind: 'descendant',
  })
})

// Issue 770, review of #795, R1: the editor view reads its own version as the draft's base (a
// replaced Official a teacher holds typed work on), and only that version; the lists stay plain.
it('reads the version it shows as the editor view, and nothing else', async () => {
  const user = { id: 1, roles: [], assignments: [{ subjectGrade: 5, role: 'editor' }] }
  await Controls({ payload, id: 9, user } as never)
  expect(mock.read).toHaveBeenCalledWith(
    payload,
    expect.objectContaining({ id: 9, context: draftBaseReadContext(9) }),
  )
  for (const [args] of mock.find.mock.calls) expect(args).not.toHaveProperty('context')

  vi.clearAllMocks()
  mock.findByID.mockResolvedValue(null)
  await Controls({ payload, id: 9, user, versionCollection: 'deck-versions' } as never)
  expect(mock.findByID).toHaveBeenCalledWith(
    expect.objectContaining({
      collection: 'deck-versions',
      id: 9,
      overrideAccess: false,
      context: draftBaseReadContext(9),
    }),
  )
})

it('uses the lesson form labels for draft warnings', async () => {
  const controls = await Controls({
    payload,
    id: 1,
    user: { id: 1, roles: ['siteAdmin'] },
  } as never)
  expect(controls.props.draftFieldLabels).toMatchObject({
    'lessons.duration': 'Duration',
    'finalExplanation.sections.exemplar': 'Exemplar (answer key)',
  })
})
