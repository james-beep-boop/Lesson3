import { responseErrorMessage } from '@/lib/wireError'

/**
 * The one place the compose and reply flows share: POST a message via Payload's default REST
 * (`POST /api/messages`) — `sender` is stamped server-side and the daily cap is enforced there.
 * Throws an Error carrying the server's message on failure; the caller owns the busy/success/error UI
 * and the `router.refresh()`. Centralising it keeps Composer and ReplyBox from drifting on the request
 * shape or error parsing, and keeps the "a version only rides WITH its plan" rule (the server rejects a
 * lone version) in a single place.
 */
export const SEND_FAILED = "Couldn't send the message. Please try again."

export async function sendMessage(input: {
  recipient: number
  body: string
  /** Optional lesson context. `version` is sent only when `lessonPlan` is too. */
  lessonPlan?: number | null
  version?: number | null
  /** Or a presentation version (issue 654), sent alone: the server sets its lesson plan. */
  deckVersion?: number | null
  /** The server chooses the reply recipient and copies the original reference. No label is sent. */
  replyTo?: number
}): Promise<void> {
  const res = await fetch('/api/messages', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: input.recipient,
      body: input.body,
      ...(input.replyTo != null
        ? { replyTo: input.replyTo }
        : input.deckVersion != null
          ? { deckVersion: input.deckVersion }
          : {
              ...(input.lessonPlan != null ? { lessonPlan: input.lessonPlan } : {}),
              ...(input.lessonPlan != null && input.version != null
                ? { version: input.version }
                : {}),
            }),
    }),
  })
  if (!res.ok) throw new Error(await responseErrorMessage(res, SEND_FAILED))
}
