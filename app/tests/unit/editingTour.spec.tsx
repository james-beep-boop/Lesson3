// @vitest-environment jsdom
/**
 * The editing-access tour (issue 634): shown once per subject-grade to a Teacher newly given editing
 * access, several new grants named in one tour, never to an administrator, never in the same page load
 * as the teacher tour, and "Take the tour again" on the Guide, which runs both and stores nothing.
 */
import React from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import WelcomeDialog from '@/components/WelcomeDialog'
import TakeTourAgain from '@/components/WelcomeDialog/TakeTourAgain'
import { editingTourScopeIds, replayTourScopeIds } from '@/lib/editingTour'
import { editingTourSeenKey, welcomeDismissedKey } from '@/lib/welcomeDismissal'
import type { User } from '@/payload-types'

const user = { id: 9, name: 'Brian Otieno' }
const biology = { id: 21, subject: 'Biology', grade: 10 }
const chemistry = { id: 22, subject: 'Chemistry', grade: 11 }
const physics = { id: 23, subject: 'Physics', grade: 12 }

const line = () => screen.getByRole('heading', { level: 2 }).textContent
const heading = () => screen.getByRole('heading', { level: 3 }).textContent
const body = () => document.querySelector('.welcome-body')!.textContent
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }))

function show(editingGrants: (typeof biology)[], forumEnabled = true) {
  return render(
    <WelcomeDialog user={user} forumEnabled={forumEnabled} editingGrants={editingGrants} />,
  )
}

beforeEach(() => {
  localStorage.clear()
  // This browser has already shown the teacher tour.
  localStorage.setItem(welcomeDismissedKey(user.id), '1')
})
afterEach(cleanup)

describe('editing-access tour', () => {
  it('walks its four steps for one subject-grade and ends with Got it', () => {
    show([biology])
    const seen: string[][] = []
    for (;;) {
      seen.push([line()!, heading()!, body()!])
      if (!screen.queryByRole('button', { name: 'Next' })) break
      next()
    }
    const title = 'You can now edit Biology · Grade 10'
    expect(seen).toEqual([
      [
        `${title} · Step 1 of 4`,
        'Start editing',
        'Open any Biology Grade 10 lesson plan and choose Edit. Editing works on a computer, not on a phone.',
      ],
      [
        `${title} · Step 2 of 4`,
        'Save a version, or a draft',
        'Save as new version gives your work a version number that other teachers can see. Save as draft puts unfinished work aside, just for you.',
      ],
      [
        `${title} · Step 3 of 4`,
        'Pick up where you left off',
        'A lesson plan with your draft shows Continue editing. The Lessons page also reminds you.',
      ],
      [
        `${title} · Step 4 of 4`,
        'Who decides what teachers download',
        'Teachers download the Official version. Your new version stays yours until your subject administrator makes it Official.',
      ],
    ])
    expect(screen.queryByRole('button', { name: 'Skip tour' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('is shown once per subject-grade, and a later grant gets its own tour', () => {
    const first = show([biology])
    expect(line()).toBe('You can now edit Biology · Grade 10 · Step 1 of 4')
    expect(localStorage.getItem(editingTourSeenKey(user.id, biology.id))).toBe('1')
    first.unmount()

    const again = show([biology])
    expect(screen.queryByRole('dialog')).toBeNull()
    again.unmount()

    show([biology, chemistry])
    expect(line()).toBe('You can now edit Chemistry · Grade 11 · Step 1 of 4')
    expect(body()).toContain('Open any Chemistry Grade 11 lesson plan')
  })

  it('names several new subject-grades together and marks them all seen', () => {
    const first = show([biology, chemistry, physics])
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(line()).toBe(
      'You can now edit Biology · Grade 10 and Chemistry · Grade 11 and Physics · Grade 12 · Step 1 of 4',
    )
    expect(body()).toBe(
      'Open any of these lesson plans and choose Edit. Editing works on a computer, not on a phone.',
    )
    for (const grant of [biology, chemistry, physics]) {
      expect(localStorage.getItem(editingTourSeenKey(user.id, grant.id))).toBe('1')
    }
    first.unmount()
    show([biology, chemistry, physics])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('waits for a later page load when the teacher tour is due too', () => {
    localStorage.clear()
    const first = show([biology])
    expect(line()).toBe('Welcome, Brian Otieno! · Step 1 of 7')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.getItem(editingTourSeenKey(user.id, biology.id))).toBeNull()
    first.unmount()

    show([biology])
    expect(line()).toBe('You can now edit Biology · Grade 10 · Step 1 of 4')
  })

  it('is not offered to administrators', () => {
    const editor = { assignments: [{ subjectGrade: 21, role: 'editor' }] } as User
    const subjectAdmin = {
      assignments: [
        { subjectGrade: 21, role: 'editor' },
        { subjectGrade: 22, role: 'subjectAdmin' },
      ],
    } as User
    const siteAdmin = {
      roles: ['siteAdmin'],
      assignments: [{ subjectGrade: 21, role: 'editor' }],
    } as User
    expect(editingTourScopeIds(editor)).toEqual([21])
    expect(editingTourScopeIds(subjectAdmin)).toEqual([])
    expect(editingTourScopeIds(siteAdmin)).toEqual([])
    expect(editingTourScopeIds({ assignments: [] } as unknown as User)).toEqual([])
    // Replaying from the Guide counts where an administrator may edit too.
    expect(replayTourScopeIds(subjectAdmin)).toEqual([21, 22])
  })
})

describe('Take the tour again', () => {
  it('runs the teacher tour then the editing-access tour as one sequence, storing nothing', () => {
    localStorage.clear()
    render(<TakeTourAgain name={user.name} forumEnabled={false} editingGrants={[biology]} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour again' }))
    expect(line()).toBe('Welcome, Brian Otieno! · Step 1 of 10')
    for (let i = 0; i < 5; i++) next()
    expect(line()).toBe('Welcome, Brian Otieno! · Step 6 of 10')
    expect(heading()).toBe('Want to adapt a lesson?')
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy()
    next()
    expect(line()).toBe('You can now edit Biology · Grade 10 · Step 7 of 10')
    expect(heading()).toBe('Start editing')
    next()
    next()
    next()
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('runs the teacher tour alone for someone without editing access', () => {
    render(<TakeTourAgain name={user.name} forumEnabled editingGrants={[]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour again' }))
    expect(line()).toBe('Welcome, Brian Otieno! · Step 1 of 7')
    for (let i = 0; i < 6; i++) next()
    expect(screen.getByRole('button', { name: 'Start browsing' })).toBeTruthy()
  })
})
