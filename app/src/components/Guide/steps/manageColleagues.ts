import type { StepGuide } from './stepGuide'

export const manageColleagues: StepGuide = {
  slug: 'manage-colleagues',
  title: 'Manage colleagues',
  intro: [
    'Use *Manage* to help colleagues sign in and give them the access they need.',
    'A number in a red circle on a picture is the number of the line it goes with. Choose a picture to see it full size.',
  ],
  steps: [
    {
      title: 'Approve new accounts',
      who: ['site'],
      why: 'Approving a new account lets the person sign in.',
      parts: [
        {
          do: [
            'Open *Manage*, then *Waiting for you*. This box appears when there is something to review.',
            'Tick the people marked *New account* whose accounts you want to approve.',
            'Choose *Approve selected*. This also approves any editing requests shown for the people you ticked.',
            'Use *Approve all* only if you want to approve every account and editing request shown.',
          ],
          // Arrows 2 and 3 point to a new account checkbox and Approve selected.
          picture: {
            file: 'approve-accounts.png',
            alt: 'Waiting for you, with a new account ticked and Approve selected below the list.',
          },
          worked: 'The approved accounts leave *Waiting for you*. Those people can now sign in.',
        },
      ],
    },
    {
      title: 'Add people and print a sign-in sheet',
      who: ['site'],
      why: 'You can create accounts for colleagues and give them codes to use at first sign-in.',
      parts: [
        {
          do: [
            'Open *Manage*, then *School name and features*. Check that *School address for teachers* is the address teachers can open on the school Wi-Fi. If it is blank, the sheet uses the address you opened *Manage* at.',
            'Open *Add people* in *Manage*.',
            'Under *Type them in*, enter each person’s first name, last name and email. Use *+ Add another person* for another row.',
            'If you have a list in a spreadsheet, save it as a CSV file and use *Or choose a file*. The file can hold up to 500 people and needs the headings *First name*, *Last name* and *Email*. You can also include *Password*.',
            'Leave the password blank for each person who needs a sign-in code. If you enter a password, use at least eight characters and give it to that person privately.',
            'Choose *Add people* to save the accounts.',
            'On the *Teacher sign-in sheet*, choose *Print sign-in sheet* or *Download as CSV* before you close it. Give each person their code and the sign-in instructions on the sheet.',
          ],
          // Arrow 7 points to Print sign-in sheet on the open sheet.
          picture: {
            file: 'sign-in-sheet.png',
            alt: 'A teacher sign-in sheet with sample names and the Print sign-in sheet and Download as CSV buttons.',
          },
          worked:
            'The report counts the accounts ready to use and the accounts with codes. It lists any rows to fix. The sheet lists the people who need codes.',
        },
      ],
    },
    {
      title: 'Review editing requests and change editing access',
      who: ['sga', 'site'],
      why: 'Give teachers permission to edit lesson materials for a subject and grade, or take that permission away.',
      parts: [
        {
          do: [
            'In *Manage*, open *Waiting for you* if requests are waiting. Subject-grade administrators see requests for the subjects and grades they manage.',
            'Choose *Review requests* by the teacher’s name.',
            'Tick the subjects and grades you want to approve. Choose *Approve* with the number of ticked requests, or choose *Refuse all* to refuse every request shown for that teacher. If you are a Site administrator and the person is marked *New account*, choosing *Approve* also approves their account.',
            'To give or take away access directly, use a computer. Open *Roles & Access* in *Manage*.',
            'Choose the box for the subject and grade. Its details open below the table.',
            'Under *Give editing access to*, type the person’s name or email. Check their email, choose the person and select *Add*.',
            'To take away editing access, choose *Remove* beside the person under *Can edit*. Check the person and confirm.',
          ],
          // Arrows 6 and 7 point to the add form and a Remove button under Can edit.
          picture: {
            file: 'editing-access.png',
            alt: 'Roles & Access for one subject and grade, with Give editing access to and Remove under Can edit.',
          },
          worked:
            'Requests you approved or refused leave *Waiting for you*. The *Can edit* list for the subject and grade shows who has editing access after your changes.',
        },
      ],
    },
    {
      title: 'Hand administration to another person',
      who: ['sga'],
      why: 'Hand over your subject and grade when someone else is ready to manage it.',
      parts: [
        {
          do: [
            'On a computer, open *Manage*, then *Roles & Access*.',
            'Choose the box for your subject and grade.',
            'Choose *Change administrator*. If the button is missing, first give someone editing access for that subject and grade.',
            'Choose someone from the list of people who already have editing access there.',
            'Choose *Hand over*. Check the person and confirm. You will keep editing access there. Only a Site administrator can give you administration access again.',
          ],
          // Arrows 4 and 5 point to the person list and Hand over.
          picture: {
            file: 'hand-over.png',
            alt: 'The person list and Hand over button for one subject and grade in Roles & Access.',
          },
          worked: 'A message names the new administrator and says you have editing access there.',
        },
      ],
    },
    {
      title: 'Make a password reset without email',
      who: ['site'],
      why: 'Help someone choose a new password when they cannot get a reset email.',
      parts: [
        {
          do: [
            'Open *Manage* at the address teachers use on the school Wi-Fi.',
            'Open *People* and choose the person’s row. Check their email address.',
            'Under *Account*, choose *Make a password reset*. If the row says *Has not signed in*, look for *New sign-in code* under *Access* to replace a lost code. If the row says *Sign-in disabled*, the reset button is hidden.',
            'On a phone connected to the school Wi-Fi, the person can scan the QR code with their camera. The QR code works for 60 minutes.',
            'To use the short code, the person opens *Forgot password?* on the sign-in page. They enter their email and the *Code from your administrator*, then choose *Continue*. The code works for 15 minutes and stops working after five wrong tries.',
            'You can also choose *Copy link*. If the link does not copy, select the link in the box and copy it. Give the link to the person privately. It works for 60 minutes.',
            'After using any one of these, the person enters a new password and chooses *Set new password*.',
          ],
          // Arrows 4, 5 and 6 point to the QR code, the short code and Copy link.
          picture: {
            file: 'password-reset.png',
            alt: 'A password reset for a sample person with a QR code, short code and Copy link.',
          },
          worked:
            'You see *Password reset for* followed by the person’s name. After they set a new password, they can sign in with it.',
        },
      ],
    },
    {
      title: 'Change a person’s access',
      who: ['site'],
      why: 'Give a colleague access to edit or manage specific subjects and grades, or to manage the whole site.',
      parts: [
        {
          do: [
            'On a computer, open *Manage*, then *People*.',
            'Choose the person’s row and check their email address. If they were given a sign-in code, wait for them to sign in before changing access.',
            'Under *Access*, tick *Site administrator* to let the person manage the whole site. Leave it unticked to set access for individual subjects and grades.',
            'For each subject and grade, choose *Can edit* or *Administers*. Choose *—* to remove their access there. If you appoint a new administrator, the previous administrator keeps editing access there.',
            'Choose *Save access*. If you changed *Site administrator*, check the person’s name and confirm.',
          ],
          // Arrows 3, 4 and 5 point to Site administrator, an access choice and Save access.
          picture: {
            file: 'save-access.png',
            alt: 'Access choices by subject and grade, the Site administrator checkbox and Save access.',
          },
          worked: 'A message says *Saved access for* followed by the person’s name.',
        },
      ],
    },
  ],
}
