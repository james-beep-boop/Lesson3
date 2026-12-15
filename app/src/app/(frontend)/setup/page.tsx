import { notFound } from 'next/navigation'

import { isSiteAdmin } from '@/access'
import { TimedText } from '@/components/Manage/LocalTime'
import { setupStatus } from '@/ingest/schoolSetup/status'
import { newestMaterialsDate } from '@/ingest/schoolSetup/installed'
import { appVersionLabel, currentAppVersion, releaseTagVersion } from '@/lib/appVersion'
import { collectBackupStatus } from '@/lib/backupStatus'
import { backupBrowserEnabled } from '@/lib/backupJobs'
import { requireUser } from '@/lib/session'
import { SetupSteps } from './SetupSteps'

export default async function SetupPage() {
  const { payload, user } = await requireUser()
  if (!isSiteAdmin(user)) notFound()
  const [settings, backups] = await Promise.all([
    payload.findGlobal({ slug: 'system-settings', depth: 0 }),
    collectBackupStatus(),
  ])
  const onlineSchool = settings.features?.onlineSchool === true
  const [status, creator, materialsDate] = await Promise.all([
    setupStatus(payload, settings),
    settings.setupBy
      ? payload.findByID({
          collection: 'users',
          id: settings.setupBy,
          depth: 0,
          disableErrors: true,
          select: { name: true },
        })
      : null,
    onlineSchool ? null : newestMaterialsDate(payload),
  ])
  const destinations = backups.statements.filter(
    ({ key }) => key === 'disk:freshness' || key === 'usb:freshness',
  )
  return (
    <SetupSteps
      status={status}
      school={settings.schoolName ?? null}
      code={settings.aresSchoolCode ?? null}
      installation={settings.installationId ?? null}
      version={appVersionLabel(currentAppVersion())}
      creator={creator?.name ?? null}
      setupAt={settings.setupAt ?? null}
      backupSetup={backupBrowserEnabled()}
      onlineSchool={onlineSchool}
      versions={{ materialsDate, appVersion: releaseTagVersion(currentAppVersion()) }}
      backups={
        <dl>
          {destinations.map(({ key, label, value }) => (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                <TimedText text={value} />
              </dd>
            </div>
          ))}
        </dl>
      }
      backupSummary={
        destinations
          .filter(({ state }) => state === 'ok')
          .map(({ label }) => label)
          .join(', ') || 'Check backup status'
      }
    />
  )
}
