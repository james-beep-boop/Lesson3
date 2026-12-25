import React from 'react'

/**
 * A credit link to an outside website (ARES Education, SeaVuria): a name or a logo. On an Offline
 * school (issue 897) it is not a link: with no internet, it would only lead to an error page.
 */
export default function OutsideSiteLink({
  href,
  online,
  children,
}: {
  href: string
  online: boolean
  children: React.ReactNode
}) {
  if (!online) return <>{children}</>
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  )
}
