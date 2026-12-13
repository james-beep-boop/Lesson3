/**
 * The 2026-10 generator re-pin (upstream 6591146): student/teacher Final Explanation, attribution in every
 * deliverable, Markdown tables, upstream's null-resource wording, and the stored-links resource path.
 * These run the REAL vendored generator and read the resulting DOCX XML — nothing here is mocked.
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'

import { JSDOM } from 'jsdom'
import JSZip from 'jszip'
import mammoth from 'mammoth'
import { describe, expect, it, vi } from 'vitest'

import {
  generateBundleDocx,
  generateFinalExplanationDocx,
  generateLessonSequenceDocx,
  generateTeacherKeyDocx,
  type AresDataObject,
} from '../../src/generator/index'
import { PHASE_VALUES } from '../../src/fields/phases'
import { RESOURCE_PHASE_KEYS } from '../../src/ingest/resourceLinks'
import { rawToBundle } from '../../src/ingest/toBundle'
import { bundleToAresData } from '../../src/generator/adapter'
import type { LessonBundleVersion } from '../../src/payload-types'

const require = createRequire(import.meta.url)
const bridge = require('../../src/generator/vendor/aresResources.js') as {
  DB_PATH: string
  getAllPhaseResources: () => unknown
  takeDiagnostics: () => unknown[]
  buildResourceParagraphs: (r: unknown) => unknown[]
}

const EXEMPLAR = 'EXEMPLAR-ANSWER-THAT-STUDENTS-MUST-NOT-SEE'
const record = (title: string) => ({
  title,
  source: 'ARES',
  content_type: 'video',
  direct_url: `http://ares.local/content/${encodeURIComponent(title)}`,
  search_url: 'http://ares.local/search/similar',
  search_terms: 'terms',
  exact_search_url: 'http://ares.local/search/exact',
  has_transcript: false,
  tier: 0,
})
const FALLBACK = 'http://ares.local/www2/search.php?searchstring=animal+gaseous+exchange&x=1'

/** A complete ARES resourceLinks map; `tag` makes every title unique to this lesson/build. */
function links(tag: string, nulls: { video?: boolean; reading?: boolean } = {}) {
  return Object.fromEntries(
    RESOURCE_PHASE_KEYS.map((k) => [
      k,
      {
        video: nulls.video ? null : record(`${tag}-${k}-video`),
        reading: nulls.reading ? null : { ...record(`${tag}-${k}-reading`), content_type: 'html' },
        fallback_search_url: FALLBACK,
      },
    ]),
  )
}

const lesson = (number: number, title: string, resourceLinks: unknown) => ({
  number,
  title,
  duration: '40 min',
  slo: { purpose: 'P.', knowledge: 'K.', skills: 'S.', attitudes: 'A.', keyInquiry: 'Q?' },
  overview: 'Overview text.',
  framework: PHASE_VALUES.map((phase) => ({
    phase,
    learnerExperience: 'LE.',
    teacherMoves: 'TM.',
    sensemakingStrategy: 'SS.',
    formativeAssessment: 'FA.',
  })),
  teacherReflection: 'TR.',
  summaryTablePrompt: { observed: 'O.', learned: 'L.', explained: 'E.' },
  resourceLinks,
})

const PIPE_TABLE = '| Organ | Function |\n|---|---|\n| Heart | Pumps blood |'

function data(overrides: Partial<AresDataObject> = {}): AresDataObject {
  return {
    META: {
      subject: 'Biology',
      grade: 10,
      substrand_id: '1.1',
      substrand_name: 'Probe',
      titleDoc: 'Probe Lesson Sequence',
      col3Label: 'Sensemaking',
      col5Label: 'Resources',
      outputDir: 'x',
      filePrefix: 'Biology_Probe',
    },
    UNIT: {
      gradeLevel: 'Grade 10',
      subject: 'Biology',
      strand: 'S',
      substrand: 'SS',
      overview: 'U.',
    },
    LESSONS: [lesson(1, 'Lesson one', links('A')), lesson(2, 'Lesson two', links('B'))],
    FINAL_EXPLANATION: {
      subjectLabel: 'Biology',
      instructions: 'Explain your thinking.',
      sections: [
        { title: 'Evidence', prompt: 'What happened?', exemplar: `${EXEMPLAR}\n${PIPE_TABLE}` },
      ],
      rubric: [{ criterion: 'C', excellent: '4', proficient: '3', developing: '2' }],
    },
    SUMMARY_TABLE: {
      subStrand: 'SS',
      drivingQuestion: 'DQ?',
      lessons: [{ number: 1, title: 'Lesson one', observed: 'o', learned: 'l', explained: 'e' }],
    },
    ...overrides,
  }
}

async function parts(buffer: Buffer | null) {
  expect(buffer).not.toBeNull()
  const zip = await JSZip.loadAsync(buffer!)
  return {
    xml: await zip.file('word/document.xml')!.async('string'),
    rels: (await zip.file('word/_rels/document.xml.rels')?.async('string')) ?? '',
  }
}
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1

it('R2 IDs leave the generator input and lesson sequence document content unchanged', async () => {
  const raw = data()
  const legacy = bundleToAresData(rawToBundle({ ...raw }) as LessonBundleVersion)
  const identified = bundleToAresData(
    rawToBundle({
      ...raw,
      META: { ...(raw.META as object), unitId: 'ARES-U-00000606' },
      LESSONS: raw.LESSONS.map((row, index) => ({
        ...(row as object),
        lessonId: `ARES-L-0000060${index + 1}`,
      })),
    }) as LessonBundleVersion,
  )
  expect(identified).toEqual(legacy)
  const [before, after] = await Promise.all([
    generateLessonSequenceDocx(legacy).then(parts),
    generateLessonSequenceDocx(identified).then(parts),
  ])
  // Hyperlink IDs depend on link order (rIdH1…, issue 714). Compare XML and targets with the IDs removed.
  const normalize = ({ xml, rels }: Awaited<ReturnType<typeof parts>>) => ({
    xml: xml.replace(/r:id="[^"]+"/g, 'r:id=""'),
    rels: rels.replace(/ Id="[^"]+"/g, ' Id=""'),
  })
  expect(normalize(after)).toEqual(normalize(before))
})

describe('student document vs teacher key', () => {
  it('the student document carries no exemplar answers and keeps the writing space', async () => {
    const { xml } = await parts(await generateFinalExplanationDocx(data()))
    expect(xml).not.toContain(EXEMPLAR)
    expect(xml).not.toContain('Pumps blood')
    expect(xml).toContain('Student Assessment Document')
    expect(xml).toContain('Student Name')
    expect(xml).toContain('Write your answer here')
    expect(xml).not.toContain('Teacher Key')
  })

  it('the teacher key carries the exemplars and none of the student fields', async () => {
    const { xml } = await parts(await generateTeacherKeyDocx(data()))
    expect(xml).toContain(EXEMPLAR)
    expect(xml).toContain('Teacher Key')
    expect(xml).toContain('do not give to students')
    expect(xml).not.toContain('Student Name')
    expect(xml).not.toContain('Write your answer here')
  })

  it('a Markdown table in the exemplar renders as a table, not as pipe characters', async () => {
    const { xml } = await parts(await generateTeacherKeyDocx(data()))
    expect(xml).toContain('Pumps blood')
    expect(xml).toContain('Organ')
    expect(xml).not.toContain('| Heart |')
    expect(xml).not.toContain('|---|')
    // the exemplar cell holds a NESTED table, so the document has more tables than sections + header
    const plain = await parts(
      await generateTeacherKeyDocx(
        data({
          FINAL_EXPLANATION: {
            subjectLabel: 'Biology',
            instructions: 'x',
            sections: [{ title: 'Evidence', prompt: 'p', exemplar: 'no table here' }],
            rubric: [],
          },
        }),
      ),
    )
    expect(count(xml, '<w:tbl>')).toBeGreaterThan(count(plain.xml, '<w:tbl>'))
  })

  it('produces neither document when the bundle has no final explanation', async () => {
    const out = await generateBundleDocx(data({ FINAL_EXPLANATION: undefined }))
    expect(out.finalExplanation).toBeNull()
    expect(out.teacherKey).toBeNull()
    expect(out.lessonSequence).not.toBeNull()
  })

  it('the full bundle has all six deliverables, in document order', async () => {
    const out = await generateBundleDocx(data())
    expect(Object.keys(out)).toEqual([
      'lessonSequence',
      'finalExplanation',
      'teacherKey',
      'summaryTable',
      'compactTeacherGuide',
      'studentSummaryTable',
    ])
    for (const buf of Object.values(out)) expect(buf).not.toBeNull()
  })
})

describe('a table and a link in the same Final Explanation field', () => {
  // proseLinks used to turn ANY field with a (https://…) into Paragraph[] before upstream's table parser saw
  // it, so the table printed as raw `| a | b |` text. A field that contains a table now stays a plain string.
  const LINK = 'Source (https://example.com/evidence)'
  const withFe = (prompt: string, exemplar = 'E') =>
    data({
      FINAL_EXPLANATION: {
        subjectLabel: 'Biology',
        instructions: 'i',
        sections: [{ title: 'T', prompt, exemplar }],
        rubric: [],
      },
    })

  it.each([
    ['student document', generateFinalExplanationDocx],
    ['teacher key', generateTeacherKeyDocx],
  ] as const)(
    'the table still renders in the %s when the field also holds a link',
    async (_n, fn) => {
      const plain = (await parts(await fn(withFe(`Compare:\n${PIPE_TABLE}`)))).xml
      const linked = (await parts(await fn(withFe(`Compare:\n${PIPE_TABLE}\n${LINK}`)))).xml
      expect(linked).not.toContain('| Heart |')
      expect(linked).not.toContain('|---|')
      expect(linked).toContain('Pumps blood')
      // the same nested-table structure as the link-free field
      expect(count(linked, '<w:tbl>')).toBe(count(plain, '<w:tbl>'))
    },
  )

  it('the address stays VISIBLE in a table field, as text rather than a clickable link', async () => {
    const { xml, rels } = await parts(
      await generateTeacherKeyDocx(withFe(`${PIPE_TABLE}\n${LINK}`)),
    )
    expect(xml).toContain('https://example.com/evidence')
    expect(rels).not.toContain('https://example.com/evidence')
  })

  it('a field with a link and NO table is still hyperlinked, exactly as before', async () => {
    const { xml, rels } = await parts(await generateTeacherKeyDocx(withFe(LINK)))
    expect(xml).toContain('https://example.com/evidence')
    expect(rels).toContain('https://example.com/evidence')
  })

  it('only the field that holds the table is affected: a sibling field keeps its link', async () => {
    const { rels } = await parts(
      await generateTeacherKeyDocx(
        withFe(`${PIPE_TABLE}\n${LINK}`, 'Read (https://example.com/exemplar-link)'),
      ),
    )
    expect(rels).toContain('https://example.com/exemplar-link')
    expect(rels).not.toContain('https://example.com/evidence')
  })

  it('an indented or whitespace-led pipe row still counts as a table (upstream trims each line)', async () => {
    const { xml } = await parts(
      await generateTeacherKeyDocx(
        withFe(
          `Compare:\n   | Organ | Function |\n   |---|---|\n   | Heart | Pumps blood |\n${LINK}`,
        ),
      ),
    )
    expect(xml).not.toContain('| Heart |')
    expect(xml).toContain('Pumps blood')
  })
})

describe('attribution', () => {
  const FOOTER = 'Aligned with KICD objectives'
  const HEADER = 'This work is licensed under a'
  const TEACHERS = 'Designed with, reviewed, and validated by Kenyan teachers.'
  const COPYRIGHT = '© 2026 SeaVuria and ARES Education.'
  const LINKS = [
    ['SeaVuria', 'https://www.seavuria.org/'],
    ['ARES Education', 'https://areseducation.org/'],
    ['CC BY-NC 4.0', 'https://creativecommons.org/licenses/by-nc/4.0/'],
  ]

  it('appears in the body of the lesson plan, assessment documents and filled summary', async () => {
    const out = await generateBundleDocx(data())
    for (const name of [
      'lessonSequence',
      'finalExplanation',
      'teacherKey',
      'summaryTable',
    ] as const) {
      const { xml } = await parts(out[name])
      expect(xml, `${name} carries the attribution block`).toContain('Curriculum Alignment')
      expect(xml, `${name} names the licence`).toContain(HEADER)
      const text = xml.replace(/<[^>]+>/g, '')
      expect(text, `${name} names the creators`).toContain(COPYRIGHT)
      expect(text, `${name} has no old copyright wording`).not.toContain('SeaVuria and ARES.')
      expect(text, `${name} credits Kenyan teachers`).toContain(`Teacher Involvement: ${TEACHERS}`)
      expect(text.indexOf('Teacher Involvement')).toBeGreaterThan(
        text.indexOf('Content &amp; Pedagogy'),
      )
      expect(text.indexOf('Teacher Involvement')).toBeLessThan(
        text.indexOf('Production &amp; Layout'),
      )
      expect(text).toContain('(with AI assistance)')
      expect(text).not.toContain('Claude, Anthropic')
      for (const [, url] of LINKS) expect(text).toContain(url)
    }
  })

  it.each([2, 3])(
    'links each of %i lesson footers and prints the full block once',
    async (total) => {
      const lessons = Array.from({ length: total }, (_, i) =>
        lesson(i + 1, `Lesson ${i + 1}`, links(`L${i + 1}`)),
      )
      const { xml, rels } = await parts(
        await generateLessonSequenceDocx(data({ LESSONS: lessons })),
      )
      const { window } = new JSDOM(xml, { contentType: 'application/xml' })
      try {
        const doc = window.document
        const relationships = new window.DOMParser().parseFromString(rels, 'application/xml')
        const targets = new Map(
          Array.from(relationships.getElementsByTagName('Relationship'), (rel) => [
            rel.getAttribute('Id'),
            rel.getAttribute('Target'),
          ]),
        )
        const footers = Array.from(doc.getElementsByTagName('w:p')).filter((p) =>
          p.textContent?.includes(FOOTER),
        )
        expect(footers).toHaveLength(total)
        expect(count(doc.documentElement.textContent!, COPYRIGHT)).toBe(total + 1)
        expect(count(doc.documentElement.textContent!, HEADER)).toBe(1)
        for (const footer of footers) {
          expect(footer.textContent).toContain(TEACHERS)
          expect(footer.textContent).toContain('(with AI assistance)')
          expect(footer.textContent).not.toMatch(/https?:\/\//)
          const runs = Array.from(footer.children)
          const linked = runs.filter((run) => run.tagName === 'w:hyperlink')
          expect(
            linked.map((link) => [link.textContent, targets.get(link.getAttribute('r:id'))]),
          ).toEqual(LINKS)
          for (const link of linked) {
            const firstMention = runs.find((run) => run.textContent?.includes(link.textContent!))
            expect(firstMention).toBe(link)
          }
        }
      } finally {
        window.close()
      }
    },
  )

  it('uses the FIXED configured copyright year, never the render-time year', async () => {
    const { xml } = await parts(await generateTeacherKeyDocx(data()))
    expect(xml.replace(/<[^>]+>/g, '')).toContain(COPYRIGHT)
    // Stable across wall-clock years: rendering "in 2031" must not change the stamped year. The module
    // caches after first use, so load a FRESH copy to prove the config — not the cache — decides it.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.UTC(2031, 5, 1)))
    try {
      expect(new Date().getFullYear()).toBe(2031)
      const modPath = require.resolve('../../src/generator/vendor/lib/attribution.js')
      delete require.cache[modPath]
      const fresh = require(modPath) as { attribution: () => { year: string } }
      expect(fresh.attribution().year).toBe('2026')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('attribution config path', () => {
  it('the generator points the vendored code at the REAL on-disk config (not a bundler placeholder)', () => {
    // index.ts is already loaded by this file's imports, so the default has been applied.
    const configured = process.env.ATTRIBUTION_YAML
    expect(configured).toBeDefined()
    expect(configured).not.toContain('/ROOT/')
    expect(existsSync(configured!)).toBe(true)
    expect(configured!.endsWith('src/generator/config/attribution.yaml')).toBe(true)
  })
})

describe('resources: stored-links path, null wording, isolation', () => {
  it('the bridge selects the stored-links path: DB_PATH cannot exist, lookups are forbidden', () => {
    expect(existsSync(bridge.DB_PATH)).toBe(false)
    expect(() => bridge.getAllPhaseResources()).toThrow(/no ARES content database/)
    expect(bridge.takeDiagnostics()).toEqual([])
  })

  it('every lesson gets ITS OWN links, in lesson order', async () => {
    const { xml } = await parts(await generateLessonSequenceDocx(data()))
    const a = xml.indexOf('A-predict-video')
    const b = xml.indexOf('B-predict-video')
    expect(a).toBeGreaterThan(-1)
    expect(b).toBeGreaterThan(a)
    // all 5 buckets × 2 slots × 2 lessons reach the document
    for (const tag of ['A', 'B'])
      for (const k of RESOURCE_PHASE_KEYS)
        for (const slot of ['video', 'reading']) expect(xml).toContain(`${tag}-${k}-${slot}`)
  })

  it('concurrent builds never exchange resource links', async () => {
    const [x, y] = await Promise.all([
      generateLessonSequenceDocx(data({ LESSONS: [lesson(1, 'X', links('XX'))] })),
      generateLessonSequenceDocx(data({ LESSONS: [lesson(1, 'Y', links('YY'))] })),
    ])
    const [xp, yp] = await Promise.all([parts(x), parts(y)])
    expect(xp.xml).toContain('XX-predict-video')
    expect(xp.xml).not.toContain('YY-')
    expect(yp.xml).toContain('YY-predict-video')
    expect(yp.xml).not.toContain('XX-')
  })

  it('a null slot prints upstream wording, the search link, and the visible search terms', async () => {
    const { xml, rels } = await parts(
      await generateLessonSequenceDocx(
        data({ LESSONS: [lesson(1, 'Nulls', links('N', { video: true, reading: true }))] }),
      ),
    )
    // one per phase bucket
    expect(count(xml, 'No closely matching video in the ARES library for this activity.')).toBe(5)
    expect(count(xml, 'No closely matching reading in the ARES library for this activity.')).toBe(5)
    expect(xml).toContain('Search ARES for videos')
    expect(xml).toContain('Search ARES for readings')
    expect(xml).toContain('Search terms: animal gaseous exchange')
    expect(rels).toContain('searchstring=animal+gaseous+exchange')
    expect(xml).not.toContain('N-predict-video') // nothing stale where a slot is null
  })

  it('a malformed percent-escape in the fallback URL drops the search terms but still renders the slot', async () => {
    const bad = 'http://ares.local/www2/search.php?searchstring=%E0%A4%A&x=1'
    const nullLinks = Object.fromEntries(
      RESOURCE_PHASE_KEYS.map((k) => [k, { video: null, reading: null, fallback_search_url: bad }]),
    )
    const { xml } = await parts(
      await generateLessonSequenceDocx(data({ LESSONS: [lesson(1, 'Bad escape', nullLinks)] })),
    )
    expect(xml).toContain('No closely matching video in the ARES library for this activity.')
    expect(xml).toContain('Search ARES for videos')
    expect(xml).not.toContain('Search terms:')
  })

  it('refuses a lesson with no stored links rather than printing blank resources', async () => {
    const broken = data({ LESSONS: [lesson(1, 'No links', undefined)] })
    await expect(generateLessonSequenceDocx(broken)).rejects.toThrow(/no existing resourceLinks/)
  })
})

describe('tables in the fields upstream added to richCell (b3743ff)', () => {
  // Upstream now parses a Markdown table out of Final Explanation `instructions`, lesson `overview` and the
  // four framework fields, not just `prompt`/`exemplar`. Five assessments had a table in `instructions` that
  // printed as raw `| a | b |` text. Each field must (a) render the table and (b) keep it when a link shares
  // the field ("table wins over link", as for prompt/exemplar).
  const LINK = 'Source (https://example.com/evidence)'
  const FRAMEWORK_KEYS = [
    'learnerExperience',
    'teacherMoves',
    'sensemakingStrategy',
    'formativeAssessment',
  ] as const

  const withInstructions = (instructions: string) =>
    data({
      FINAL_EXPLANATION: {
        subjectLabel: 'Biology',
        instructions,
        sections: [{ title: 'T', prompt: 'P', exemplar: 'E' }],
        rubric: [],
      },
    })
  const withLessonField = (field: 'overview' | (typeof FRAMEWORK_KEYS)[number], value: string) => {
    const l = lesson(1, 'Lesson one', links('A'))
    if (field === 'overview') l.overview = value
    else l.framework[0] = { ...l.framework[0]!, [field]: value }
    return data({ LESSONS: [l] })
  }
  const rawPipes = (xml: string) => xml.includes('| Heart |') || xml.includes('|---|')

  it.each([
    ['student document', generateFinalExplanationDocx],
    ['teacher key', generateTeacherKeyDocx],
  ] as const)('instructions: a table renders in the %s, with or without a link', async (_n, fn) => {
    const plain = (await parts(await fn(withInstructions(`Use:\n${PIPE_TABLE}`)))).xml
    const linked = (await parts(await fn(withInstructions(`Use:\n${PIPE_TABLE}\n${LINK}`)))).xml
    expect(rawPipes(plain)).toBe(false)
    expect(rawPipes(linked)).toBe(false)
    expect(linked).toContain('Pumps blood')
    expect(count(linked, '<w:tbl>')).toBe(count(plain, '<w:tbl>'))
    expect(count(plain, '<w:tbl>')).toBeGreaterThan(
      count((await parts(await fn(withInstructions('Use it.')))).xml, '<w:tbl>'),
    )
  })

  it('instructions: a link with no table is still hyperlinked', async () => {
    const { rels } = await parts(await generateFinalExplanationDocx(withInstructions(LINK)))
    expect(rels).toContain('https://example.com/evidence')
  })

  it.each(['overview', ...FRAMEWORK_KEYS] as const)(
    'lesson %s: a table renders, with or without a link',
    async (field) => {
      const base = (await parts(await generateLessonSequenceDocx(withLessonField(field, 'Text.'))))
        .xml
      const plain = (
        await parts(await generateLessonSequenceDocx(withLessonField(field, PIPE_TABLE)))
      ).xml
      const linked = (
        await parts(
          await generateLessonSequenceDocx(withLessonField(field, `${PIPE_TABLE}\n${LINK}`)),
        )
      ).xml
      expect(rawPipes(plain)).toBe(false)
      expect(rawPipes(linked)).toBe(false)
      expect(linked).toContain('Pumps blood')
      expect(count(plain, '<w:tbl>')).toBeGreaterThan(count(base, '<w:tbl>'))
      expect(count(linked, '<w:tbl>')).toBe(count(plain, '<w:tbl>'))
    },
  )

  it('lesson fields: the address stays visible but is not a link when the field holds a table', async () => {
    const { xml, rels } = await parts(
      await generateLessonSequenceDocx(withLessonField('teacherMoves', `${PIPE_TABLE}\n${LINK}`)),
    )
    expect(xml).toContain('https://example.com/evidence')
    expect(rels).not.toContain('https://example.com/evidence')
  })

  it.each(FRAMEWORK_KEYS)(
    'lesson %s: the table prints full-width in a row under the phase, with a pointer left in the cell',
    async (field) => {
      const base = (await parts(await generateLessonSequenceDocx(withLessonField(field, 'Text.'))))
        .xml
      const xml = (
        await parts(
          await generateLessonSequenceDocx(withLessonField(field, `Intro.\n${PIPE_TABLE}`)),
        )
      ).xml
      expect(xml).toContain('(table below)')
      expect(xml).toContain('Intro.')
      // upstream's extra row spans all five columns; the table is inside it, not in the narrow column
      expect(count(xml, 'w:gridSpan w:val="5"')).toBe(count(base, 'w:gridSpan w:val="5"') + 1)
      expect(count(xml, '<w:tbl>')).toBe(count(base, '<w:tbl>') + 1)
      expect(count(base, '(table below)')).toBe(0)
    },
  )

  it('lesson overview keeps its table in place (full-width already), with no pointer', async () => {
    const xml = (
      await parts(await generateLessonSequenceDocx(withLessonField('overview', PIPE_TABLE)))
    ).xml
    expect(xml).not.toContain('(table below)')
    expect(xml).toContain('Pumps blood')
  })

  it('lesson fields: a link with no table is still hyperlinked', async () => {
    for (const field of ['overview', ...FRAMEWORK_KEYS] as const) {
      const { rels } = await parts(await generateLessonSequenceDocx(withLessonField(field, LINK)))
      expect(rels, field).toContain('https://example.com/evidence')
    }
  })

  describe('a lone pipe line is maths, not a table (upstream f83db61)', () => {
    // `|x| = 3` is an absolute value. Upstream now needs TWO OR MORE consecutive pipe rows to call something a
    // table, so one such line must neither become a table nor stop a link in the same field being a link.
    const MATHS = 'Solve |x| = 3 on the board.\n|x| = 3 gives x = 3 or x = -3.'
    const SPLIT = 'Row one\n|x| = 3\nRow three'

    it.each(['overview', ...FRAMEWORK_KEYS] as const)(
      'lesson %s: a lone |x| line is text and the field is still hyperlinked',
      async (field) => {
        const { xml, rels } = await parts(
          await generateLessonSequenceDocx(withLessonField(field, `${SPLIT}\n${LINK}`)),
        )
        expect(xml).toContain('|x| = 3')
        expect(xml).not.toContain('(table below)')
        expect(rels).toContain('https://example.com/evidence')
      },
    )

    it('instructions: a lone |x| line is text and the field is still hyperlinked', async () => {
      const { xml, rels } = await parts(
        await generateFinalExplanationDocx(withInstructions(`${SPLIT}\n${LINK}`)),
      )
      expect(xml).toContain('|x| = 3')
      expect(rels).toContain('https://example.com/evidence')
    })

    it('a lone line that looks like a row never becomes a table', async () => {
      const base = (
        await parts(await generateLessonSequenceDocx(withLessonField('overview', 'Text.')))
      ).xml
      const xml = (
        await parts(await generateLessonSequenceDocx(withLessonField('overview', MATHS)))
      ).xml
      expect(count(xml, '<w:tbl>')).toBe(count(base, '<w:tbl>'))
    })

    it('two consecutive pipe rows ARE a table, and still beat a link', async () => {
      const { xml, rels } = await parts(
        await generateLessonSequenceDocx(withLessonField('teacherMoves', `|a|b|\n|c|d|\n${LINK}`)),
      )
      expect(xml).toContain('(table below)')
      expect(rels).not.toContain('https://example.com/evidence')
    })
  })
})

describe('where an extracted framework table lands (upstream f83db61)', () => {
  // Counting tables and five-column spans does not show that the table sits directly under the RIGHT phase.
  // These read the real rendered Section C (mammoth → DOM) and check row-by-row adjacency.
  const FRAMEWORK = [
    'learnerExperience',
    'teacherMoves',
    'sensemakingStrategy',
    'formativeAssessment',
  ] as const
  const T = (tag: string) => `| ${tag} | Value |\n|---|---|\n| ${tag}-cell | 1 |`

  /** A lesson whose phases carry `edits[phaseIndex][field] = text`; every other field is plain prose. */
  const lessonWith = (
    edits: Record<number, Partial<Record<(typeof FRAMEWORK)[number], string>>>,
  ) => {
    const l = lesson(1, 'Lesson one', links('A'))
    l.framework = l.framework.map((ph, i) => ({ ...ph, ...(edits[i] ?? {}) }))
    return data({ LESSONS: [l] })
  }

  /** Section C's own rows (outer table only), each as { label, cells[], nestedTables }. */
  async function sectionC(d: AresDataObject) {
    const buffer = await generateLessonSequenceDocx(d)
    const html = (await mammoth.convertToHtml({ buffer })).value
    const doc = new JSDOM(html).window.document
    const table = [...doc.querySelectorAll('table')].find((t) =>
      (t.rows[0]?.textContent ?? '').startsWith('C. LESSON IMPLEMENTATION FRAMEWORK'),
    )
    expect(table, 'Section C table').toBeTruthy()
    return [...table!.rows].map((r) => ({
      first: r.cells[0]?.textContent ?? '',
      cellCount: r.cells.length,
      cells: [...r.cells].map((c) => c.textContent ?? ''),
      nested: r.cells[0] ? r.cells[0].querySelectorAll('table').length : 0,
    }))
  }
  const phaseRowIndex = (rows: Awaited<ReturnType<typeof sectionC>>, phase: string) =>
    rows.findIndex((r) => r.cellCount === 5 && r.first.startsWith(phase))

  it('the table is the very next row after ITS phase, spans the whole width, and the phase cell points to it', async () => {
    const rows = await sectionC(lessonWith({ 1: { teacherMoves: `Say this.\n${T('OBS')}` } }))
    const i = phaseRowIndex(rows, PHASE_VALUES[1]!)
    expect(i).toBeGreaterThan(-1)
    expect(rows[i]!.cells[2]).toContain('Say this.')
    expect(rows[i]!.cells[2]).toContain('(table below)')
    expect(rows[i]!.cells[2]).not.toContain('OBS-cell') // the table left the column
    const next = rows[i + 1]!
    expect(next.cellCount).toBe(1) // one full-width cell …
    expect(next.nested).toBe(1) // … holding exactly the one table
    expect(next.first).toContain('OBS-cell')
    // the following row is the next PHASE again, not another extracted row
    expect(rows[i + 2]!.cellCount).toBe(5)
    expect(rows[i + 2]!.first.startsWith(PHASE_VALUES[2]!)).toBe(true)
  })

  it('phases without a table get no extra row, and a neighbour is never the one that receives it', async () => {
    const rows = await sectionC(lessonWith({ 2: { formativeAssessment: T('MID') } }))
    for (const p of [0, 1, 3]) {
      const i = phaseRowIndex(rows, PHASE_VALUES[p]!)
      expect(i, PHASE_VALUES[p]).toBeGreaterThan(-1)
      expect(rows[i + 1]!.cellCount, `${PHASE_VALUES[p]} is followed by a phase row`).toBe(5)
      expect(rows[i]!.cells.join('|')).not.toContain('(table below)')
    }
    const i = phaseRowIndex(rows, PHASE_VALUES[2]!)
    expect(rows[i + 1]!.cellCount).toBe(1)
    expect(rows[i + 1]!.first).toContain('MID-cell')
  })

  it('two table-bearing fields in ONE phase share one row, each table kept, each cell pointing to it', async () => {
    const rows = await sectionC(
      lessonWith({
        0: { learnerExperience: T('ALPHA'), formativeAssessment: `Check.\n${T('OMEGA')}` },
      }),
    )
    const i = phaseRowIndex(rows, PHASE_VALUES[0]!)
    expect(rows[i]!.cells[1]).toContain('(table below)')
    expect(rows[i]!.cells[4]).toContain('(table below)')
    expect(rows[i]!.cells[4]).toContain('Check.')
    expect(rows[i + 1]!.cellCount).toBe(1)
    expect(rows[i + 1]!.nested).toBe(2)
    // upstream joins them in column order: learner experience first, formative assessment last
    expect(rows[i + 1]!.first.indexOf('ALPHA-cell')).toBeGreaterThan(-1)
    expect(rows[i + 1]!.first.indexOf('ALPHA-cell')).toBeLessThan(
      rows[i + 1]!.first.indexOf('OMEGA-cell'),
    )
  })

  it('two tables inside ONE field also stay in that phase’s single extra row', async () => {
    const rows = await sectionC(
      lessonWith({ 3: { sensemakingStrategy: `${T('ONE')}\nbetween\n${T('TWO')}` } }),
    )
    const i = phaseRowIndex(rows, PHASE_VALUES[3]!)
    expect(rows[i]!.cells[3]).toContain('between')
    expect((rows[i]!.cells[3].match(/\(table below\)/g) ?? []).length).toBe(2)
    expect(rows[i + 1]!.cellCount).toBe(1)
    expect(rows[i + 1]!.nested).toBe(2)
  })

  it('every framework field behaves the same (the field decides the column, never the row)', async () => {
    for (const [col, field] of FRAMEWORK.entries()) {
      const rows = await sectionC(lessonWith({ 0: { [field]: T('F') } }))
      const i = phaseRowIndex(rows, PHASE_VALUES[0]!)
      expect(rows[i]!.cells[col + 1], field).toContain('(table below)')
      expect(rows[i + 1]!.cellCount, field).toBe(1)
      expect(rows[i + 1]!.first, field).toContain('F-cell')
    }
  })
})

describe('ARES contract R1 (re-pin to upstream 129ffc5): four rubric levels', () => {
  const HEADERS = [
    'Exceeds Expectations (4)',
    'Meets Expectations (3)',
    'Approaches Expectations (2)',
    'Below Expectations (1)',
  ]
  const fe = (rubric: Record<string, string>[]) => ({
    subjectLabel: 'Biology',
    instructions: 'Explain your thinking.',
    sections: [{ title: 'Evidence', prompt: 'What happened?', exemplar: 'E' }],
    rubric,
  })
  const row = { criterion: 'Clarity', excellent: 'EX', proficient: 'ME', developing: 'AP' }

  it('prints the four CBE headings and the belowExpectations text', async () => {
    const { xml } = await parts(
      await generateFinalExplanationDocx(
        data({ FINAL_EXPLANATION: fe([{ ...row, belowExpectations: 'BELOW-LEVEL-TEXT' }]) }),
      ),
    )
    for (const h of HEADERS) expect(xml).toContain(h)
    expect(xml).toContain('BELOW-LEVEL-TEXT')
    expect(xml).not.toContain('Developing (1')
  })

  it('a plan imported under 1.0.0 (no fourth level) still renders, with a blank last column', async () => {
    const { xml } = await parts(
      await generateFinalExplanationDocx(data({ FINAL_EXPLANATION: fe([row]) })),
    )
    for (const h of HEADERS) expect(xml).toContain(h)
    expect(xml).toContain('AP')
  })
})
