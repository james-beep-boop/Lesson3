'use client'

/**
 * The sign-in box: two equal tabs, Sign in | Create an account (issue 672, owner's option B,
 * 2026-12-08). A new teacher tried to sign in before having an account and was told only "Invalid
 * email or password"; the tabs make the second choice as visible as the first.
 *
 * ⚑ THE LABEL IS "Create an account", never "Sign up": side by side, "Sign up" and "Sign in" read as
 * the same word (owner, DECISIONS 2026-12-08). Internal names (`SignupForm`, `/signup`) stay.
 *
 * Only the selected panel is rendered, so the page always has exactly one email field and one submit
 * button. The typed email is kept here, in client state, and carried across a switch; it is never
 * put in the URL, and passwords are not carried.
 */
import React, { useRef, useState } from 'react'
import Link from 'next/link'

import { LoginForm } from './LoginForm'
import { SignupForm } from '../signup/SignupForm'

export type AuthTab = 'signin' | 'create'

const TABS: { id: AuthTab; label: string }[] = [
  { id: 'signin', label: 'Sign in' },
  { id: 'create', label: 'Create an account' },
]

export function AuthPanel({
  initialTab = 'signin',
  emailEnabled = true,
  next = '/',
}: {
  initialTab?: AuthTab
  emailEnabled?: boolean
  /** Where to go once signed in: a checked path of this site (`lib/signInReturn.ts`). */
  next?: string
}) {
  const [tab, setTab] = useState<AuthTab>(initialTab)
  const [email, setEmail] = useState('')
  const tabRefs = useRef<Partial<Record<AuthTab, HTMLButtonElement | null>>>({})
  // Focus follows the switch: the message links that switch tabs are inside the panel that goes
  // away, so without this focus would fall back to the page body.
  const select = (target: AuthTab) => {
    setTab(target)
    tabRefs.current[target]?.focus()
  }

  // Left/Right move between the tabs (and wrap), selecting as they go: the WAI-ARIA tabs pattern
  // with automatic activation, which suits panels that load nothing when shown.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const i = TABS.findIndex((t) => t.id === tab)
    const target = TABS[(i + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length].id
    select(target)
  }

  return (
    <>
      <div className="auth-tabs" role="tablist" aria-label="Sign in or create an account">
        {TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el
            }}
            type="button"
            role="tab"
            id={`auth-tab-${t.id}`}
            className="auth-tab"
            aria-selected={tab === t.id}
            aria-controls="auth-tabpanel"
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
            onKeyDown={onKeyDown}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="auth-tabpanel" aria-labelledby={`auth-tab-${tab}`}>
        {tab === 'signin' ? (
          <>
            <LoginForm
              emailEnabled={emailEnabled}
              next={next}
              initialEmail={email}
              onEmailChange={setEmail}
              onCreateAccount={() => select('create')}
            />
            <p className="login-links login-forgot">
              <Link href="/forgot-password">Forgot password?</Link>
            </p>
          </>
        ) : (
          <SignupForm
            emailEnabled={emailEnabled}
            initialEmail={email}
            onEmailChange={setEmail}
            onSignIn={() => select('signin')}
          />
        )}
      </div>
    </>
  )
}
