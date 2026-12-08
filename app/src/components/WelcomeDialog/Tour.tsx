'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import Modal from '@/components/Modal'

export interface TourStep {
  /** The tour's title, shown in the step line: `<tour> · Step N of M`. */
  tour: string
  /** A heading and short paragraph above the step's own heading, on the first step of a tour that
   *  needs one, styled like the step heading and body (issue 644). */
  intro?: { heading: string; body: ReactNode }
  heading: string
  body: ReactNode
  /** A drawn miniature of the real controls. Hidden from screen readers; the body stands alone. */
  diagram: ReactNode
}

/**
 * A step-through inside the welcome Modal (issue 634): a grey step line, a heading, a sentence or two,
 * a drawn diagram, step dots, and Skip tour / Back / Next. Escape, Skip tour, the last button and
 * following a link inside close it. A click or tap outside does not (issue 671): the tour stays on its
 * step until it is finished or skipped. Back and Next move focus to the new step's heading.
 */
export default function Tour({
  steps,
  finishLabel,
  onClose,
}: {
  steps: TourStep[]
  finishLabel: string
  onClose: () => void
}) {
  const [current, setIndex] = useState(0)
  // A refresh can shorten the list (discussions switched off mid-replay): stay on the last step.
  const index = Math.min(current, steps.length - 1)
  const moved = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (moved.current) headingRef.current?.focus()
  }, [index])

  const go = (to: number) => {
    moved.current = true
    setIndex(to)
  }

  const step = steps[index]
  const last = index === steps.length - 1
  const line = `${step.tour} · Step ${index + 1} of ${steps.length}`

  return (
    <Modal
      title={line}
      onClose={onClose}
      closeOnBackdrop={false}
      className="modal--welcome modal--plain modal--tour"
    >
      <p className="visually-hidden" aria-live="polite">
        {line}
      </p>
      {/* Every step is drawn, stacked in one grid cell (`.tour-stack`), so the dialog keeps the size of the
          tallest step. The others are `inert` and `aria-hidden`: focus and screen readers see only this one. */}
      <div
        className="tour-stack"
        onClick={(event) => {
          if ((event.target as Element).closest('a')) onClose()
        }}
      >
        {steps.map((s, i) => {
          const isShown = i === index
          return (
            <div key={i} className="tour-step" inert={!isShown} aria-hidden={!isShown || undefined}>
              {s.intro && (
                <>
                  <h3 className="tour-heading">{s.intro.heading}</h3>
                  <p className="tour-intro">{s.intro.body}</p>
                </>
              )}
              <h3 ref={isShown ? headingRef : undefined} tabIndex={-1} className="tour-heading">
                {s.heading}
              </h3>
              <p className="welcome-body">{s.body}</p>
              <div className="tour-diagram" aria-hidden="true">
                {s.diagram}
              </div>
            </div>
          )
        })}
      </div>
      <div className="tour-dots" aria-hidden="true">
        {steps.map((s, i) => (
          <span key={i} className={`tour-dot${i === index ? ' tour-dot--current' : ''}`} />
        ))}
      </div>
      <div className="tour-footer">
        {!last && (
          <button type="button" className="btn" onClick={onClose}>
            Skip tour
          </button>
        )}
        <span className="tour-footer__nav">
          {index > 0 && (
            <button type="button" className="btn" onClick={() => go(index - 1)}>
              Back
            </button>
          )}
          <button
            type="button"
            className="btn btn--primary"
            onClick={last ? onClose : () => go(index + 1)}
          >
            {last ? finishLabel : 'Next'}
          </button>
        </span>
      </div>
    </Modal>
  )
}
