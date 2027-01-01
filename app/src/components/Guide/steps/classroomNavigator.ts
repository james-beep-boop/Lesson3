import { CLASSROOM_APP_NAME, PRODUCT_NAME, SUITE_NAME } from '../../../lib/productName'
import type { StepGuide } from './stepGuide'

export const classroomNavigator: StepGuide = {
  slug: 'classroom-navigator',
  title: CLASSROOM_APP_NAME,
  intro: [
    `${CLASSROOM_APP_NAME} helps you teach a class, take attendance, give tests and see what your learners have learned.`,
    `${PRODUCT_NAME} and ${CLASSROOM_APP_NAME} together make ${SUITE_NAME}. You use the same account for both.`,
  ],
  steps: [
    {
      title: `Open ${CLASSROOM_APP_NAME}`,
      why: `Go from ${PRODUCT_NAME} to ${CLASSROOM_APP_NAME} to teach the lesson.`,
      parts: [
        {
          do: [
            'Choose your initials at the top right.',
            `Choose *Go to ${CLASSROOM_APP_NAME}*. It opens in a new tab.`,
            `In ${CLASSROOM_APP_NAME}, find your lesson. It has links back to its teaching materials here.`,
          ],
          // Arrows 1 and 2 point to the initials and Go to Classroom Navigator.
          picture: {
            file: 'go-to-navigator.png',
            alt: `The menu under the initials, with Go to ${CLASSROOM_APP_NAME}.`,
          },
          worked: `${CLASSROOM_APP_NAME} opens in a new tab. You do not need to sign in again.`,
        },
      ],
      more: [
        `If *Go to ${CLASSROOM_APP_NAME}* is grey, hold the pointer over it to read why. Usually you first need to finish setting up your account, for example by choosing your own password.`,
      ],
    },
  ],
}
