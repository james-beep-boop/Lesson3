import JSZip from 'jszip'
import { expect, it } from 'vitest'

import { buildDeckWithReport } from '../../src/decks'
import { pilotV2, pilotV2Plan, stubArt, withAresIds } from '../helpers/pilotV2Fixture'

it('draws the caption in bold red on the goals slide', async () => {
  const caption = 'Keep the equipment dry.'
  const spec = { ...pilotV2[1].spec, goals_caption: caption }
  const { pptx, report } = await buildDeckWithReport(spec, pilotV2Plan(), 1, await stubArt(spec))
  expect(report.errors).toEqual([])
  const page = report.slides.indexOf('goals') + 1
  expect(page).toBeGreaterThan(0)
  const zip = await JSZip.loadAsync(pptx!)
  const xml = await zip.file(`ppt/slides/slide${page}.xml`)!.async('string')
  const captionRun = xml
    .match(/<a:r>.*?<\/a:r>/gs)
    ?.find((run) => run.includes(`<a:t>${caption}</a:t>`))
  expect(captionRun).toContain('b="1"')
  expect(captionRun).toContain('<a:srgbClr val="B71C1C"')
}, 30_000)

it.each([16, 24, 34])(
  'fits all %i lessons on the unit map',
  async (lessonCount) => {
    const plan = pilotV2Plan()
    const lessons = Array.from(
      { length: lessonCount },
      (_, index) =>
        plan.LESSONS[index] ?? {
          ...plan.LESSONS[0]!,
          number: index + 1,
          title: `Practice activity ${index + 1}`,
        },
    )
    const data = withAresIds({ ...plan, LESSONS: lessons }, '783ABC')
    const spec = {
      ...pilotV2[1].spec,
      unitId: data.META.unitId,
      lessonId: data.LESSONS[0]!.lessonId,
    }
    const { pptx, report } = await buildDeckWithReport(spec, data, 1, await stubArt(spec))
    expect(report.errors).toEqual([])
    if (lessonCount > 16) {
      expect(report.warnings).toContainEqual(
        expect.stringMatching(new RegExp(`unit map: ${lessonCount} lessons drawn in [34] columns`)),
      )
    }
    const page = report.slides.indexOf('unitmap') + 1
    expect(page).toBeGreaterThan(0)
    const zip = await JSZip.loadAsync(pptx!)
    const xml = await zip.file(`ppt/slides/slide${page}.xml`)!.async('string')
    expect(xml).toContain(`<a:t>Practice activity ${lessonCount}</a:t>`)
  },
  30_000,
)
