import { PRODUCT_NAME } from '@/lib/productName'
import type { ReactNode } from 'react'

import { SITE_ICONS } from '@/app/siteIcons'
import '../app-frontend.scss'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: `This server was set up before — ${PRODUCT_NAME}`,
  icons: SITE_ICONS,
}

export default function SchoolRecoveryLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
