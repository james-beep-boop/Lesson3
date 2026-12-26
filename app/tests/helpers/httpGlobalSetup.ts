import { spawn, type ChildProcess } from 'node:child_process'
import { AGENTD_E2E_WEB_SERVER_TIMEOUT_MS, agentdHttpSetup } from './e2eConfig'

export default async function globalSetup({
  provide,
}: {
  provide: (key: string, value: string) => void
}) {
  const setup = agentdHttpSetup(process.env)
  if (!setup) return

  // Dev mode pushes Payload's schema into agentd's empty database. This is quick feedback; CI's
  // production-mode HTTP run remains the real gate.
  const child: ChildProcess = spawn('npm', ['run', 'dev'], {
    cwd: process.cwd(),
    env: { ...process.env, ...setup.appEnv },
    stdio: 'inherit',
  })
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
  try {
    await waitForApp(child, setup.baseUrl)
    provide('agentdHttpBaseUrl', setup.baseUrl)
    provide('agentdHttpDatabaseUri', setup.appEnv.DATABASE_URI)
  } catch (error) {
    stop()
    throw error
  }
  return stop
}

async function waitForApp(child: ChildProcess, baseUrl: string): Promise<void> {
  const deadline = Date.now() + AGENTD_E2E_WEB_SERVER_TIMEOUT_MS
  let lastError = 'no response yet'
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `HTTP test app exited with code ${child.exitCode} and signal ${child.signalCode}`,
      )
    }
    try {
      const response = await fetch(baseUrl, {
        redirect: 'manual',
        signal: AbortSignal.timeout(2_000),
      })
      if (response.status === 307) return
      lastError = `GET / returned ${response.status}, expected 307`
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(
    `HTTP test app did not become ready within ${AGENTD_E2E_WEB_SERVER_TIMEOUT_MS} ms: ${lastError}`,
  )
}
