import React from 'react'
import { notFound } from 'next/navigation'

import { requireUser } from '@/lib/session'
import { findReadablePlan } from '@/lib/readBundle'

/**
 * Sign-in and "does this lesson plan exist for you" checks for the lesson and compare pages, run
 * OUTSIDE their `loading.tsx` boundaries (issue 631).
 *
 * ⚑ Why here and not only in the pages: inside a loading boundary Next has already sent the page with
 * status 200 by the time the page calls `notFound()` or `redirect()`. A deleted or unknown plan must
 * stay a real 404, and a signed-out visitor a real redirect, so both are decided here first. The
 * pages keep their own checks; this costs one extra small read of the plan.
 */
export default async function LessonPlanLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const { payload, user } = await requireUser()
  if (!(await findReadablePlan(payload, { id, user }))) notFound()
  return children
}
