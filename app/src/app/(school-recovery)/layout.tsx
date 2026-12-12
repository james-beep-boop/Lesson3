import type { ReactNode } from 'react'

import { SITE_ICONS } from '@/app/siteIcons'
import '../app-tokens.scss'
import '../app-chrome.scss'
import '../(frontend)/styles.css'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: 'This server was set up before — ARES Lesson Plans',
  icons: SITE_ICONS,
}

export default function SchoolRecoveryLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
