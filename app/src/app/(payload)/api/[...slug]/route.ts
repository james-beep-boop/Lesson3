import config from '@payload-config'
import '@payloadcms/next/css'
import { executeAuthStrategies } from 'payload'
import {
  REST_DELETE,
  REST_GET,
  REST_OPTIONS,
  REST_PATCH,
  REST_POST,
  REST_PUT,
} from '@payloadcms/next/routes'

import { staffUser } from '@/access/staffUser'
import { CHOOSE_PASSWORD_ENDPOINT, CHOOSE_PASSWORD_PATH } from '@/lib/initialPassword'
import {
  CLASSROOM_ME_PATH,
  classroomServerCall,
  isClassroomKeyAddress,
  isClassroomKeyRequest,
} from '@/lib/classroomManager'
import { payloadStartupResponse } from '@/app/siteUnavailable'
import { copiedServerPostAllowed, isCopiedServer } from '@/lib/copiedServer'
import { withRestBodyLimit } from '@/lib/restBodyLimit'

// Next's proxy buffers and truncates request bodies. Gate the REST entry point here so Payload
// can apply each endpoint's own upload limits to the original request stream. Payload's own routes
// have no limit on a JSON body, so they get one here (lib/restBodyLimit.ts).
function gateRestRequest(handler: ReturnType<typeof REST_GET>): ReturnType<typeof REST_GET> {
  return async (request, args) => {
    const path = new URL(request.url).pathname.replace(/\/$/, '')
    // A school key opens its few reads and nothing else, whatever cookie comes with it (issue 1090).
    if (isClassroomKeyRequest(request.headers) && !isClassroomKeyAddress(request.method, path)) {
      if (
        request.method === 'POST' &&
        /^\/api\/(lesson-bundle-versions|deck-versions)\/[^/]+\/(curation-approval|make-official)$/.test(
          path,
        )
      ) {
        return Response.json(
          { error: 'forbidden' },
          { status: 403, headers: { 'Cache-Control': 'no-store' } },
        )
      }
      return Response.json(
        { error: 'not_signed_in' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    // Classroom Navigator's cookie-only server calls, kept under strict CSRF
    // (lib/classroomManager.ts).
    classroomServerCall(request, path)
    const { method } = request
    const allowedWhileChoosing =
      method === 'OPTIONS' ||
      (method === 'POST' &&
        (path === `/api/users${CHOOSE_PASSWORD_ENDPOINT}` || path === '/api/users/logout')) ||
      // These Classroom Navigator endpoints answer JSON even when the caller must choose a
      // password.
      (method === 'GET' && path === `/api${CLASSROOM_ME_PATH}`) ||
      isClassroomKeyAddress(method, path)
    let needsPassword = false
    let copied = false
    const unavailable = await payloadStartupResponse(async (payload) => {
      copied = await isCopiedServer(payload)
      if (!copied && !allowedWhileChoosing) {
        const { user } = await executeAuthStrategies({ headers: request.headers, payload })
        needsPassword = staffUser(user)?.mustChangePassword === true
      }
    })
    const headers = { 'Cache-Control': 'no-store' }
    if (unavailable) {
      return Response.json(
        { message: 'There was an error initializing Payload' },
        { status: 500, headers },
      )
    }
    if (copied && (request.method !== 'POST' || !copiedServerPostAllowed(path))) {
      return Response.json(
        { message: 'Open the copied-server page to continue.' },
        { status: 409, headers },
      )
    }
    if (needsPassword) {
      if (method === 'GET' || method === 'HEAD') {
        return new Response(null, {
          status: 307,
          headers: { ...headers, Location: CHOOSE_PASSWORD_PATH },
        })
      }
      return Response.json(
        { message: 'Choose your password to continue.' },
        { status: 403, headers },
      )
    }
    const { slug = [] } = await args.params
    return withRestBodyLimit(request, slug, await config, (limited) => handler(limited, args))
  }
}

export const GET = gateRestRequest(REST_GET(config))
export const POST = gateRestRequest(REST_POST(config))
export const DELETE = gateRestRequest(REST_DELETE(config))
export const PATCH = gateRestRequest(REST_PATCH(config))
export const PUT = gateRestRequest(REST_PUT(config))
export const OPTIONS = gateRestRequest(REST_OPTIONS(config))
