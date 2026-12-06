import React from 'react'

/**
 * The quiet "page is loading" placeholder for the catalogue, lesson and compare pages (shown by
 * `AppMain`, issue 631): a grey bar where the page title goes and a few grey bars below it.
 * No spinner. Screen readers hear "Loading…".
 */
export default function PagePlaceholder() {
  return (
    <div role="status">
      <span className="visually-hidden">Loading…</span>
      <div aria-hidden="true">
        <div className="page-placeholder__title" />
        <div className="page-placeholder__bar" />
        <div className="page-placeholder__bar" />
        <div className="page-placeholder__bar" />
      </div>
    </div>
  )
}
