import type { User } from '@/payload-types'
import { manageColleaguesAudience } from '@/components/Guide/availability'

/**
 * The step-by-step Guide pages in the Guide menu, in menu order (issue 1448). Add a page with one line:
 * its label, its path, and who may see it. The "Step by step" heading shows once a user has one.
 * Written out here, not read from `Guide/steps`, because every page loads this menu and not the steps.
 * `tests/unit/stepGuides.spec.tsx` checks that they match.
 */
export const STEP_PAGES: { label: string; href: string; visibleTo: (user: User) => boolean }[] = [
  { label: 'Edit a lesson plan', href: '/guide/edit-lesson-plan', visibleTo: () => true },
  { label: 'Edit a presentation', href: '/guide/edit-presentation', visibleTo: () => true },
  { label: 'Discuss with colleagues', href: '/guide/discuss', visibleTo: () => true },
  {
    label: 'Manage colleagues',
    href: '/guide/manage-colleagues',
    visibleTo: (user) => manageColleaguesAudience(user) !== undefined,
  },
]
