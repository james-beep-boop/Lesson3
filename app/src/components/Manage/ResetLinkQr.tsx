'use client'

/**
 * The administrator's reset link drawn as a QR code (operator decision 2026-10-31), so that at a
 * school with no email the person can scan it with their phone on the school Wi-Fi instead of
 * retyping a long one-time address.
 *
 * ⚑ DRAWN HERE, IN THE BROWSER, FROM THE LINK ALREADY ON SCREEN. No new endpoint, no image service,
 * no request carrying the token anywhere: `uqr` (MIT, no dependencies) only computes the module grid,
 * and React draws it as one SVG path — no `dangerouslySetInnerHTML`. Offline schools have no
 * internet, so an online QR service would not work there and would leak a live credential besides.
 *
 * ⚑ ALWAYS DARK ON WHITE, IN BOTH THEMES. Phone scanners expect dark modules on a light ground with a
 * quiet zone around it; inverting for the dark theme makes many of them fail. These two colours are
 * part of the QR format, not theme colours, which is why they are literals.
 */
import React, { useMemo } from 'react'
import { encode } from 'uqr'

import { linkIsLoopback } from '../../lib/emailLinkBase'

/**
 * Error correction M: a little headroom for a smudged screen or glare, still coarse enough for a
 * ~100-character link to scan easily. Border 4 is the quiet zone the QR specification asks for.
 */
export const QR_OPTIONS = { ecc: 'M', border: 4 } as const

/**
 * One QR code of `text`, dark on white, as a single SVG path. Also drawn on the teacher sign-in
 * sheet (issue 979). Size it with CSS; it scales without blurring.
 */
export function QrSvg({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const grid = encode(text, QR_OPTIONS).data
    // One path of unit squares rather than ~1,000 elements.
    const squares = grid.flatMap((row, y) =>
      row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])),
    )
    return { size: grid.length, path: squares.join('') }
  }, [text])
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

export function ResetLinkQr({
  link,
  name,
  savedAddress = false,
  expiresInMinutes,
}: {
  link: string
  name: string
  /** The link is at the saved School address for teachers, so only changing that setting helps. */
  savedAddress?: boolean
  expiresInMinutes?: number | null
}) {
  if (linkIsLoopback(link)) {
    return (
      <p className="lp-users__qr-note" role="note">
        No QR code: this link names this computer only (for example &ldquo;localhost&rdquo;), which
        a phone cannot reach.{' '}
        {savedAddress ? (
          <>
            Change or clear School address for teachers in Manage → School name and features, then
            make a new password reset.
          </>
        ) : (
          <>
            Open Manage at the school address instead (for example <code>ares.local</code>), or set
            School address for teachers in Manage → School name and features, and make a new
            password reset.
          </>
        )}
        {expiresInMinutes != null ? ` Works for ${expiresInMinutes} minutes.` : ''}
      </p>
    )
  }

  return (
    <figure className="lp-users__qr">
      <QrSvg text={link} label={`QR code of the password reset link for ${name}`} />
      <figcaption>
        {name} points their phone camera at it, on the school Wi-Fi, and chooses a new password.{' '}
        {expiresInMinutes != null ? `Works for ${expiresInMinutes} minutes.` : ''}
      </figcaption>
    </figure>
  )
}
