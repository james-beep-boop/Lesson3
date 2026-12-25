import { PRODUCT_NAME } from '@/lib/productName'
import { schoolPageMetadata } from '@/lib/schoolMetadata'
import React from 'react'
import Link from 'next/link'

import { ResetPasswordForm } from './ResetPasswordForm'

export const generateMetadata = () => schoolPageMetadata(`Reset password — ${PRODUCT_NAME}`)

/** Landing page for the emailed reset link (?token=…). No redirect-if-signed-in: a signed-in
 *  user following a fresh reset link should still be able to complete it. */
export default async function ResetPasswordPage({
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
      <p className="login-subtitle">Choose a new password</p>
      {token ? (
        <ResetPasswordForm token={token} />
      ) : (
        <p className="login-note">
          This page needs the link from your reset email.{' '}
          <Link href="/forgot-password">Request one</Link>.
        </p>
      )}
    </section>
  )
}
