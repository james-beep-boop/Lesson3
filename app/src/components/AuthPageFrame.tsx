import type { ReactNode } from 'react'
import { SUITE_NAME } from '@/lib/productName'
import AppVersion from './AppVersion'
import OutsideSiteLink from './OutsideSiteLink'

/** Kept on the auth pages so the session-dependent site header can stay in the layout. */
export default function AuthPageFrame({
  online,
  children,
}: {
  online: boolean
  children: ReactNode
}) {
  return (
    <div className="login-page">
      <header className="app-header login-brandbar">
        <span className="brand">{SUITE_NAME}</span>
        <span className="login-brandbar__credit">
          <OutsideSiteLink href="https://areseducation.org" online={online}>
            ARES Education
          </OutsideSiteLink>
          {' & '}
          <OutsideSiteLink href="https://www.seavuria.org" online={online}>
            Seavuria
          </OutsideSiteLink>
        </span>
      </header>
      {children}
      <footer className="login-footer">
        <AppVersion />
      </footer>
    </div>
  )
}
