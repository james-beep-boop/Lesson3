import { useEffect, useRef, type ReactNode } from 'react'

import type { UploadStep } from './uploadStep'

const steps = [
  ['upload', 'Upload'],
  ['review', 'Review'],
  ['import', 'Import'],
] as const

/** Upload → Review → Import, with the finished steps ticked and the current one marked (#983). */
export function StepBar({ step }: { step: UploadStep }) {
  const current = step === 'done' ? steps.length : steps.findIndex(([key]) => key === step)
  return (
    // `role="list"`: Safari drops the list from screen readers when its markers are hidden.
    <ol className="ares-upload__steps" role="list" aria-label="Steps">
      {steps.map(([key, label], index) => {
        const state = index < current ? 'done' : index === current ? 'current' : 'later'
        return (
          <li
            key={key}
            className={`ares-upload__step ares-upload__step--${state}`}
            aria-current={state === 'current' ? 'step' : undefined}
          >
            {index > 0 && (
              <span className="ares-upload__arrow" aria-hidden="true">
                →
              </span>
            )}
            <span className="ares-upload__step-label">
              <span className="ares-upload__step-mark" aria-hidden="true">
                {state === 'done' ? '✓' : index + 1}
              </span>
              {label}
              {state === 'done' && <span className="visually-hidden"> (done)</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * What is happening now, with a bar: filled to `percent`, or moving without one when the end can't
 * be known (an import sent in one request). It scrolls into view when it appears, so the person
 * sees it move: an Import button at the foot of a long report can sit at the screen's bottom edge.
 */
export function ProgressLine({
  text,
  percent,
  children,
}: {
  text: string
  percent?: number
  children?: ReactNode
}) {
  const line = useRef<HTMLDivElement>(null)
  useEffect(() => {
    line.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  return (
    <div className="ares-upload__progress" ref={line}>
      <progress max={100} value={percent} aria-hidden="true" />
      <p role="status">{text}</p>
      {children}
    </div>
  )
}
