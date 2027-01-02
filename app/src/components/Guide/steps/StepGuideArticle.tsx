import React from 'react'
import Link from 'next/link'

import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'

import RoleChips from '../RoleChips'
import { pictureSrc, type StepGuide } from './stepGuide'

/** The text's two marks (`stepGuide.ts`): `*name on the screen*` and `` `something to type` ``. */
function Marked({ text }: { text: string }) {
  return text.split(/(\*[^*]+\*|`[^`]+`)/).map((piece, i) => {
    if (i % 2 === 0) return piece
    const words = piece.slice(1, -1)
    return piece[0] === '*' ? <em key={i}>{words}</em> : <code key={i}>{words}</code>
  })
}

/** One step-by-step Guide page (issue 1449). */
export default function StepGuideArticle({
  guide,
  canEdit,
}: {
  guide: StepGuide
  /** False adds the line that says how to ask for editing access. */
  canEdit: boolean
}) {
  return (
    <article className="guide">
      <PageHeader
        title={guide.title}
        actions={<PageBackLink href="/guide" label="Back to the Guide" />}
      />
      {!canEdit && (
        <p className="guide-box">
          You need editing access to do these steps.{' '}
          <Link href="/guide?at=find.request-editing">See how to ask for editing access</Link>.
        </p>
      )}
      {guide.intro.map((text) => (
        <p key={text}>
          <Marked text={text} />
        </p>
      ))}
      {guide.steps.map((step, i) => (
        <section key={step.title} className="guide-step">
          <h2>
            {i + 1}. {step.title}
          </h2>
          {step.who && <RoleChips who={step.who} />}
          <p>
            <Marked text={step.why} />
          </p>
          {step.parts.map((part) => (
            <React.Fragment key={part.do[0]}>
              {part.title && <h3>{part.title}</h3>}
              <ol className="guide-steps">
                {part.do.map((line) => (
                  <li key={line}>
                    <Marked text={line} />
                  </li>
                ))}
              </ol>
              {part.picture && (
                <a
                  className="guide-step__picture"
                  href={pictureSrc(guide, part.picture.file)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- our own file, shown as it is */}
                  <img src={pictureSrc(guide, part.picture.file)} alt={part.picture.alt} />
                  <span className="visually-hidden"> Opens full size in a new tab.</span>
                </a>
              )}
              <p>
                <strong>When it worked:</strong> <Marked text={part.worked} />
              </p>
            </React.Fragment>
          ))}
          {step.more && (
            <details>
              <summary>More detail</summary>
              <ul className="guide-list">
                {step.more.map((line) => (
                  <li key={line}>
                    <Marked text={line} />
                  </li>
                ))}
              </ul>
              {step.table && (
                <table className="guide-table">
                  <thead>
                    <tr>
                      {step.table.head.map((cell) => (
                        <th key={cell} scope="col">
                          {cell}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {step.table.rows.map((row) => (
                      <tr key={row[0]}>
                        {row.map((cell, column) => (
                          <td key={column}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </details>
          )}
        </section>
      ))}
    </article>
  )
}
