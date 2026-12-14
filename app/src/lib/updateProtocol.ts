export const updateVersion = /^v[0-9]{1,6}\.[0-9]{1,6}(\.[0-9]{1,6})?$/
export const updateId = /^[a-f0-9]{64}$/
export const updateRunId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
export const updatePhoneFile =
  /^lesson3-offline-update-v[0-9]{1,6}\.[0-9]{1,6}(\.[0-9]{1,6})?-(amd64|arm64)\.tar(\.(sha256|sig))?$/
export const MAX_PHONE_UPDATE_BYTES = 2_000_000_000
export const UPDATE_PHONE_DIR = '/var/lib/lesson3-update/incoming'

export type UpdateSource = 'usb' | 'image' | 'phone' | 'internet'
export type UpdateCandidate = {
  id: string
  source: UpdateSource
  version: string
  at: string
  bytes: number
}
export type OnlineUpdate = {
  version: string
  at: string
  bundleBytes: number
  estimateBytes: number
}
export type PreviousUpdate = { version: string; at: string; confirmation: string }
export type UpdateActivity = {
  id: string
  job: string
  source: UpdateSource | 'go-back'
  from: string
  to: string
  target: string
  at: string
  actorId?: number
  actor?: string
  phase: string
  result: string
}
export type UpdateStatus = {
  installed?: string
  freeBytes?: number
  busy: boolean
  backupsOK: boolean
  previous?: PreviousUpdate
  activity?: UpdateActivity
  past: UpdateActivity[]
}
