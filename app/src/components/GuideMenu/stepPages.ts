import type { User } from '@/payload-types'
import { adminAudience } from '@/components/Guide/availability'
import { CLASSROOM_APP_NAME, PRODUCT_NAME } from '@/lib/productName'
import { updateBrowserEnabled } from '@/lib/updateJobs'

/**
 * The step-by-step Guide pages in the Guide menu, in menu order (issue 1448). Add a page with one line:
 * its label, its path, and who may see it. The "Step by step" heading shows once a user has one.
 * Written out here, not read from `Guide/steps`, because every page loads this menu and not the steps.
 * `tests/unit/stepGuides.spec.tsx` checks that they match.
 */
export const STEP_PAGES: {
  label: string
  href: string
  visibleTo: (user: User, flags: { classroomManager: boolean }) => boolean
}[] = [
  { label: 'Edit a lesson plan', href: '/guide/edit-lesson-plan', visibleTo: () => true },
  { label: 'Edit a presentation', href: '/guide/edit-presentation', visibleTo: () => true },
  { label: 'Discuss with colleagues', href: '/guide/discuss', visibleTo: () => true },
  {
    label: 'Add teachers',
    href: '/guide/add-teachers',
    visibleTo: (user) => adminAudience(user) === 'site',
  },
  {
    label: 'Manage colleagues',
    href: '/guide/manage-colleagues',
    visibleTo: (user) => adminAudience(user) !== undefined,
  },
  {
    label: 'Manage lessons and the school server',
    href: '/guide/manage-server',
    visibleTo: (user) => adminAudience(user) !== undefined,
  },
  {
    label: `Update ${PRODUCT_NAME}`,
    href: '/guide/update-server',
    visibleTo: (user) => adminAudience(user) === 'site' && updateBrowserEnabled(),
  },
  {
    label: CLASSROOM_APP_NAME,
    href: '/guide/classroom-navigator',
    visibleTo: (_user, { classroomManager }) => classroomManager,
  },
]
