import type { Metadata } from 'next'

type IconList = Extract<NonNullable<Metadata['icons']>, unknown[]>

/**
 * The browser-tab icon for both surfaces: the App (frontend layout) and the Payload admin
 * (`admin.meta.icons` in payload.config.ts). Payload's own light and dark favicons are replaced
 * by this list, so there is no media-query variant. The files live in app/public, so they are
 * served from this origin with no external font, image or service. A browser that asks for
 * /favicon.ico directly gets public/favicon.ico (16, 32 and 48 pixel PNGs in one ICO).
 */
export const SITE_ICONS: IconList = [
  { rel: 'icon', type: 'image/svg+xml', url: '/icon.svg' },
  { rel: 'icon', type: 'image/png', sizes: '32x32', url: '/icon-32.png' },
]
