import type { StepGuide } from './stepGuide'

export const addTeachers: StepGuide = {
  slug: 'add-teachers',
  title: 'Add teachers',
  intro: [
    'Every teacher needs an account to sign in. There are three ways to give one. Choose the way that suits each teacher. You can mix them.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Choose how each teacher gets their first password',
      who: ['site'],
      why: 'Pick the way that is easiest for your teachers before you start.',
      parts: [
        {
          do: [
            'Open *Manage*, then *School name and features*.',
            'Check *School address for teachers*. It must be the address teachers can open on the school Wi-Fi. The sign-in sheet and its QR code use it. If it is blank, they use the address you opened *Manage* at.',
            'Use the table under *More detail* to choose a way for each teacher.',
          ],
          // Arrow 2 points to the School address for teachers box.
          picture: {
            file: 'school-address.png',
            alt: 'School name and features, with the School address for teachers box.',
          },
          worked: 'The address is the one teachers type, or scan, on the school Wi-Fi.',
        },
      ],
      more: [
        'A sign-in code is eight letters and numbers, such as `K7MP3QXR`. It works once, for 14 days. The teacher uses it as their password the first time, then chooses their own password.',
        'The QR code on the sign-in sheet only opens the school address. It does not sign anyone in.',
        'After a teacher has signed in, a forgotten password is fixed with *Make a password reset*. See *Manage colleagues* in the Guide menu.',
      ],
      table: {
        head: ['Way', 'Good for', 'What the teacher does'],
        rows: [
          [
            'Sign-in code on a printed sheet',
            'Many teachers at once, for example in a staff meeting',
            'Scans the QR code or types the address, signs in with their email and the code, then chooses a password',
          ],
          [
            'A password you type',
            'One or two teachers you can tell in private',
            'Signs in with their email and that password',
          ],
          [
            'The teacher creates their own account',
            'Teachers who join later',
            'Chooses *Create an account* on the sign-in page, then waits for you to approve it',
          ],
        ],
      },
    },
    {
      title: 'Add teachers and print a sign-in sheet',
      who: ['site'],
      why: 'Make accounts for your teachers yourself, and give each one a way to sign in.',
      parts: [
        {
          title: 'Type in the teachers',
          do: [
            'Open *Manage*, then *Add people*.',
            'Under *Type them in*, enter each teacher’s first name, last name and email. Choose *+ Add another person* for the next teacher. If you already have a list in a CSV or Excel file, see *More detail* below.',
            'For a sign-in code, leave *Password* blank. For a password you choose, type at least eight characters, and tell the teacher in private.',
            'If you typed passwords and want each teacher to change theirs, tick *Ask them to choose their own password when they first sign in*.',
            'Choose *Add people*.',
          ],
          // Arrows 3 and 5 point to a blank Password box and the Add people button.
          picture: {
            file: 'add-people.png',
            alt: 'Add people with two sample teachers typed in, one password left blank.',
          },
          worked:
            'A report says how many accounts are ready to use and how many have sign-in codes. It lists any rows to fix.',
        },
        {
          title: 'Print the sign-in sheet',
          do: [
            'When some teachers get codes, the *Teacher sign-in sheet* opens.',
            'Choose *Print sign-in sheet*, or *Download as CSV*, before you close it. The codes cannot be shown again.',
            'Give each teacher the sheet, or their line of it. The steps for the teacher are at the top.',
          ],
          // Arrow 2 points to Print sign-in sheet.
          picture: {
            file: 'sign-in-sheet.png',
            alt: 'A teacher sign-in sheet with sample names, codes, the QR code and Print sign-in sheet.',
          },
          worked:
            'Each teacher can sign in with their email and code, and then chooses their own password.',
        },
      ],
      more: [
        'To add teachers from a CSV or Excel (.xlsx) file, leave the boxes under *Type them in* blank. Choose the file under *Or choose a file*, then choose *Add people*. You can add up to 500 people at a time.',
        'In the file, put First name, Last name, Email and, if you like, Password in that order. A heading row is optional. A teacher with no password in the file gets a sign-in code.',
        'If your list is an old Excel file (.xls), open it in Excel and save it as an Excel Workbook (.xlsx) first.',
        'Everyone you add starts as a Teacher. To give editing access, see *Manage colleagues* in the Guide menu.',
        'If a teacher loses their code, open *People*, choose their row and choose *New sign-in code*.',
      ],
    },
    {
      title: 'Approve teachers who created their own account',
      who: ['site'],
      why: 'A teacher who creates their own account cannot sign in until you approve it.',
      parts: [
        {
          do: [
            'Open *Manage*. *Waiting for you* shows a number when someone is waiting.',
            'Check the name and email. Tick each person marked *New account* that you know.',
            'Choose *Approve selected*.',
          ],
          // Arrows 2 and 3 point to a New account checkbox and Approve selected.
          picture: {
            file: 'approve-accounts.png',
            alt: 'Waiting for you, with a sample new account ticked and Approve selected.',
          },
          worked: 'The account leaves *Waiting for you*. That teacher can now sign in.',
        },
      ],
      more: [
        'If your school has email, you can let teachers confirm their own account with a link instead. In *School name and features*, change *New accounts are confirmed by*.',
      ],
    },
  ],
}
