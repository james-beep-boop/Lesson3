import type { StepGuide } from './stepGuide'

export const editPresentation: StepGuide = {
  slug: 'edit-presentation',
  title: 'Edit a presentation',
  intro: [
    'These steps show how to change the words in a presentation and save your own version. The version you opened does not change.',
    'A computer is easier, but you can also edit a presentation on a phone.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Open the presentation',
      why: 'This takes you to the page where you can change the words.',
      parts: [
        {
          do: [
            'Open *Lessons*, open the strand and choose the lesson plan.',
            'Find the lesson’s row. At the end of the row, choose *Presentation*. On a phone, this button is a small picture of a screen.',
            'Choose *Edit presentation*.',
            'If you already have a draft, a box shows what you changed. Choose *Edit my draft*.',
            'If the box has no such button, copy the words you need and paste them somewhere safe. Then choose *Discard draft and edit original*, then *Discard draft*. This deletes the draft.',
          ],
          picture: {
            file: 'open.png',
            alt: 'A lesson’s row with its Presentation menu open. Arrows point to Presentation and Edit presentation.',
          },
          worked:
            'The editing page opens, with *Save as new version* and *Save as draft* at the top. You can use them once you change something.',
        },
      ],
      more: [
        'If there is no *Edit presentation*, you do not have editing access for that subject and grade.',
        'A lesson with no presentation has nothing at the end of its row.',
        '*Edit presentation* opens the version the menu shows. To go on from a version you saved before, open *Manage*, then *Presentations*, then *Your saved versions*. Choose *Continue editing* beside it.',
      ],
    },
    {
      title: 'Pick a slide',
      why: 'You change one slide at a time.',
      parts: [
        {
          title: 'On a computer',
          do: [
            'Choose a slide in the list on the left.',
            'For the parts that are not on one slide, choose *About this lesson* at the top of the list.',
            'To go to the slide before or after, choose *Previous* or *Next* above the big slide.',
          ],
          picture: {
            file: 'pick.png',
            alt: 'The editing page. One arrow points to slide 3 in the list on the left. Another points to Next, above the big slide.',
          },
          worked: 'The slide shows large in the middle, with its number above it.',
        },
        {
          title: 'On a phone',
          do: [
            'Choose a slide in the list across the top. Move the list with your finger to see the rest of it.',
            'Or choose *Previous* or *Next* below the list.',
          ],
          picture: {
            file: 'pick-phone.png',
            alt: 'The editing page on a phone. The slide list runs across the top, with the slide below it. An arrow points to slide 3 in the list.',
          },
          worked: 'The slide shows below the list. The boxes you can change are below the slide.',
        },
      ],
    },
    {
      title: 'Change the words',
      why: 'This is where you correct a mistake or make a slide clearer.',
      parts: [
        {
          do: [
            'Choose one of the three tabs. *Teacher notes* is what you do and say, and students do not see it. *Words on the slide* is what students see. *Details* is only for reading.',
            'Click in a box and type.',
            'Look at the big slide. It is a quick preview, and it follows as you type.',
          ],
          picture: {
            file: 'words.png',
            alt: 'A slide with new words in its title. One arrow points to the three tabs. Another points to the Title box.',
          },
          worked:
            'When you change *Words on the slide*, your new words show on the big slide. The note under the presentation’s name says *Draft saved automatically*.',
        },
      ],
      more: [
        'The quick preview is close to the real slide, but not exactly the same.',
        'A table is edited as a table, with one box for each cell.',
        'Slide order, pictures and links come from ARES. Nobody can add, remove or move them here.',
        'The minutes and the time note are in *Words on the slide*, but they show only in the teacher notes. Minutes are whole numbers, 0 or more.',
      ],
      table: {
        head: ['What you can change', 'Editing access', 'Administrators'],
        rows: [
          ['Words on each slide and its speaker notes', 'Yes', 'Yes'],
          ['Answer notes (such as LOOK FOR), the summary answers and minutes', 'No', 'Yes'],
          ['A check’s question, options and correct answer', 'No', 'No, fixed by ARES'],
          ['Slide order, pictures and links', 'No', 'No, fixed by ARES'],
        ],
      },
    },
    {
      title: 'See the real slide',
      why: 'This shows the slide exactly as it will download, and finds text that does not fit.',
      parts: [
        {
          do: [
            'Choose *Show real slide* below the big slide. It takes up to a minute.',
            'Choose *Open the real slide ↗*. The slide opens in a new tab. Close that tab to go back to your changes.',
            'Read the notes below the slide. If you see *Fix these before saving*, fix what is listed there. If text doesn’t fit, make it shorter. Then choose *Show real slide* again.',
            'If you see *Worth checking*, read those notes too. They do not stop you from saving, and you may not need to change anything.',
          ],
          picture: {
            file: 'real-slide.png',
            alt: 'The big slide with its buttons below it. An arrow points to Show real slide.',
          },
          worked:
            'The real slide opens, and the page does not say *Fix these before saving*. If there are no notes at all, the page says *Everything fits. Nothing to fix.*',
        },
      ],
      more: [
        'You cannot save a new version if your changes add text that doesn’t fit. The app lists what to fix.',
        'If some text already did not fit before your changes, you can still save. But nobody can download your version until that text fits, so make it shorter too.',
        'The notes cover the whole presentation, not only the slide you are looking at.',
        'You may also see *Other notes from the builder*. If one of them stops you from saving, the app tells you when you save.',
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
            'If you are an administrator, a box opens first. It says that a draft keeps only your wording. Changes to answer notes, summary answers and minutes are lost.',
            'To save the draft without those changes, choose *OK*. To keep them too, choose *Cancel*, then save a new version instead.',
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
            'If the box says *Not saved. Fix these first*, choose *Cancel*. Make the text on the list shorter, then save again.',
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
        'To go on with your draft, open *Manage*, then *Presentations*, then *Your drafts*. Choose *Continue editing* beside it.',
        'A draft is kept for 30 days after you last worked on it.',
        'Your reason helps ARES decide what to fix. People who can open your version can read your note.',
        'A presentation has its own version numbers, separate from the lesson plan’s.',
      ],
    },
    {
      title: 'Favourite your version',
      why: 'A star makes your version quick to find when you teach.',
      parts: [
        {
          do: [
            'After you save, your new version is on the page. Choose the star *☆* beside its name.',
            'To do this later, open *Manage*, then *Presentations*, then *Your saved versions*. Choose *☆ Favourite* beside your version.',
          ],
          picture: {
            file: 'favourite.png',
            alt: 'The name of a saved presentation version, v1.0.1. An arrow points to the filled star beside the name.',
          },
          worked: 'The star is filled: *★*.',
        },
      ],
      more: [
        'With editing access, the star stays on the version you chose, even when a different version becomes Official.',
        'You can have one star for each presentation. A star on another version moves it.',
        '*☆ Favourite* in the lesson’s *Presentation* menu puts the star on the version the menu shows. That is usually the Official version, not yours.',
        'Your favourites are private.',
      ],
    },
    {
      title: 'Download your version and present it',
      why: 'Take your own version to class.',
      parts: [
        {
          do: [
            'Open the lesson plan from *Lessons*.',
            'At the end of the lesson’s row, choose *Presentation*.',
            'Find *Your favourite* and your version’s number. Beside it, choose *PowerPoint* to present or *PDF* to read or print.',
            'If there is no *Your favourite*, look at the version number at the top of the menu. If it is your version’s number, choose *PPTX* or *PDF* under *DOWNLOAD*.',
            'Open the file from your downloads. In PowerPoint, start the slide show.',
          ],
          picture: {
            file: 'present.png',
            alt: 'The Presentation menu on a lesson’s row. Arrows point to Presentation and to Your favourite, version 1.0.1, with its PDF and PowerPoint buttons.',
          },
          worked: 'Your own version shows, with the words you changed.',
        },
      ],
      more: [
        'You can also download from your version’s own page. Choose *Download PowerPoint* or *Download PDF* at the top.',
        'The *PDF* and *PPTX* buttons under *DOWNLOAD* are for the version at the top of the menu. That is usually the Official version. *Your favourite* shows only when your star is on a different version.',
        'Your teacher notes are in the PowerPoint file, under each slide.',
      ],
    },
  ],
}
