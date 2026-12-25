import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/**
 * Run a deck or teacher aids builder script in its own Node process, in the temp folder `cwd` that
 * holds its inputs. The builders are synchronous JavaScript, so in the web server's process one build
 * would stop every page until it finished (issue 1265).
 *
 * ⚑ Payload can run its jobs in a process of their own (`payload jobs:run` in a second container).
 * That does not close the gap: presentations are also built inside page requests (a download that is
 * not prepared yet, the editor's Show real slide, the all-presentations ZIP), and those would still
 * stop the site. The upload job must stay in the web process too, because its state is in that
 * process's memory (`jobs/aresUpload.ts`).
 */
export const runBuilder = (
  script: string,
  args: string[],
  cwd: string,
  {
    env,
    ...limits
  }: {
    env?: Record<string, string | undefined>
    timeout?: number
    killSignal?: NodeJS.Signals
  } = {},
) =>
  run(process.execPath, [script, ...args], {
    ...limits,
    cwd,
    // In dev, NODE_OPTIONS preloads a file relative to the app root.
    // Without ATTRIBUTION_YAML the builder would read upstream's copy, whose year is not fixed.
    env: {
      NODE_ENV: process.env.NODE_ENV,
      ATTRIBUTION_YAML: process.env.ATTRIBUTION_YAML,
      ...env,
    },
  })
