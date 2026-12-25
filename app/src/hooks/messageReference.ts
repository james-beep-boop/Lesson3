import { APIError, type CollectionBeforeValidateHook } from 'payload'

import { UNNAMED_PRESENTATION_LABEL } from '../lib/lessonReference'
import { nullOnNotVisible } from '../lib/readBundle'
import { chooseReference, findReferenceTarget } from '../lib/referenceTarget'
import { isStaffUser } from '../access/staffUser'
import { relId } from '../lib/relId'
import { findVersionLinkTargets } from '../lib/versionLinkTargets'
import { deckSeries, planSeries } from '../lib/versionSeries'
import type { User } from '../payload-types'

/**
 * Labels are server-written only. `replyTo` is transient: only the original recipient can use it,
 * and the server copies the original context and chooses its sender as the reply recipient.
 * Operational failures propagate; only genuine missing/inaccessible records become refusals.
 *
 * A message references at most one thing: a lesson plan version (`version`, with its `lessonPlan`)
 * or a presentation version (`deckVersion`, issue 654). Both are read the same way
 * (`findReferenceTarget`); a presentation's `lessonPlan` is set from the presentation, never taken from
 * the request.
 */
export const validateContextLink: CollectionBeforeValidateHook = async ({
  data,
  operation,
  req,
}) => {
  if (operation !== 'create') return data
  let context: Record<string, unknown> & { versionLabel: string | null } = {
    ...data,
    versionLabel: null,
  }
  const replying = data?.replyTo != null

  if (replying) {
    if (!isStaffUser(req.user)) throw new APIError('Sign in to reply to a message.', 403)
    const id = relId(data.replyTo)
    if (id == null) throw new APIError('The message you are replying to is not available.', 404)
    const original = await req.payload
      .findByID({
        collection: 'messages',
        id,
        user: req.user as User,
        overrideAccess: false,
        req,
        depth: 0,
        select: {
          sender: true,
          recipient: true,
          lessonPlan: true,
          version: true,
          deckVersion: true,
          versionLabel: true,
        },
      })
      .catch(nullOnNotVisible)
    if (!original) throw new APIError('The message you are replying to is not available.', 404)
    if (relId(original.recipient) !== req.user.id) {
      throw new APIError('You can only reply to a message you received.', 403)
    }
    context = {
      ...context,
      recipient: relId(original.sender),
      lessonPlan: relId(original.lessonPlan),
      version: relId(original.version),
      deckVersion: relId(original.deckVersion),
      versionLabel: original.versionLabel ?? null,
    }
  }

  const reference = chooseReference(context.version, context.deckVersion)
  if (!reference) return context
  if (reference.kind === 'version' && context.lessonPlan == null) {
    throw new APIError('A linked lesson version must include its lesson plan.', 400)
  }
  // Trusted Local-API creates have no user, but still derive their label from the real version.
  const target = await findReferenceTarget(req.payload, {
    kind: reference.kind,
    id: reference.value,
    user: (req.user as User | null) ?? null,
    req,
  })
  if (!target) {
    // The original message proves the intended reference. Keep a retained working-copy link in
    // the reply, and let the lesson page apply the viewer's access. For a missing or replaced
    // version, keep the snapshot label so it still names the version that was sent.
    if (replying) {
      const id = relId(reference.value)
      const series = reference.kind === 'version' ? planSeries : deckSeries
      const retained =
        id == null ? null : await findVersionLinkTargets(req.payload, series, [id], req)
      return {
        ...context,
        [reference.kind]: id != null && retained?.has(id) ? id : null,
        versionLabel:
          context.versionLabel ??
          (reference.kind === 'version' ? 'A lesson version' : UNNAMED_PRESENTATION_LABEL),
      }
    }
    throw new APIError(
      reference.kind === 'version'
        ? 'A linked lesson version must belong to the linked lesson plan.'
        : 'The linked presentation is not available.',
      400,
    )
  }
  if (reference.kind === 'deckVersion') {
    return {
      ...context,
      deckVersion: target.id,
      lessonPlan: target.planId,
      versionLabel: context.versionLabel ?? target.label,
    }
  }
  if (req.user && target.planId !== relId(context.lessonPlan)) {
    throw new APIError('A linked lesson version must belong to the linked lesson plan.', 400)
  }
  return { ...context, versionLabel: context.versionLabel ?? target.label }
}
