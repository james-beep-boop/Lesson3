import type { ReactNode } from 'react'
import { SITE_ICONS } from '@/app/siteIcons'
import BrandIcon from '@/components/Brand/BrandIcon'
import { SUITE_NAME } from '@/lib/productName'
import { robotsMetadata } from '@/lib/searchEngineIndexing'
import '../app-frontend.scss'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: `Choose your password — ${SUITE_NAME}`,
  icons: SITE_ICONS,
  ...robotsMetadata(),
}

// A separate shell keeps the normal site navigation behind the password change.
export default function PasswordChangeLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="app-header suite-header login-brandbar">
          <span className="brand">
            <BrandIcon />
            {SUITE_NAME}
          </span>
        </header>
        <main className="login">{children}</main>
      </body>
    </html>
  )
}
