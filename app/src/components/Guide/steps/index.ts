import { editLessonPlan } from './editLessonPlan'
import { editPresentation } from './editPresentation'
import { discuss } from './discuss'
import { addTeachers } from './addTeachers'
import { manageColleagues } from './manageColleagues'
import { manageServer } from './manageServer'
import { updateContentManager } from './updateContentManager'
import { classroomNavigator } from './classroomNavigator'
import type { StepGuide } from './stepGuide'

/** Every step-by-step page, for the generator and the tests. */
export const STEP_GUIDES: StepGuide[] = [
  editLessonPlan,
  editPresentation,
  discuss,
  addTeachers,
  manageColleagues,
  manageServer,
  updateContentManager,
  classroomNavigator,
]
