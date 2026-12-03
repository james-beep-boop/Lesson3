import { notFound } from 'next/navigation'

import { canImportDecks, isSiteAdmin } from '@/access'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import { requireUser } from '@/lib/session'

import { UploadForm } from './UploadForm'

export default async function AresUploadPage() {
  const { user } = await requireUser()
  if (!canImportDecks(user)) notFound()

  return (
    <article className="guide ares-upload">
      <PageHeader
        title="Upload ARES files"
        actions={<PageBackLink href="/admin" label="Back to Manage" />}
      />
      <p>
        {isSiteAdmin(user)
          ? 'Choose a ZIP, a folder or individual files. You can upload lesson plans, presentations, their teacher aids and pictures, and other files together.'
          : 'Choose a ZIP, a folder or individual files. You can upload presentations, teacher aids and presentation pictures for the subjects and grades you administer.'}
      </p>
      <p className="ares-upload__phone">Use a wider screen to check and import the files.</p>
      <UploadForm />
    </article>
  )
}
