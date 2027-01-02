import { PRODUCT_NAME } from '../../../lib/productName'
import type { StepGuide } from './stepGuide'

export const updateContentManager: StepGuide = {
  slug: 'update-server',
  title: `Update ${PRODUCT_NAME}`,
  intro: [
    `Put a newer version of ${PRODUCT_NAME} on the school server, from a phone or a USB stick. The school does not need the internet. Your lessons, accounts and messages stay.`,
    'You need to sign in as a Site administrator. The first step needs the internet, so do it before you go to the school.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Get the update files, where there is internet',
      who: ['site'],
      why: 'The school server may have no internet, so you bring the update with you.',
      parts: [
        {
          do: [
            'On a phone or computer with internet, open `https://github.com/james-beep-boop/Lesson3/releases/latest`.',
            'Under *Assets*, find the three files that start with `lesson3-offline-update-` and have `amd64` in the name. One ends in `.tar`, one in `.tar.sha256` and one in `.tar.sig`.',
            'Download all three. The `.tar` file is about 1.4 GB, so use Wi-Fi and wait until it finishes.',
            'Do not change the names of the files.',
          ],
          worked:
            'All three files are in your downloads, with the same version number in each name.',
        },
      ],
      more: [
        'Almost all school servers use the `amd64` files. A few small servers need `arm64`. If you choose the wrong kind, the update stops and nothing changes.',
        'If a name has (1) in it, you downloaded that file twice. Delete both copies and download it once more.',
      ],
    },
    {
      title: 'Check that the school is ready',
      who: ['site'],
      why: `Nobody can use ${PRODUCT_NAME} for a few minutes while it updates, and the server needs a working backup first.`,
      parts: [
        {
          do: [
            'Choose a quiet time. Ask teachers to save their work.',
            `Connect your phone or computer to the school Wi-Fi. Open ${PRODUCT_NAME} and sign in.`,
            `Open *Manage*, then *Update ${PRODUCT_NAME}*. Choose *Open update*.`,
            'Read the lines at the top. They show the version the school has now, and whether there is a recent backup.',
            "If teachers already have work here, make a USB backup now, every time you update. Plug in the school's USB backup drive. Open *Manage*, then *Backups*, and choose *Back up to USB*.",
          ],
          // Arrow 4 points to the lines at the top.
          picture: {
            file: 'ready.png',
            alt: `The top of the Update ${PRODUCT_NAME} page on a phone, with the installed version and Recent backup recorded.`,
          },
          worked:
            'The backup finishes without an error, and the update page says *Recent backup recorded*. At a brand-new school it can say *Check that backups are up to date*. You can carry on.',
        },
      ],
      more: [
        'If backups are not set up yet and teachers already have work here, set them up first in *Manage*, then *Backups*.',
        'At a brand-new school, with no work in it yet, update first. Then set up backups. The update makes its own backup on the server first.',
        `If *Manage* has no *Update ${PRODUCT_NAME}*, this server cannot be updated from a browser. See the *Technician guide*.`,
      ],
    },
    {
      title: 'Give the update to the server',
      who: ['site'],
      why: 'The server needs the three files. Send them from your phone, or plug in a USB stick.',
      parts: [
        {
          title: 'From your phone (or a laptop)',
          do: [
            'On the update page, go to *Send update files from this phone or computer*. Tap the button under *Update files*.',
            'Choose all three files together.',
            'Tap *Send files*.',
            'Keep the page open and the screen on until it says *Update files sent.* This can take 5 to 30 minutes. If it says that the upload paused, tap *Resume upload*.',
          ],
          // Arrows 1 and 3 point to the file button and Send files.
          picture: {
            file: 'send.png',
            alt: 'Send update files from this phone or computer, with the file button and Send files.',
          },
          worked:
            'The page says *Update files sent.* and lists the new version under *Phone or computer*.',
        },
        {
          title: 'From a USB stick',
          do: [
            'On a computer, make a folder on the stick called `ARES`. Inside it, make a folder called `lesson3-updates`. Copy the three files into that folder.',
            'Plug the stick into the school server.',
            'On the update page, tap *Look for updates*.',
          ],
          // Arrow 3 points to Look for updates.
          picture: {
            file: 'usb.png',
            alt: 'Look for updates, with a new version listed under USB key.',
          },
          worked: 'The new version is listed under *USB key*.',
        },
      ],
      more: [
        'If the page closes while it is sending, open it again and choose the same three files. It carries on where it stopped.',
        'On an Online school, you can choose *Check the internet* instead. The server then downloads the update itself.',
      ],
    },
    {
      title: 'Start the update',
      who: ['site'],
      why: 'The server checks that the update really comes from ARES, makes a backup, and then changes to the new version.',
      parts: [
        {
          do: [
            'Tap *Update to…* beside the new version. Wait while the server checks the files.',
            'Read the page, then type your sign-in password.',
            'Tap *Start update*.',
            'Leave the page open, and do not turn off the server. The page comes back by itself after a few minutes.',
          ],
          // Arrows 2 and 3 point to the password and Start update.
          picture: {
            file: 'start.png',
            alt: 'The page that asks for your sign-in password, with Start update.',
          },
          worked: 'The page says *Updated to* and the new version number.',
        },
      ],
      more: [
        `If the new version does not start, the server goes back to the old version by itself. The page then says that ${PRODUCT_NAME} went back and nothing was lost. You can keep teaching, and try again another day.`,
        'If the power goes off or the page shows another problem, see *Go back to the previous version* in the *Technician guide*.',
      ],
    },
    {
      title: 'Check that lessons still open',
      who: ['site'],
      why: 'Make sure teachers can work before you leave.',
      parts: [
        {
          do: [
            'Open *Lessons* and open a lesson plan you know.',
            'Choose *PDF* to open it. The first time after an update can take a little longer.',
            `Tell teachers that they can use ${PRODUCT_NAME} again.`,
          ],
          worked: 'The lesson and its PDF open.',
        },
      ],
      more: [
        'An update changes the program only. New lessons come in a separate ZIP. See *Upload lesson plans, presentations and documents* in *Manage lessons and the school server*.',
      ],
    },
    {
      title: 'Go back, only if the new version causes trouble',
      who: ['site'],
      why: 'This puts back the old version, and everything as it was just before the update. Work that teachers saved after the update is lost, so ask them first.',
      parts: [
        {
          do: [
            'On the update page, tap *Go back to version…*.',
            'Read the date. Type your sign-in password.',
            'Type `GO BACK`, then tap *Go back*.',
            'Leave the page open. After a minute or so, the sign-in page can open. Sign in again.',
          ],
          // Arrow 3 points to the GO BACK box.
          picture: {
            file: 'go-back.png',
            alt: 'The page that asks you to type GO BACK, and warns that newer work will be lost.',
          },
          worked: 'On the update page, *Installed version* shows the old version again.',
        },
      ],
    },
  ],
}
