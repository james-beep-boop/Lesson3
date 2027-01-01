import { editLessonPlan } from './editLessonPlan'
import { editPresentation } from './editPresentation'
import { discuss } from './discuss'
import { manageColleagues } from './manageColleagues'
import type { StepGuide } from './stepGuide'

/** Every step-by-step page, for the generator and the tests. */
export const STEP_GUIDES: StepGuide[] = [
  editLessonPlan,
  editPresentation,
  discuss,
  manageColleagues,
]
