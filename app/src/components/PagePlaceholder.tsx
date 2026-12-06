import React from 'react'

/**
 * The quiet "page is loading" placeholder for the catalogue, lesson and compare pages (their
 * `loading.tsx`, issue 631): a grey bar where the page title goes and a few grey bars below it.
 * No spinner. Screen readers hear "Loading…".
 *
 * It stays hidden for its first 300ms (`.page-placeholder` in styles.css), so a page that arrives
 * quickly never flashes it.
 */
export default function PagePlaceholder() {
  return (
    <div className="page-placeholder" role="status">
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
