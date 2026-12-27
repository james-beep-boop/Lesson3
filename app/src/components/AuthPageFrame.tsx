import type { ReactNode } from 'react'
import { SUITE_NAME } from '@/lib/productName'
import AppVersion from './AppVersion'
import BrandIcon from './Brand/BrandIcon'
import OutsideSiteLink from './OutsideSiteLink'

/* Plain <img>: the school's own files, shown as they are. The width and height are the files' own, so
   the header does not move when they load. */
const LOGOS = [
  {
    name: 'ARES Education',
    href: 'https://areseducation.org',
    src: '/logos/ares-logo.png',
    width: 255,
    height: 136,
  },
  {
    name: 'SeaVuria',
    href: 'https://www.seavuria.org',
    src: '/logos/seavuria-logo.png',
    width: 855,
    height: 136,
  },
]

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
      <header className="app-header suite-header login-brandbar">
        <div className="login-brandbar__name">
          <BrandIcon />
          <span className="brand">{SUITE_NAME}</span>
          <p className="login-brandbar__line">
            Guided CBE lessons and classroom tools
            <span className="login-brandbar__more"> for secondary STEM.</span>
          </p>
        </div>
        <div className="login-brandbar__logos">
          {LOGOS.map(({ name, href, ...image }) => (
            <OutsideSiteLink key={href} href={href} online={online}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt={name} {...image} />
            </OutsideSiteLink>
          ))}
        </div>
      </header>
      {children}
      <footer className="login-footer">
        <AppVersion />
      </footer>
    </div>
  )
}
