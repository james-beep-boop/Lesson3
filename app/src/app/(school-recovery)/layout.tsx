import { PRODUCT_NAME } from '@/lib/productName'
import type { ReactNode } from 'react'

import { SITE_ICONS } from '@/app/siteIcons'
import { robotsMetadata } from '@/lib/searchEngineIndexing'
import '../app-frontend.scss'

export const dynamic = 'force-dynamic'
export const generateMetadata = () => ({
  title: `This server was set up before — ${PRODUCT_NAME}`,
  icons: SITE_ICONS,
  ...robotsMetadata(),
})

export default function SchoolRecoveryLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
