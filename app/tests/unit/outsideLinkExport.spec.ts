/**
 * Offline school labels (issue 897) are for the web view only. The Word document of a plan with
 * outside links (YouTube and PhET, as in Mark's plans) must stay byte for byte what it was. The
 * golden files were written when the labels arrived, a change that left the generator untouched, so
 * they are the documents as they were before it. The PDF is this DOCX converted by Gotenberg
 * (`docxToPdf`), so an unchanged DOCX means an unchanged PDF.
 */
import JSZip from 'jszip'
import { expect, it } from 'vitest'

import { generateFromVersionSnapshot } from '../../src/generator/generateForVersion'
import { PRIMARY_DELIVERABLE } from '../../src/generator/deliverables'
import type { LessonBundleVersion } from '../../src/payload-types'
import { plan as companionPlan } from '../fixtures/companion-documents/plan'

const YOUTUBE = 'https://www.youtube.com/watch?v=Xx7l0tqk1VU'
const PHET = 'https://phet.colorado.edu/en/simulations/ph-scale'

const plan: LessonBundleVersion = {
  ...companionPlan,
  lessons: companionPlan.lessons!.map((lesson, index) =>
    index === 0
      ? {
          ...lesson,
          framework: lesson.framework!.map((phase, i) =>
            i === 0
              ? {
                  ...phase,
                  learnerExperience: `Watch the pH video (${YOUTUBE}).\n- Try the PhET pH scale (${PHET}).`,
                }
              : phase,
          ),
        }
      : lesson,
  ),
}

it('writes the same Word document for a plan with outside links', async () => {
  const documents = await generateFromVersionSnapshot(plan)
  const zip = await JSZip.loadAsync(documents[PRIMARY_DELIVERABLE]!)
  const rels = await zip.file('word/_rels/document.xml.rels')!.async('string')
  // The outside links are real hyperlinks in the document, and carry no label there.
  expect(rels).toContain(YOUTUBE)
  expect(rels).toContain(PHET)
  const xml = await zip.file('word/document.xml')!.async('string')
  expect(xml).not.toContain('needs internet')
  // Compare the layout XML without ZIP timestamps or document metadata.
  const lines = xml.replace(/(<\/w:(?:p|tc|tr|tbl|sectPr|body|document)>)/g, '$1\n')
  await expect(lines).toMatchFileSnapshot('../fixtures/offline-links/lessonSequence.document.xml')
  await expect(rels.replace(/(\/>)/g, '$1\n')).toMatchFileSnapshot(
    '../fixtures/offline-links/lessonSequence.document.xml.rels',
  )
})
