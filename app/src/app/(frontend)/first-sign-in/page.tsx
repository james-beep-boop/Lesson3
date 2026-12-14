import { PRODUCT_NAME } from '@/lib/productName'
import React from 'react'
import Link from 'next/link'

import { schoolPageMetadata } from '@/lib/schoolMetadata'
import { FirstSignInForm } from './FirstSignInForm'

export const generateMetadata = () => schoolPageMetadata(`First sign-in — ${PRODUCT_NAME}`)

export default function FirstSignInPage() {
  return (
    <section className="login">
      <h1 className="login-title">First sign-in</h1>
      <p className="login-subtitle">
        Use the code from your Site administrator. Choose a password with at least 8 characters.
      </p>
      <FirstSignInForm />
      <p className="login-links">
        <Link href="/login">Back to sign in</Link>
      </p>
    </section>
  )
}
