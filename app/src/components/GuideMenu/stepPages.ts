import type { User } from '@/payload-types'

/**
 * The step-by-step Guide pages in the Guide menu, in menu order (issue 1448). Add a page with one line:
 * its label, its path, and who may see it. The "Step by step" heading shows once a user has one.
 */
export const STEP_PAGES: { label: string; href: string; visibleTo: (user: User) => boolean }[] = []
