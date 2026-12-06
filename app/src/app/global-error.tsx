'use client'

import React from 'react'

/**
 * Last-resort "Something went wrong" page (issue 631), for an error in a ROOT layout, such as the App's
 * site header, which `(frontend)/error.tsx` cannot catch. Without it the reader got Next's bare
 * "Application error" page. It replaces the whole document, so it brings its own small styles (the
 * App's stylesheets are not loaded here) and nothing from outside this server.
 *
 * Next uses one global error page for the whole app, so a crash in the Payload admin's root layout
 * shows this page too. No admin file changes.
 *
 * "Back to lesson plans" is a plain link, not `next/link`: after a root layout fails, a full page
 * load is the dependable way back.
 */
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <html lang="en">
      <body style={styles.body}>
        <title>Something went wrong — ARES Lesson Plans</title>
        <header style={styles.header}>
          <span style={styles.brand}>ARES Lesson Plans</span>
        </header>
        <main style={styles.main}>
          <h1 style={styles.h1}>Something went wrong on our side.</h1>
          <p>Please try again. If it keeps happening, tell your site administrator.</p>
          <div style={styles.actions}>
            <button type="button" style={styles.primary} onClick={() => reset()}>
              Try again
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- full load on purpose, see above */}
            <a href="/" style={styles.secondary}>
              Back to lesson plans
            </a>
          </div>
        </main>
      </body>
    </html>
  )
}

// The App's tokens (app-tokens.scss), written out because no stylesheet is loaded on this page.
const accent = '#1f5fa8'
const button: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  minHeight: '2.5rem',
  padding: '0.5rem 1rem',
  border: `1px solid ${accent}`,
  borderRadius: '6px',
  font: 'inherit',
  textDecoration: 'none',
  cursor: 'pointer',
}
const styles: Record<string, React.CSSProperties> = {
  body: {
    margin: 0,
    color: '#1a1a1a',
    background: '#fff',
    font: "1rem/1.55 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  },
  header: { padding: '0.85rem 1.25rem', borderBottom: '1px solid #e2e2e2' },
  brand: { borderLeft: `5px solid ${accent}`, paddingLeft: '0.7rem', fontWeight: 700 },
  main: { maxWidth: '40rem', margin: '0 auto', padding: '2.5rem 1.25rem' },
  h1: { margin: '0 0 1rem', fontSize: 'clamp(22px, 16.8px + 1.4vw, 30px)', lineHeight: 1.2 },
  actions: { display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '1.25rem' },
  primary: { ...button, background: accent, color: '#fff', fontWeight: 600 },
  secondary: { ...button, background: '#fff', color: accent },
}
