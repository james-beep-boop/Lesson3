/**
 * The text above the upload form, shared by the direct page and the Manage row so the two cannot
 * drift. The phone note is shown alone on a narrow screen, where `UploadForm` is hidden.
 */
export function UploadIntro({ siteAdmin }: { siteAdmin: boolean }) {
  return (
    <>
      <p>
        {siteAdmin
          ? 'Choose a ZIP, a folder or individual files. You can upload lesson plans, presentations, their teacher aids and pictures, and other files together.'
          : 'Choose a ZIP, a folder or individual files. For the subjects and grades you administer, you can accept releases that retire lessons and upload presentations, teacher aids and presentation pictures.'}
      </p>
      <p className="ares-upload__phone">Use a wider screen to check and import the files.</p>
    </>
  )
}
