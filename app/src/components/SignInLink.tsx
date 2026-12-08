'use client'

import React from 'react'
import Link from 'next/link'

import { signInHref } from '@/lib/signInReturn'

/**
 * Sign in, then come back to this page (issue 654): the not-found page a signed-out visitor sees for
 * a private page. The address is read when the link is followed, because the server never sees the
 * `#fragment` (a lesson row). Without JavaScript it is a plain link to `/login`.
 */
export default function SignInLink({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <Link
      className={className}
      href="/login"
      onClick={(event) => {
        event.preventDefault()
        const { pathname, search, hash } = window.location
        window.location.assign(signInHref(`${pathname}${search}${hash}`))
      }}
    >
      {children}
    </Link>
  )
}
