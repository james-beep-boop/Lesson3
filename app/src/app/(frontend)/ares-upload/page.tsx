import { notFound } from 'next/navigation'

import { canImportDecks, isSiteAdmin } from '@/access'
import { backgroundStatus } from '@/ingest/aresUpload/backgroundJobs'
import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import { requireUser } from '@/lib/session'

import { UploadForm } from './UploadForm'
import { UploadIntro } from './UploadIntro'

export const metadata = { title: 'Upload lesson plans, presentations and documents' }

export default async function AresUploadPage() {
  const { user } = await requireUser()
  if (!canImportDecks(user)) notFound()

  return (
    <article className="guide ares-upload">
      <PageHeader
        title="Upload lesson plans, presentations and documents"
        actions={<PageBackLink href="/manage" label="Back to Manage" />}
      />
      <UploadIntro siteAdmin={isSiteAdmin(user)} />
      <UploadForm earlierUpload={Boolean(backgroundStatus(Number(user.id), null))} />
    </article>
  )
}
