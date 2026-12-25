import React from 'react'

/** The shared frontend title and its right-hand actions, which stack on phones. */
export default function PageHeader({
  title,
  titleRef,
  kicker,
  actions,
  children,
}: {
  title: React.ReactNode
  /** Lets a form move focus to the title after advancing to its next step. */
  titleRef?: React.Ref<HTMLHeadingElement>
  /** Context shown above the lesson title. */
  kicker?: React.ReactNode
  actions?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <div className="page-heading">
      <div className="page-heading__text">
        {kicker}
        <h1 className="title-accent" ref={titleRef} tabIndex={titleRef ? -1 : undefined}>
          {title}
        </h1>
        {children}
      </div>
      {actions ? <div className="page-heading__actions">{actions}</div> : null}
    </div>
  )
}
