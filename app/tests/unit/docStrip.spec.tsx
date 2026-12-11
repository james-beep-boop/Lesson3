import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import DocStrip from '../../src/components/DocStrip'
import type { SupportingFileLink } from '../../src/lib/supportingFiles'

const pictures: SupportingFileLink[] = [
  { id: 1, kind: 'deck-art', title: 'leaf_section', filename: 'leaf_section.png', lessonNumber: 1 },
  { id: 2, kind: 'deck-art', title: 'root_tip', filename: 'root_tip.png', lessonNumber: 2 },
]

describe('catalogue supporting documents', () => {
  it('counts generated documents and ordinary uploads and hides presentation pictures', () => {
    const html = renderToStaticMarkup(
      <DocStrip
        versionId={1}
        tags={['lessonSequence', 'finalExplanation']}
        supportingFiles={[
          ...pictures,
          { id: 3, kind: 'quick-check', title: 'Worksheet', filename: 'worksheet.pdf' },
          { id: 4, kind: 'answer-key', title: 'Answers', filename: 'answers.pdf', lessonNumber: 1 },
        ]}
        condensed
      />,
    )

    expect(html).toContain('<summary>Supporting documents (3)</summary>')
    expect(html).toContain('Final explanation')
    expect(html).toContain('href="/api/supporting-files/file/worksheet.pdf"')
    expect(html).toContain('href="/api/supporting-files/file/answers.pdf"')
    expect(html).not.toContain('Presentation picture')
    for (const { title } of pictures) expect(html).not.toContain(title)
  })

  it('omits the disclosure when the primary lesson plan and pictures are the only files', () => {
    expect(
      renderToStaticMarkup(
        <DocStrip versionId={1} tags={['lessonSequence']} supportingFiles={pictures} condensed />,
      ),
    ).toBe('')
  })
})
