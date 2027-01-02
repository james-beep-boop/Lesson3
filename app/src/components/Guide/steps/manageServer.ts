import { PRODUCT_NAME } from '../../../lib/productName'
import type { StepGuide } from './stepGuide'

export const manageServer: StepGuide = {
  slug: 'manage-server',
  title: 'Manage lessons and the school server',
  intro: [
    'Use *Manage* to add lesson materials, choose which version teachers see, get back something deleted by mistake, and look after the school server.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Upload lesson plans, presentations and documents',
      who: ['sga', 'site'],
      why: 'Add new ARES materials, or newer copies of materials you already have.',
      parts: [
        {
          do: [
            'Open *Manage*, then *Upload lesson plans, presentations and documents*.',
            'Choose the ZIP or files you were given. On a phone, connect to the school Wi-Fi first.',
            'Choose *Upload and review*. Keep the page open while the files are sent. Nothing is added yet.',
            'Read the report. Answer every question in the *Decide before importing* box. If some lesson plans or presentations have changed, it asks whether to replace them, add them as a new version, or leave them as they are.',
            'Enter your password if asked. Then choose the *Import* button, which shows how many files will be added.',
          ],
          // Arrow 1 points to the section heading.
          picture: {
            file: 'upload.png',
            alt: 'The Upload lesson plans, presentations and documents section in Manage.',
          },
          worked: 'A report lists what was added and anything that needs fixing.',
        },
      ],
    },
    {
      title: 'Review a saved version and make it Official',
      who: ['sga', 'site'],
      why: 'The Official version is the one teachers see first. You decide when an edited version is ready.',
      parts: [
        {
          do: [
            'Open the lesson plan, then open *Versions & details*. Choose the button with the number of versions, such as *2 versions*, to list them.',
            'Open the version you want to review. Use *Compare* to see what changed.',
            'When it is ready, choose *Make Official* and confirm.',
          ],
          // Arrow 3 points to Make Official.
          picture: {
            file: 'make-official.png',
            alt: 'A saved version of a sample lesson plan with the Make Official button.',
          },
          worked: 'The version is marked *Official*. The version it replaced is kept.',
        },
      ],
      more: [
        'To make a saved presentation version Official, open it from *Manage*, then *Presentations*, and choose *Make Official*.',
        'Teachers can mark a version they like with a star. It does not change which version is Official.',
      ],
    },
    {
      title: 'Get back something deleted by mistake',
      who: ['sga', 'site'],
      why: 'Deleted lesson plans, presentations and versions are kept for 30 days.',
      parts: [
        {
          do: [
            'Open *Manage*, then *Recently deleted*.',
            'Tick what you want back.',
            'Choose *Restore selected*.',
          ],
          // Arrow 3 points to Restore selected.
          picture: {
            file: 'recently-deleted.png',
            alt: 'Recently deleted with a sample deleted version ticked and Restore selected.',
          },
          worked: 'The item leaves the list and is back where it was.',
        },
      ],
    },
    {
      title: 'Check that backups are working',
      who: ['site'],
      why: 'A backup lets the technician bring back your school’s lessons if the server breaks.',
      parts: [
        {
          do: [
            'Open *Manage*, then *Backups*.',
            'Read the *Status* of each line, starting with *Disk backup*. The limit is one week for disk and online copies and 30 days for USB, unless your technician changes it.',
            'If the server has just been switched on, give it time to make the next backup. If a line is red or says *Overdue*, tell your technician.',
          ],
          // Arrows 1 and 2 point to the section and the Disk backup line.
          picture: {
            file: 'backups.png',
            alt: 'The Backups section in Manage.',
          },
          worked: 'The *Disk backup* line says *Up to date*.',
        },
      ],
      more: [
        `*Installation status* shows whether the services on the server are working. The version of ${PRODUCT_NAME} is at the bottom of the menu under your initials.`,
        `If browser updates are switched on for your server, *Update ${PRODUCT_NAME}* is under *Server*. Ask your technician before you update. See the *Technician guide*.`,
      ],
    },
    {
      title: 'Turn Discussions on or off',
      who: ['site'],
      why: 'Your school decides whether teachers can use Discussions.',
      parts: [
        {
          do: [
            'Open *Manage*, then *School name and features*.',
            'Tick or untick *Discussions enabled*.',
            'Choose *Save changes*. Enter your password, then choose *Save settings*.',
          ],
          // Arrow 2 points to Discussions enabled.
          picture: {
            file: 'features.png',
            alt: 'School name and features, with the Discussions enabled checkbox.',
          },
          worked: 'A message says *Discussions switched on* or *Discussions switched off*.',
        },
      ],
    },
  ],
}
