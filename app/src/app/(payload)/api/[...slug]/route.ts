import config from '@payload-config'
import '@payloadcms/next/css'
import {
  REST_DELETE,
  REST_GET,
  REST_OPTIONS,
  REST_PATCH,
  REST_POST,
  REST_PUT,
} from '@payloadcms/next/routes'

import { payloadStartupResponse } from '@/app/siteUnavailable'
import { copiedServerPostAllowed, isCopiedServer } from '@/lib/copiedServer'

// Next's proxy buffers and truncates request bodies. Gate the REST entry point here so Payload
// can apply each endpoint's own upload limits to the original request stream.
function gateCopiedSchool(handler: ReturnType<typeof REST_GET>): ReturnType<typeof REST_GET> {
  return async (request, args) => {
    let copied = false
    const unavailable = await payloadStartupResponse(async (payload) => {
      copied = await isCopiedServer(payload)
    })
    const headers = { 'Cache-Control': 'no-store' }
    if (unavailable) {
      return Response.json(
        { message: 'There was an error initializing Payload' },
        { status: 500, headers },
      )
    }
    const path = new URL(request.url).pathname.replace(/\/$/, '')
    if (copied && (request.method !== 'POST' || !copiedServerPostAllowed(path))) {
      return Response.json(
        { message: 'Open the copied-server page to continue.' },
        { status: 409, headers },
      )
    }
    return handler(request, args)
  }
}

export const GET = gateCopiedSchool(REST_GET(config))
export const POST = gateCopiedSchool(REST_POST(config))
export const DELETE = gateCopiedSchool(REST_DELETE(config))
export const PATCH = gateCopiedSchool(REST_PATCH(config))
export const PUT = gateCopiedSchool(REST_PUT(config))
export const OPTIONS = gateCopiedSchool(REST_OPTIONS(config))
