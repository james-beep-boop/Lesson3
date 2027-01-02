import type { StepGuide } from './stepGuide'

export const discuss: StepGuide = {
  slug: 'discuss',
  title: 'Discuss with colleagues',
  intro: [
    'Use Messages to write to one colleague. Use the forum to share a question or an idea with everyone.',
    'Do not write learners’ names or ID numbers in messages, notes or posts.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Send a message',
      why: 'A message lets you share a note with one colleague.',
      parts: [
        {
          do: [
            'Open *Messages* from the menu under your initials.',
            'Choose *New message*. Choose a person under *To*, write your message, then choose *Send*.',
            'From a lesson plan, choose *Share* or *More*, then *Message a colleague*, to attach that plan.',
          ],
          picture: {
            file: 'send-message.png',
            alt: 'Messages with a person selected and a message ready to send.',
          },
          worked: 'The message appears in Messages, and the page says *Message sent.*',
        },
      ],
    },
    {
      title: 'Reply to a message and check unread messages',
      why: 'Replies keep a conversation going, and the count shows when a message is waiting.',
      parts: [
        {
          do: [
            'Open *Messages* from the menu under your initials.',
            'Choose *Reply* on a message, write your reply, then choose *Send reply*.',
            'Look at the count on your initials to see unread messages.',
          ],
          picture: {
            file: 'reply-message.png',
            alt: 'The menu under your initials, with the unread count on the initials and on Messages.',
          },
          worked:
            'Your reply appears in Messages. Opening Messages marks the messages shown as read.',
        },
      ],
    },
    {
      title: 'Start a discussion',
      why: 'A discussion lets colleagues share ideas about a lesson or a question.',
      parts: [
        {
          do: [
            'Open *Discuss*.',
            'Choose *Start a discussion*.',
            'Write a title and your post, then choose *Post*.',
          ],
          picture: {
            file: 'start-discussion.png',
            alt: 'The Start a discussion form with title and post fields.',
          },
          worked: 'Your discussion opens with its title and post.',
        },
      ],
    },
    {
      title: 'Reply and edit your own post',
      why: 'A reply adds to a discussion. You can correct your own post soon after writing it.',
      parts: [
        {
          do: [
            'Open a discussion.',
            'Write your reply in the *Reply* box under the posts, then choose *Post reply*.',
            'To correct a post or reply you wrote, choose *Edit* within 15 minutes, make the change and save it.',
          ],
          picture: {
            file: 'reply-discussion.png',
            alt: 'A discussion post with its Edit button, and the Reply box with Post reply under it.',
          },
          worked: 'Your reply appears in the discussion. An edited post shows *Edited*.',
        },
      ],
    },
    {
      title: 'Add a lesson reference',
      why: 'A reference shows which lesson or slide your post is about.',
      parts: [
        {
          do: [
            'In the discussion form, choose *Add lesson reference*.',
            'Find a lesson by title, then choose *Add reference* beside the version you want.',
            'If you like, choose *Which lesson?* or *Which slide?*, then choose up to three tags.',
          ],
          picture: {
            file: 'add-reference.png',
            alt: 'Add lesson reference with a lesson, optional lesson or slide choice, and tags.',
          },
          worked:
            'The lesson or presentation appears under your post. Your lesson, slide and tag choices appear with it when selected.',
        },
      ],
    },
    {
      title: 'Keep a note for later',
      why: 'A private note helps you remember something to share when you have time.',
      parts: [
        {
          do: [
            'On a lesson plan page, open a lesson and choose *Note for later*.',
            'Choose a tag or write a few words, then choose *Save*.',
            'Later, open *Discuss* and find *Notes for later*. The number beside *Discuss* is how many notes are waiting.',
            'Choose *Post to forum*, add a title or change the text if you like, then choose *Post*.',
          ],
          picture: {
            file: 'note-for-later.png',
            alt: 'A saved note under Notes for later with its Post to forum button.',
          },
          worked: 'The note moves to Posted notes, and its discussion opens.',
        },
      ],
    },
    {
      title: 'See what teachers discuss and change most',
      why: 'These lists help you see the lesson topics and changes teachers share most often.',
      parts: [
        {
          do: [
            'Open *Discuss*, then choose *Most discussed* to see lessons with the most discussion.',
            'Choose *Most edited* to see what teachers change most.',
            'Choose a subject, grade, period or reason to make the Most edited list shorter, then choose *Show*.',
          ],
          picture: {
            file: 'most-edited.png',
            alt: 'The Most edited page with its filters and lesson plan and presentation sections.',
          },
          worked:
            'The list shows lesson plans and presentations that teachers changed in the most saved versions.',
        },
      ],
    },
  ],
}

/** Keep the steps that work when a Site administrator switches Discussions off. */
export function discussGuideForForumState(forumEnabled: boolean): StepGuide {
  if (forumEnabled) return discuss
  return {
    ...discuss,
    steps: discuss.steps.filter(
      (step) =>
        step.title.startsWith('Send a message') ||
        step.title.startsWith('Reply to a message') ||
        step.title.startsWith('See what teachers discuss'),
    ),
  }
}
