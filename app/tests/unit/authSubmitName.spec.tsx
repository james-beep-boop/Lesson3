// @vitest-environment jsdom
/**
 * The hidden submit button that makes Enter submit a sign-in form has an accessible name (issue
 * 1424). It is hidden from assistive technology, so the name is found only by a test or a tool that
 * reads hidden controls; it must still say what Enter does: the form's own button label.
 */
import React from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import AuthSubmit from '@/components/AuthSubmit'

afterEach(() => cleanup())

describe('AuthSubmit hidden Enter button', () => {
  it('is named as the sign-in form’s label', () => {
    render(
      <AuthSubmit
        classroomEnabled
        pending={null}
        prompt="Sign in and go to:"
        label="Sign in"
        busyLabel="Signing in…"
      />,
    )
    // Hidden from assistive technology, so a role query by name cannot find it: check the label.
    const hidden = screen.getByLabelText('Sign in')
    expect(hidden.tagName).toBe('BUTTON')
    expect(hidden.getAttribute('type')).toBe('submit')
    expect(hidden.getAttribute('aria-hidden')).toBe('true')
  })
})
