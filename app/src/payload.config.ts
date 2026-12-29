import { PRODUCT_NAME, SUITE_NAME } from './lib/productName'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sql } from 'drizzle-orm'
import { bigint, check, integer, pgTable, text } from 'drizzle-orm/pg-core'
import { nodemailerAdapter } from '@payloadcms/email-nodemailer'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import path from 'path'
import { buildConfig, type Payload } from 'payload'
import { fileURLToPath } from 'url'
import sharp from 'sharp'

import { Users } from './collections/Users'
import { setupStepsEndpoints } from './endpoints/setupSteps'
import { setupTeachingMaterialsTask } from './jobs/setupTeachingMaterials'
import { aresUploadTask } from './jobs/aresUpload'
import { schoolSetupEndpoint } from './endpoints/schoolSetup'
import { copiedServerEndpoints } from './endpoints/copiedServer'
import { updateJobsEndpoints } from './endpoints/updateJobs'
import { backupJobsEndpoints } from './endpoints/backupJobs'
import { BackupJobs } from './collections/BackupJobs'
import { ClassroomKeys } from './collections/ClassroomKeys'
import { Subject } from './collections/Subject'
import { SubjectGrade } from './collections/SubjectGrade'
import { Decks } from './collections/Decks'
import { DeckVersions } from './collections/DeckVersions'
import { LessonPlans } from './collections/LessonPlans'
import { LessonBundleVersions } from './collections/LessonBundleVersions'
import { SupportingFiles, setSupportingFileDirectory } from './collections/SupportingFiles'
import { FAVORITE_TARGET_CHECK, Favorites } from './collections/Favorites'
import { EDIT_RECOVERY_CHECKS, EditRecovery } from './collections/EditRecovery'
import { SystemSettings } from './globals/SystemSettings'
import { Messages } from './collections/Messages'
import { EditingAccessRequests } from './collections/EditingAccessRequests'
import { DiscussionTopics } from './collections/DiscussionTopics'
import { DiscussionReplies } from './collections/DiscussionReplies'
import { DiscussionParticipation } from './collections/DiscussionParticipation'
import { FeedbackNotes } from './collections/FeedbackNotes'
import { UsageCounts, UsageSeen } from './collections/UsageCounts'
import {
  generateVersionArtifactTask,
  JOB_QUEUE_PROCESSING_ORDER,
} from './jobs/generateVersionArtifact'
import { emailVersionArtifactTask } from './jobs/emailVersionArtifact'
import { purgeDeletedItemsTask } from './jobs/purgeDeletedItems'
import { expireEditRecoveryTask } from './jobs/expireEditRecovery'
import { messagePingTask } from './jobs/messagePing'
import { passwordResetEmailTask } from './jobs/passwordResetEmail'
import { accountConfirmationEmailTask } from './jobs/accountConfirmationEmail'
import { prewarmDeckArtifacts, prewarmDeckArtifactsTask } from './jobs/prewarmDeckArtifacts'
import { enqueueWarmLessonPlans, warmLessonPlansTask } from './jobs/warmLessonPlans'
import { recoverInterruptedJobs } from './jobs/interruptedJobs'
import { fillJobSlots, stopJobsOnShutdown } from './jobs/runner'
import { clearArtifactsForNewRender } from './generator/artifactCache'
import { GENERATOR_RENDER_VERSION } from './generator/renderVersion'
import { DECK_RENDER_VERSION } from './decks/renderVersion'
import { usageCountsTask } from './jobs/usageCounts'
import { markCountingStarted } from './lib/usageCounts'
import { isSiteAdmin, staffUser } from './access'
import { applyGeneratedSurfacePolicy } from './access/generatedSurfaces'
import { isPublicLibraryEnabled, publicLibraryBootRefusal } from './lib/publicLibrary'
import { firstUserBootRefusal, isUndefinedTableError } from './lib/publicPosture'
import { ensureInstallationIdForPush } from './lib/identity/installationId'
import { isCopiedServer } from './lib/copiedServer'
import { positiveIntEnv } from './lib/env'
import { queryCountLogger, watchRequestQueries } from './lib/queryCount'
import { emailOutcomeTable, recordingEmailOutcomes } from './lib/emailOutcome'
import { buildSmtpTransportOptions } from './lib/smtpTransport'
import {
  deletedFileCleanupTable,
  deletedFilesTable,
  deletedItemsTable,
} from './lib/deletedItemsSchema'
import { deletedItemsRetentionDays } from './lib/deletedItemsRetention'
import { supportingFilesStorageTable } from './lib/supportingFileStorage'
import { markOwnEndpoints } from './lib/restBodyLimit'
import {
  resourceLibraryFileEndpoint,
  resourceLibraryListEndpoint,
} from './endpoints/resourceLibrary'
import { recentlyDeletedEndpoints } from './endpoints/recentlyDeleted'
import { replacedItemsEndpoints } from './endpoints/replacedItems'
import { managePanelEndpoints } from './endpoints/managePanels'
import { serverTimeEndpoint } from './endpoints/serverTime'
import { classroomKeyEndpoints } from './endpoints/classroomKey'
import { classroomMeEndpoint } from './endpoints/classroomMe'
import { classroomContentEndpoints } from './endpoints/classroomContent'
import { classroomFeedbackNotesEndpoint } from './endpoints/classroomFeedbackNotes'
import { classroomStaffEndpoints } from './endpoints/classroomStaff'
import { deletedStaffTable } from './lib/deletedStaff'
import { officialHistoryTable } from './lib/officialHistory'
import { usageCsvEndpoint, usageReportEndpoint } from './endpoints/usageReport'
import { gettingStartedEndpoint } from './endpoints/gettingStarted'
import { uploadAresFilesEndpoint, uploadAresFilesStatusEndpoint } from './endpoints/uploadAresFiles'
import {
  downloadPlanDecksEndpoint,
  planDecksDownloadedEndpoint,
  preparePlanDecksEndpoint,
} from './endpoints/downloadPlanDecks'
import { emailPlanDecksEndpoint } from './endpoints/emailVersion'
import { SITE_ICONS } from './app/siteIcons'
import { robotsMetadata } from './lib/searchEngineIndexing'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

// Auth-token signing / session integrity depend on this secret. An empty secret silently
// weakens that, so fail fast at server runtime in production rather than booting with a
// blank shared secret. The check is SKIPPED during `next build` (NEXT_PHASE), where this
// config is imported for static page-data collection with NODE_ENV=production but WITHOUT
// the runtime env injected (secrets arrive at container runtime via --env-file). Dev/test
// still default to '' so the app boots without env wiring.
const payloadSecret = process.env.PAYLOAD_SECRET || ''
const isNextBuild = process.env.NEXT_PHASE === 'phase-production-build'
if (process.env.NODE_ENV === 'production' && !isNextBuild && !payloadSecret) {
  throw new Error(
    'PAYLOAD_SECRET is required in production (refusing to boot with an empty secret).',
  )
}

// Email adapter is opt-in via env so the app boots (console fallback) without SMTP
// creds. When SMTP_HOST is set (runtime .env), real mail is sent — e.g. password
// resets, which otherwise only log "Email attempted without being configured".
// skipVerify keeps app boot decoupled from SMTP reachability; delivery is tested
// separately. Port 465 = implicit TLS; anything else (e.g. 587) = STARTTLS.
const smtpPort = Number(process.env.SMTP_PORT) || 465
// Time limits on each send (lib/smtpTransport.ts): a dead mail server must fail fast, not hold up
// the job runner that PDF exports also use.
const smtpTransportOptions = buildSmtpTransportOptions({
  host: process.env.SMTP_HOST,
  port: smtpPort,
  user: process.env.SMTP_USER,
  pass: process.env.SMTP_PASS,
})
// Every send records whether email is getting through, for Manage → System (`lib/emailOutcome.ts`).
const email = process.env.SMTP_HOST
  ? recordingEmailOutcomes(
      await nodemailerAdapter({
        defaultFromName: process.env.EMAIL_FROM_NAME || SUITE_NAME,
        defaultFromAddress:
          process.env.EMAIL_FROM_ADDRESS || process.env.SMTP_USER || 'no-reply@localhost',
        skipVerify: true,
        transportOptions: smtpTransportOptions,
      }),
    )
  : undefined

const jobLimit = positiveIntEnv('JOBS_AUTORUN_LIMIT', 2)

/**
 * Queue the start-up warm scan. After the cache was emptied, a waiting scan would resume after the
 * plans it already visited and leave them cold, and `enqueueWarmLessonPlans` keeps a waiting scan;
 * so queue a scan from the first plan as well. Plans both scans visit are cache hits the second time.
 */
async function warmAfterBoot(payload: Payload, cacheEmptied: boolean): Promise<void> {
  if (cacheEmptied) {
    try {
      await payload.jobs.queue({
        task: 'warmLessonPlans',
        queue: 'default',
        input: { renderVersion: GENERATOR_RENDER_VERSION },
      })
    } catch (err) {
      payload.logger.error({ err }, 'warmLessonPlans restart failed')
    }
    const { docs } = await payload.find({
      collection: 'decks',
      where: { officialVersion: { exists: true } },
      select: { officialVersion: true },
      depth: 0,
      pagination: false,
      overrideAccess: true,
    })
    await prewarmDeckArtifacts(payload, {
      versions: docs.flatMap((deck) =>
        deck.officialVersion
          ? [
              typeof deck.officialVersion === 'number'
                ? deck.officialVersion
                : deck.officialVersion.id,
            ]
          : [],
      ),
    })
  }
  await enqueueWarmLessonPlans(payload)
}

export default buildConfig({
  email,
  // Read-only proof-of-concept library: authenticated users may list/serve PDFs from the one
  // PDF_LIBRARY_DIR mount. The endpoint itself owns the filesystem boundary; no collection or
  // database row is created, and the app has no upload/delete surface.
  // Plus the Manage page's wrong-clock check (Site-Admin-only; `endpoints/serverTime.ts`), and the
  // lesson plan page's all-presentations ZIP (`endpoints/downloadPlanDecks.ts`: POST prepares, GET
  // downloads) and its email (`endpoints/emailVersion.ts`, issue 654).
  endpoints: [
    ...copiedServerEndpoints,
    ...backupJobsEndpoints,
    ...updateJobsEndpoints,
    ...recentlyDeletedEndpoints,
    // Manage → Replaced plans and presentations (issue 770; Site-Admin-only).
    ...replacedItemsEndpoints,
    // Manage panels that read their rows when first opened (issue 958).
    ...managePanelEndpoints,
    resourceLibraryListEndpoint,
    resourceLibraryFileEndpoint,
    serverTimeEndpoint,
    usageReportEndpoint,
    usageCsvEndpoint,
    gettingStartedEndpoint,
    uploadAresFilesEndpoint,
    uploadAresFilesStatusEndpoint,
    ...setupStepsEndpoints,
    preparePlanDecksEndpoint,
    downloadPlanDecksEndpoint,
    planDecksDownloadedEndpoint,
    emailPlanDecksEndpoint,
    // Classroom Navigator's "who is this?" (issue 1088, docs/CLASSROOM-MANAGER-API.md §4.3).
    classroomMeEndpoint,
    ...classroomStaffEndpoints,
    ...classroomContentEndpoints,
    // A note for later from Classroom Navigator (issue 1294, contract §6a).
    classroomFeedbackNotesEndpoint,
    // Classroom Navigator's school key (issue 1090, contract §7).
    ...classroomKeyEndpoints,
  ],
  // Absolute base URL. Setting it makes Payload add it to the CSRF allowlist, which then
  // requires cookie-auth requests to carry a matching Origin OR a `Sec-Fetch-Site` header
  // — browsers that send neither on same-origin GETs (e.g. older Safari) get bounced back
  // to login. So we default it to '' (empty → NOT pushed to csrf → cookie auth works for
  // all browsers; CSRF is still covered by the SameSite=Lax cookie). The reset-email link
  // base comes from ADMIN_URL instead (see Users auth). A public HTTPS host may set
  // SERVER_URL to opt into strict CSRF. Must be '' (not undefined) — undefined still gets
  // pushed to csrf. See docs/DECISIONS.md.
  serverURL: process.env.SERVER_URL || '',
  // Structured logging (Payload's logger is pino → JSON). Level is env-tunable (LOG_LEVEL, default
  // 'info'); errors are logged through this stream WITH context (e.g. export-job failures, see
  // jobs/generateVersionArtifact). In the container the log stream is bounded + rotated by Docker's
  // json-file driver (docker-compose.yml); durable cross-deploy archival is a noted follow-up.
  // See docs/OPS.md "Structured logging".
  logger: { options: { level: process.env.LOG_LEVEL || 'info' } },
  admin: {
    user: Users.slug,
    // Payload's account avatar defaults to GRAVATAR — an external image fetch that both violates
    // the strict CSP (img-src 'self', proxy.ts) and leaks a hash of every admin's email to a
    // third party. 'default' renders Payload's built-in initials avatar instead; the app's own nav
    // avatar (AppNav) was always initials-based. Surfaced by the Phase 5 A3 browser check.
    avatar: 'default',
    // One look everywhere (operator, 2026-10-25): the App pages were only ever built light, so
    // the editors are pinned light too instead of following the device's dark mode. Payload's default
    // ('all') switched to dark on a dark-mode device, so the site flipped between themes page to page.
    theme: 'light',
    // Use the product name in the admin: titleSuffix sets the browser tab; the Icon
    // graphic replaces the nav mark. `icons` replaces Payload's default light and dark favicons
    // with the same tab icon the App uses (see app/siteIcons.ts). (The login-page Logo graphic is
    // gone — /admin/login now redirects to the single frontend login, so it was never seen.)
    meta: {
      titleSuffix: ` · ${PRODUCT_NAME}`,
      icons: SITE_ICONS,
      // Payload's default is already 'noindex, nofollow'; this lets SEARCH_ENGINE_INDEXING=1 drop it
      // (issue 873). The config module runs when the server starts, so it reads the runtime env.
      ...robotsMetadata(),
    },
    components: {
      graphics: {
        Icon: '@/components/Brand/Icon#default',
      },
      // Wall-clock backstop that reliably logs out an idle/backgrounded tab at the token
      // deadline (Payload's single-timer auto-logout is unreliable when suspended).
      providers: [
        '@/components/IdleLogout#default',
        {
          path: '@/components/DeleteConfirmationCopy#DeleteConfirmationCopy',
          clientProps: { retentionDays: deletedItemsRetentionDays },
        },
      ],
      // Top-of-page header carrying the SAME user menu as the frontend (username · Lessons ·
      // logout · avatar), so both surfaces match. Payload's own nav logout is hidden in
      // custom.scss for one logout everywhere. See src/components/AdminHeaderMenu.
      header: ['@/components/AdminHeaderMenu#default'],
      views: {
        // Teachers are excluded from /admin (SPEC §2): an authenticated non-admin who reaches the
        // panel is redirected to The App home instead of the hard "no admin access" error.
        unauthorized: { Component: '@/components/AdminUnauthorizedRedirect#default' },
        // (ONE login form: /admin/login → the frontend /login via a redirect in next.config.ts,
        // which fires at the routing layer before the admin routes resolve — so it can't 404.)
        // Payload has no home page of its own here: Manage is the frontend page `/manage` (issue 1116).
        dashboard: { Component: '@/components/RedirectToManage#default' },
      },
    },
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },
  // Order here drives the admin nav order (groups appear by first-seen): Lesson plans →
  // Curriculum (Supporting files, Subjects, Subject Grades) → Users. See each collection's admin.group.
  collections: [
    LessonPlans,
    LessonBundleVersions,
    SupportingFiles,
    Decks,
    DeckVersions,
    Subject,
    SubjectGrade,
    // Payload matches custom collection endpoints before its native auth endpoints.
    { ...Users, endpoints: [schoolSetupEndpoint, ...(Users.endpoints || [])] },
    Favorites,
    Messages,
    EditingAccessRequests,
    BackupJobs,
    EditRecovery,
    // Discussions (`docs/archive/DESIGN-discussions-2026-10-09.md`): gated by the `forumEnabled` setting.
    DiscussionTopics,
    DiscussionReplies,
    DiscussionParticipation,
    // Private notes to post to Discussions later (issue 1194), off when the forum is.
    FeedbackNotes,
    // Usage counts by week, with no names (issue 877; `lib/usageCounts.ts`).
    UsageCounts,
    UsageSeen,
    // Classroom Navigator's school key: a program's key, not a person (issue 1090).
    ClassroomKeys,
  ],
  // The project's FIRST global (Manage → System, 2026-08-21): this installation's runtime capability
  // flags, Site-Admin-only, sitting inside the deploy-time env ceilings rather than replacing them.
  // See `globals/SystemSettings.ts` and `docs/archive/DESIGN-system-panel-2026-08-21.md`.
  globals: [SystemSettings],
  // Jobs Queue (SPEC §9/§11; readiness #1) — heavy export generation runs async + throttled.
  // Defining a task creates the `payload-jobs` collection (a schema migration). The in-process
  // `autoRun` cron picks up enqueued jobs on the long-running app container (NOT for serverless,
  // per installed-source guidance — fine on the Rock). `JOBS_AUTORUN_LIMIT` is the GLOBAL concurrency
  // cap on heavy conversions: at most this many run at once regardless of how many users enqueued.
  // Payload's `deleteJobOnComplete` defaults to TRUE and is not overridden here, so SUCCEEDED jobs
  // are removed; jobs that exhaust their retries are retained for diagnosis. (Corrected 2026-07-20 —
  // this comment previously claimed completed jobs were kept, which is not what the default does.)
  // Periodic cleanup of retained failures is a follow-up. Cadence/limit are env-tunable for the
  // host's CPU/Gotenberg budget.
  jobs: {
    tasks: [
      generateVersionArtifactTask,
      emailVersionArtifactTask,
      expireEditRecoveryTask,
      purgeDeletedItemsTask,
      messagePingTask,
      passwordResetEmailTask,
      accountConfirmationEmailTask,
      prewarmDeckArtifactsTask,
      warmLessonPlansTask,
      setupTeachingMaterialsTask,
      aresUploadTask,
      usageCountsTask,
    ],
    // LOCK DOWN the job surface (Payload's defaults are permissive). Without this, the
    // `run` endpoint defaults to `() => true` (callable UNAUTHENTICATED), and `queue`/`cancel`
    // default to any-logged-in-user. Restrict all three to Site Admins. This does NOT affect
    // the system path: the export endpoint's `payload.jobs.queue(...)` and the `autoRun` runner
    // both use the Local API's default `overrideAccess: true`, so access control is bypassed for
    // them — only EXTERNAL REST callers are gated.
    access: {
      run: ({ req }) => isSiteAdmin(staffUser(req.user)),
      queue: ({ req }) => isSiteAdmin(staffUser(req.user)),
      cancel: ({ req }) => isSiteAdmin(staffUser(req.user)),
    },
    // The above gates the job-system endpoints, but the `payload-jobs` collection itself ships
    // with NO access block → it falls back to Payload's `defaultAccess` (any authenticated user),
    // so a Teacher could `POST /api/payload-jobs` to enqueue `generateVersionArtifact` with an
    // arbitrary input, bypassing the export endpoint's read-gate + rate-limit. Lock the collection's REST
    // CRUD: nobody creates/updates/deletes jobs over the API (the system writes via overrideAccess
    // / direct DB), and only Site Admins may read them.
    // ⚑ The task `schedule` ALSO makes Payload generate a `payload-jobs-stats` global (scheduler
    // metadata) with default any-signed-in-user access. No option here can reach it — it is added
    // during sanitization — so it is closed on the built config by `applyGeneratedSurfacePolicy`
    // (access/generatedSurfaces.ts, applied at the end of this file). Audit F-C22-001, 2026-10-24.
    jobsCollectionOverrides: ({ defaultJobsCollection }) => ({
      ...defaultJobsCollection,
      access: {
        ...defaultJobsCollection.access,
        read: ({ req }) => isSiteAdmin(staffUser(req.user)),
        create: () => false,
        update: () => false,
        delete: () => false,
      },
    }),
    // `-queue` sorts queue names descending, so `interactive` precedes `default`. Keep this order
    // pinned in payloadJobQueuePriority.spec.ts: adding a queue name can change priority silently.
    // Every slot serves both queues, so a requested download goes to the next free slot.
    processingOrder: ({ allQueues }) => (allQueues ? JOB_QUEUE_PROCESSING_ORDER : 'createdAt'),
    // Starts the waiting jobs itself, checking for a copied server before each one (jobs/runner.ts).
    shouldAutoRun: fillJobSlots(jobLimit),
    autoRun: [
      {
        cron: process.env.JOBS_AUTORUN_CRON || '*/3 * * * * *', // every 3s (6-field: leading seconds)
        allQueues: true,
        limit: jobLimit,
      },
    ],
  },
  editor: lexicalEditor(),
  // GraphQL is unused — this app's API is REST + custom endpoints. Disable it to shrink the recon
  // surface (introspection + the internal schema build). NOTE: the generated POST route handler
  // does NOT honour this flag at runtime, so the two `app/(payload)/api/graphql*` route files are
  // ALSO deleted; requests then fall through to the REST catch-all and 404. See DECISIONS 2026-06-26.
  graphQL: {
    disable: true,
  },
  secret: payloadSecret,
  // Public-posture boot guard (Phase 5 A5): with SERVER_URL set and ZERO users, Payload's
  // unauthenticated first-register would hand Site Admin to the first visitor (verified live
  // 2026-07-05) — refuse to boot instead. The count is skipped when it can't be taken (the very
  // first migrate runs before the users table exists — enforcement must not brick schema
  // creation). Escape hatch for one deliberate bootstrap boot: ALLOW_FIRST_USER_BOOTSTRAP=1.
  // Decision logic + rationale: lib/publicPosture.ts; runbook: docs/OPS.md "Going public".
  onInit: async (payload) => {
    // ⚑ FIRST, and deliberately so. This check needs no database, and the user-count block below
    // RETURNS EARLY when the users table does not exist yet (the very first migrate). Ordering it
    // after that would mean a fresh deployment — the one most likely to have the misconfiguration —
    // boots straight past it. Decision logic + rationale: lib/publicLibrary.ts.
    const publicLibraryRefusal = publicLibraryBootRefusal({
      enabled: isPublicLibraryEnabled(),
      serverUrl: process.env.SERVER_URL,
    })
    if (publicLibraryRefusal) throw new Error(publicLibraryRefusal)
    // QUERY_COUNT=1 only (timing runs on throwaway databases): one log line per request with its
    // SQL query count. Off, this returns at once (lib/queryCount.ts).
    watchRequestQueries(payload.logger)

    await setSupportingFileDirectory(payload)
    let userCount: number | null = null
    try {
      userCount = (await payload.count({ collection: 'users' })).totalDocs
    } catch (error) {
      // The very first migration runs before the users table exists. That specific PostgreSQL
      // condition is expected; every other count failure must abort boot or public posture would
      // silently lose its first-user protection during a database/network fault.
      if (isUndefinedTableError(error)) return
      throw error
    }
    const refusal = firstUserBootRefusal({
      serverUrl: process.env.SERVER_URL,
      userCount,
      allowBootstrap: process.env.ALLOW_FIRST_USER_BOOTSTRAP === '1',
    })
    if (refusal) throw new Error(refusal)
    // Only in the app's own server: a `payload run` script also comes here, while the app may be
    // running jobs. Next sets NEXT_RUNTIME; scripts do not have it. A failure stops this start, and the
    // next request tries again.
    if (process.env.NEXT_RUNTIME === 'nodejs') {
      await recoverInterruptedJobs(payload)
      stopJobsOnShutdown(payload)
    }
    // Every new record is stamped with this installation's id (`fields/identity.ts`). A push-built
    // dev/test database has no settings row until something writes one; production never needs this.
    await ensureInstallationIdForPush(payload)
    // The week usage counting began (issue 877): screens show "no data" before it. Only the first
    // write stays; a failure is logged and the nightly job tries again.
    await markCountingStarted(payload).catch((err) =>
      payload.logger.error({ err }, 'Could not record when usage counting started'),
    )
    // An update that changes how documents are made leaves every prepared copy unusable; empty them
    // first so the warm job below has room to prepare them again (issue 1054). A failed clear may
    // still have deleted some, so it restarts the scan too.
    const cleared = await clearArtifactsForNewRender(
      `generator ${GENERATOR_RENDER_VERSION}, deck ${DECK_RENDER_VERSION}`,
    ).then(
      (done) => {
        if (done) payload.logger.info('Render versions changed: emptied prepared documents')
        return done
      },
      (err) => {
        payload.logger.warn({ err }, 'Could not empty prepared documents from an older render')
        return true
      },
    )
    if (!(await isCopiedServer(payload))) void warmAfterBoot(payload, cleared)
  },
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: postgresAdapter({
    pool: {
      connectionString: process.env.DATABASE_URI || '',
    },
    // Undefined (no Drizzle logger, as before) unless QUERY_COUNT=1, when it counts each request's
    // SQL queries for the timing script (lib/queryCount.ts, issue 948).
    logger: queryCountLogger(),
    // Register the rate limiter's `rate_limit_counters` table (lib/rateLimit.ts) in the drizzle schema.
    // It is NOT a Payload collection (limiter bookkeeping, not domain content), but it MUST be in the
    // model so DEV/TEST `push` creates + keeps it. Without this, push treats the migration-created table
    // as unmanaged and DROPS it → test:int fails with "relation rate_limit_counters does not exist" (CI
    // caught exactly this). In PRODUCTION push is off (migrate mode), so migration 20260629_213000 is
    // what creates it there; this hook keeps push and migrate consistent. Columns mirror that migration.
    beforeSchemaInit: [
      ({ schema }) => ({
        ...schema,
        tables: {
          ...schema.tables,
          rate_limit_counters: pgTable('rate_limit_counters', {
            bucket_key: text('bucket_key').primaryKey(),
            window_start: bigint('window_start', { mode: 'number' }).notNull(),
            count: integer('count').notNull(),
          }),
          // The supporting files storage key (lib/supportingFileStorage.ts), for the same reason:
          // migration 20261129_120000 creates it in production, and push must create and keep it.
          supporting_files_storage: supportingFilesStorageTable,
          recently_deleted: deletedItemsTable,
          recently_deleted_files: deletedFilesTable,
          recently_deleted_file_cleanup: deletedFileCleanupTable,
          // Whether email is failing (lib/emailOutcome.ts); migration 20261211_210000 in production.
          email_outcome: emailOutcomeTable,
          deleted_staff: deletedStaffTable,
          official_history: officialHistoryTable,
        },
      }),
    ],
    // Keep the migration-owned checks in the schema used by dev/test push as well.
    afterSchemaInit: [
      ({ schema, extendTable }) => {
        extendTable({
          table: schema.tables.edit_recovery,
          extraConfig: () =>
            Object.fromEntries(
              Object.values(EDIT_RECOVERY_CHECKS).map(({ name, expression }) => [
                name,
                check(name, sql.raw(expression)),
              ]),
            ),
        })
        extendTable({
          table: schema.tables.favorites,
          extraConfig: () => ({
            [FAVORITE_TARGET_CHECK.name]: check(
              FAVORITE_TARGET_CHECK.name,
              sql.raw(FAVORITE_TARGET_CHECK.expression),
            ),
          }),
        })
        return schema
      },
    ],
  }),
  sharp,
  // Lets the REST gate tell Lesson3's endpoints from the ones Payload adds (issue 1182).
  plugins: [markOwnEndpoints],
}).then(applyGeneratedSurfacePolicy)
