import type { StepGuide } from './stepGuide'

export const classroomNavigator: StepGuide = {
  slug: 'classroom-navigator',
  title: 'Classroom Navigator',
  intro: [
    'Classroom Navigator helps you teach a class, take attendance, give tests and see what your learners have learned.',
    'Content Manager and Classroom Navigator together make Boresha Learning. You use the same account for both.',
  ],
  steps: [
    {
      title: 'Open Classroom Navigator',
      why: 'Go from Content Manager to Classroom Navigator to teach the lesson.',
      parts: [
        {
          do: [
            'Choose your initials at the top right.',
            'Choose *Go to Classroom Navigator*. It opens in a new tab.',
            'In Classroom Navigator, find your lesson. It has links back to its teaching materials here.',
          ],
          // Arrows 1 and 2 point to the initials and Go to Classroom Navigator.
          picture: {
            file: 'go-to-navigator.png',
            alt: 'The menu under the initials, with Go to Classroom Navigator.',
          },
          worked: 'Classroom Navigator opens in a new tab. You do not need to sign in again.',
        },
      ],
      more: [
        'If *Go to Classroom Navigator* is grey, hold the pointer over it to read why. Usually you first need to finish setting up your account, for example by choosing your own password.',
      ],
    },
  ],
}
