/**
 * The text above the upload form, shared by the direct page and the Manage row so the two cannot
 * drift. The form shows at every width, phones included (#791).
 */
export function UploadIntro({ siteAdmin }: { siteAdmin: boolean }) {
  return (
    <p>
      {siteAdmin
        ? 'Choose a ZIP, a folder or individual files. The site works out what each file is. You can upload lesson plans, presentations, their teacher aids and pictures, and other files together.'
        : 'Choose a ZIP, a folder or individual files. The site works out what each file is. For the subjects and grades you administer, you can accept releases that retire lessons and upload presentations, teacher aids and presentation pictures.'}
    </p>
  )
}
