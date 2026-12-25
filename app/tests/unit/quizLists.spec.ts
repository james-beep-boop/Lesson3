import { expect, it } from 'vitest'

import {
  indexQuizStems,
  parseQuizList,
  quizFilePrefix,
} from '../../src/ingest/aresUpload/quizLists'
import { parseSupportingFileName } from '../../src/ingest/supportingFileNames'

it.each([
  [
    'Biology',
    10,
    '1.2',
    'Chemicals of Life',
    'Biology_G10_SS1.2_Chemicals_of_Life_L3_QuickCheck.pdf',
  ],
  [
    'Chemistry',
    10,
    '3.1',
    'Acids and Bases',
    'Chemistry_G10_SS3.1_Acids_and_Bases_L3_AnswerKey.docx',
  ],
  [
    'Biology',
    11,
    '2.1',
    ' Nutrition — in Animals! ',
    'Biology_G11_SS2.1_Nutrition_in_Animals_L3_QuickCheck.pdf',
  ],
])(
  'matches the built %s Grade %i %s file stem to its lesson ID',
  (subject, grade, substrandId, substrandName, file) => {
    const meta = {
      subject,
      grade,
      substrandId,
      substrandName,
      filePrefix: 'legacy_prefix',
      unitId: 'ARES-U-B1010001',
    }
    const lesson = {
      number: 3,
      title: 'Lesson title',
      lessonId: 'ARES-L-B1010003',
      quizId: 'ARES-Q-B1010003',
      quiz: [],
    }
    const list = parseQuizList('1', { quizSchemaVersion: '1.0.0', meta, lessons: [lesson] })!
    const stems = indexQuizStems([list])
    const name = parseSupportingFileName(`PDF/${file}`)!

    expect(name.prefix).toBe(quizFilePrefix(meta))
    expect(stems.get(name.stem)?.lesson.lessonId).toBe(lesson.lessonId)
    expect(stems.get('legacy_prefix_L3')?.lesson.lessonId).toBe(lesson.lessonId)
    expect(stems.has(`${name.prefix}_L4`)).toBe(false)
    expect(indexQuizStems([list, { ...list, file: '2' }]).get(name.stem)).toBeNull()
    expect(
      parseQuizList('1', {
        quizSchemaVersion: '1.0.0',
        meta,
        lessons: [{ ...lesson, lessonId: null }],
      }),
    ).toBeUndefined()
  },
)
