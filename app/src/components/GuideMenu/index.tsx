'use client'

import { startTransition, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'

import type { EditingTourGrant } from '@/lib/editingTour'
import { TECHNICIAN_GUIDE_PATH } from '../Guide/TechnicianGuideLink'
import NewTabLink from '../NewTabLink'
import { useHeaderMenu } from '../useHeaderMenu'
import Tour from '../WelcomeDialog/Tour'
import {
  EDITING_FINISH,
  editingSteps,
  TEACHER_FINISH,
  teacherSteps,
  type TourHeader,
} from '../WelcomeDialog/tours'

interface GuideMenuProps {
  /** The step-by-step pages this user may see (`STEP_PAGES`). */
  steps: { label: string; href: string }[]
  /** Site administrators only, like the page itself. */
  showTechnicianGuide: boolean
  /** What the tour replay needs. Left out on the admin surface, where the item is not offered. */
  tour?: {
    name: string
    /** What the real header shows this user; the tour's drawn top menu shows the same. */
    header: TourHeader
    editingGrants: EditingTourGrant[]
  }
}

/**
 * Guide in the top menu (issue 1448): a dropdown in the account menu's look and behaviour. Its pages
 * open in a new tab, so the page the person is working on stays open.
 *
 * "Take the guided tour again" plays the teacher tour, followed, for someone who may edit somewhere, by
 * the editing-access tour as one sequence, on the page they are on. It reads and writes no storage, so
 * replaying changes nothing about what shows automatically (issue 634).
 */
export default function GuideMenu(props: GuideMenuProps) {
  // The header stays mounted across client navigation, so without this key browser Back would carry an
  // open tour onto another page (as in `WelcomeDialog`).
  return <Menu key={usePathname()} {...props} />
}

function Menu({ steps, showTechnicianGuide, tour }: GuideMenuProps) {
  const { open, setOpen, wrapRef, triggerRef } = useHeaderMenu()
  const [touring, setTouring] = useState(false)
  const router = useRouter()
  const editing = !!tour && tour.editingGrants.length > 0

  const startTour = () => {
    // The menu item is about to go; the tour gives focus back to whatever holds it now.
    triggerRef.current?.focus()
    setOpen(false)
    // The header is kept across client navigation, so what it was given may be out of date (editing access
    // granted since). In one transition, the tour opens with what the refresh brings.
    startTransition(() => {
      router.refresh()
      setTouring(true)
    })
  }

  return (
    <div className="guide-menu" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="app-nav__link guide-menu__trigger"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Guide <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="user-menu__dropdown guide-menu__dropdown">
          <NewTabLink
            className="user-menu__item guide-menu__overview"
            href="/guide"
            name="Overview"
          />
          {steps.length > 0 && <div className="guide-menu__heading">Step by step</div>}
          {steps.map(({ label, href }) => (
            <NewTabLink
              key={href}
              className="user-menu__item guide-menu__step"
              href={href}
              name={label}
            />
          ))}
          {showTechnicianGuide && (
            <NewTabLink
              className="user-menu__item"
              href={TECHNICIAN_GUIDE_PATH}
              name="Technician guide"
            />
          )}
          {tour && (
            <button type="button" className="user-menu__item" onClick={startTour}>
              Take the guided tour again
            </button>
          )}
          <div className="guide-menu__note">
            <span aria-hidden="true">↗</span> Opens in a new tab, so you can keep working here.
          </div>
        </div>
      )}
      {tour && touring && (
        <Tour
          steps={[
            ...teacherSteps({ name: tour.name, header: tour.header }),
            ...(editing ? editingSteps(tour.editingGrants) : []),
          ]}
          finishLabel={editing ? EDITING_FINISH : TEACHER_FINISH}
          onClose={() => setTouring(false)}
        />
      )}
    </div>
  )
}
