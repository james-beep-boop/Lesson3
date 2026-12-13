import { createHmac, timingSafeEqual } from 'node:crypto'
import type { PayloadRequest } from 'payload'

import { canonicalJson } from '../../lib/canonicalJson'
import type { PlanUpdate } from '../releaseDecision'

export function signUpload(req: PayloadRequest, ...data: unknown[]) {
  return createHmac('sha256', req.payload.secret)
    .update(canonicalJson(['ares-upload', req.user?.id, ...data]))
    .digest('hex')
}

/** Binds a check's report digest to this caller, this checked copy and the plan update choice. */
export function checkedToken(
  req: PayloadRequest,
  uploadId: string,
  digest: string,
  mode: PlanUpdate = 'add-version',
) {
  return `${digest}.${signUpload(req, 'check', uploadId, digest, mode)}`
}

export function matchesToken(expected: string, given: unknown) {
  return (
    typeof given === 'string' &&
    expected.length === given.length &&
    Buffer.byteLength(given) === expected.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(given))
  )
}
