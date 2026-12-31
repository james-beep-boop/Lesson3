import type { StepGuide } from './stepGuide'

export const editLessonPlan: StepGuide = {
  slug: 'edit-lesson-plan',
  title: 'Edit a lesson plan',
  intro: [
    'These steps show how to change the words in a lesson plan and save your own version. The version you opened does not change.',
    'You need a computer to edit a lesson plan.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Open the lesson plan',
      why: 'This takes you to the page where you can change the words.',
      parts: [
        {
          do: [
            'Open *Lessons*, open the strand and choose the lesson plan.',
            'Choose *Edit*. If you already have a draft of this version, the button says *Continue editing*.',
            'If you have a draft, a box shows what you changed. Choose *Edit my draft*. If the box has no such button, follow step 5.',
          ],
          picture: {
            file: 'open.png',
            alt: 'The buttons on a lesson plan’s page. An arrow points to Edit.',
          },
          worked:
            'The editing page opens, with *Save as new version* and *Save as draft* at the top. You can use them once you change something.',
        },
      ],
      more: [
        'You see only the parts you may change.',
        'If there is no *Edit* button, you do not have editing access for that subject and grade.',
      ],
    },
    {
      title: 'Change the words',
      why: 'This is where you correct a mistake or make a lesson clearer.',
      parts: [
        {
          do: [
            'Beside *Lessons*, choose the number of the lesson. The lesson opens.',
            'Click in the box you want to change, such as *Overview*, and type.',
            'Press Enter to start a new paragraph.',
            'To make a bullet, start a new line with `- ` (a hyphen and a space).',
          ],
          picture: {
            file: 'change.png',
            alt: 'The editing page. One arrow points to the number of lesson 1. Another points to the Overview box, which has a paragraph and two bullets.',
          },
          worked:
            'Your words are in the box, and the note under the title says *Draft saved automatically*.',
        },
      ],
      more: [
        'There is no other formatting. You cannot make words bold, italic or underlined.',
        'The Word and PDF files are made from these boxes, so change the words here, not in a Word file.',
      ],
    },
    {
      title: 'Check your work',
      why: 'A preview shows how the lesson plan will look before you save it.',
      parts: [
        {
          do: [
            'Choose *Preview* at the top of the page.',
            'Choose *Quick preview ↗* to check the words.',
            'Or choose *Formatted PDF ↗* to see the pages as they will print.',
            'Close the preview tab to go back to your changes.',
          ],
          picture: {
            file: 'preview.png',
            alt: 'The Preview menu, open. Arrows point to Preview, Quick preview and Formatted PDF.',
          },
          worked: 'The preview opens in a new tab. It includes the changes you have not saved yet.',
        },
      ],
      more: [
        'If the plan has more than one document, *Formatted PDF ↗* lists them. Choose the one you want to check.',
      ],
    },
    {
      title: 'Save your work in one of two ways',
      why: 'Save a draft if you want to finish later, or save a new version when you are ready.',
      parts: [
        {
          title: 'To finish later: Save as draft',
          do: [
            'Choose *Save as draft*.',
            'If you are an administrator, a box opens first. It says that a draft keeps only your wording. Changes to structure, rubrics and answer keys are lost.',
            'To save only your wording, choose *OK*. To keep the other changes too, choose *Cancel*, then save a new version instead.',
          ],
          picture: {
            file: 'save-draft.png',
            alt: 'The buttons at the top of the editing page. An arrow points to Save as draft.',
          },
          worked:
            'Editing closes, and a note says *Your draft is saved until* and a date. Only you can see the draft. It does not make a new version.',
        },
        {
          title: 'When you are ready: Save as new version',
          do: [
            'Choose *Save as new version*. A box opens and asks *Why did you change it?*',
            'If you like, choose up to three of *Mistake*, *Unclear*, *Too long* and *Idea*. You do not have to answer.',
            'If you like, write a short note. Do not write learners’ names or ID numbers.',
            'Choose *Save as new version* in the box.',
            'Another box may open: *This save affects these documents*. Read the list, then choose *Confirm and save version*. Your version is not saved until you do.',
          ],
          picture: {
            file: 'save-version.png',
            alt: 'The box that asks why you changed it. Arrows point to the four reasons, the note and Save as new version.',
          },
          worked:
            'Your new version opens with its own number, such as *v1.0.1*. The version you started from has not changed.',
        },
      ],
      more: [
        'A draft is kept for 30 days after you last worked on it.',
        'Your reason helps ARES decide what to fix. People who can edit this subject and grade can read your note.',
        '*Cancel* in the box goes back to your changes without saving.',
      ],
    },
    {
      title: 'Go back to your draft later',
      why: 'You can carry on from where you stopped.',
      parts: [
        {
          do: [
            'Open *Manage*.',
            'Under *Lesson plans*, open *Your drafts*.',
            'Choose *Continue editing* beside your draft. If the button says *Open to copy*, choose that.',
            'A box shows what you changed. Choose *Edit my draft*. If the box has no such button, do lines 5 to 7 instead.',
            'Copy the words you need from the box. Paste them somewhere safe, such as a Word document.',
            'Choose *Discard draft and edit original*, then *Discard draft*. This deletes the draft, so copy your words first.',
            'The editing page opens with the saved plan. Paste your words where you want them.',
          ],
          picture: {
            file: 'drafts.png',
            alt: 'Your drafts in Manage. One arrow points to the Your drafts heading. Another points to Continue editing beside a draft.',
          },
          worked: 'The editing page is open, with your words in it.',
        },
      ],
      more: [
        '*Open to copy* means that the lesson plan or the app has changed since you saved your draft, so the draft cannot be put back for you. The box may also show changes that someone else made.',
        'If you do not want to delete the draft yet, choose *Exit edit mode* in the box. The draft stays in *Your drafts*.',
        'You can also open the lesson plan again. While you have a draft of the version on the page, *Edit* says *Continue editing*.',
        '*Discard draft and edit original* deletes your draft. It asks you first, because you cannot get the draft back.',
      ],
    },
    {
      title: 'Compare your version with another one',
      why: 'This shows exactly which words are different.',
      parts: [
        {
          do: [
            'Open the lesson plan from *Lessons*, then open *Versions & details*.',
            'Choose *Compare*.',
            'Choose the two versions at the top of the page.',
            'Choose a part in the list to go to that change.',
          ],
          picture: {
            file: 'compare.png',
            alt: 'Two versions side by side. Arrows point to the version boxes and to the list of changed parts.',
          },
          worked: 'Words that were taken out are red. Words that were added are green.',
        },
      ],
      more: [
        '*Compare* shows only when the plan has more than one version.',
        'Turn off *Changes only* to read both versions in full.',
      ],
    },
    {
      title: 'Favourite your version',
      why: 'A star makes your version quick to find when you teach.',
      parts: [
        {
          do: [
            'On the lesson plan’s page, open *Versions & details*. Choose the button with the number of versions, such as *2 versions*, then choose your version.',
            'Choose *☆ Favourite* at the top of the page.',
            'Open *Lessons* and choose *My favourites*.',
            'Choose the plan with your version number, such as *v1.0.1 (pinned)*.',
          ],
          picture: {
            file: 'favourite.png',
            alt: 'My favourites on the Lessons page. One arrow points to My favourites. Another points to a lesson plan marked v1.0.1 (pinned).',
          },
          worked: 'Your own version opens, and its star is filled.',
        },
      ],
      more: [
        'With editing access, the star stays on the version you chose, even when a different version becomes Official.',
        'Your favourites are private.',
      ],
    },
    {
      title: 'Download or share your version',
      why: 'Take a copy to class, or let a colleague read it.',
      parts: [
        {
          do: [
            'Open your version, as in step 7.',
            'Choose *PDF* to read or print it, or *Word* to download a Word copy.',
            'To share it, choose *Share*.',
            'Choose *Message a colleague*. A message form opens.',
            'In *To*, choose your colleague’s name.',
            'Write your message, then choose *Send*.',
          ],
          picture: {
            file: 'share.png',
            alt: 'The Share menu, open on a lesson plan’s page. Arrows point to PDF, Share and Message a colleague.',
          },
          worked:
            'The PDF opens in a new tab, and the Word copy is in your downloads. After you choose *Send*, the page says *Message sent.* The message has a link to your version.',
        },
      ],
      more: [
        'A teacher without editing access who opens the link sees the Official version. To show them yours, give them the PDF or Word copy.',
      ],
    },
  ],
}
