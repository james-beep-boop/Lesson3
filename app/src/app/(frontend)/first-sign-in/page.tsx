import React from 'react'
import { redirect } from 'next/navigation'
import AuthPageFrame from '@/components/AuthPageFrame'
import PageBackLink from '@/components/PageBackLink'
import { SUITE_NAME } from '@/lib/productName'
import { getSession } from '@/lib/session'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { FirstSignInForm } from './FirstSignInForm'

export const metadata = { title: { absolute: `First sign-in — ${SUITE_NAME}` } }

export default async function FirstSignInPage() {
  const { payload, user } = await getSession()
  if (user) redirect('/')
  const { classroomManager, onlineSchool } = await systemFlagsForRender(payload)
  return (
    <AuthPageFrame online={onlineSchool}>
      <section className="login">
        <div className="login-back">
          <PageBackLink href="/login" label="Back to sign in" />
        </div>
        <h1 className="login-title">First sign-in</h1>
        <p className="login-subtitle">
          Use the code from your Site administrator. Choose a password with at least 8 characters.
        </p>
        <FirstSignInForm classroomEnabled={classroomManager} />
      </section>
    </AuthPageFrame>
  )
}
