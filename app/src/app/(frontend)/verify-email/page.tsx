import { PRODUCT_NAME } from '@/lib/productName'
import { schoolPageMetadata } from '@/lib/schoolMetadata'
import React from 'react'
import Link from 'next/link'

import { VerifyEmail } from './VerifyEmail'

export const generateMetadata = () => schoolPageMetadata(`Verify email — ${PRODUCT_NAME}`)

/** Landing page for the emailed verification link (?token=…). No redirect-if-signed-in: someone
 *  signed in on a shared machine can still verify a different, fresh account's link. */
export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>
}) {
  // A repeated token is no token: the page asks for the emailed link instead of guessing which one.
  const raw = (await searchParams).token
  const token = typeof raw === 'string' ? raw.trim() : ''
  return (
    <section className="login">
      <h1 className="login-title">{PRODUCT_NAME}</h1>
      <p className="login-subtitle">Verify your email</p>
      {token ? (
        <VerifyEmail token={token} />
      ) : (
        <p className="login-note">
          This page needs the link from your verification email. Check your inbox, or{' '}
          <Link href="/signup">create an account</Link>.
        </p>
      )}
    </section>
  )
}
