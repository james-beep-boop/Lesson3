import React from 'react'
import { curationApprovalSelect } from '../../fields/curationApproval'
import { curationApproverName } from '../../lib/curationApproval'
import { traverseFields, type BeforeDocumentControlsServerProps } from 'payload'
import { fieldAffectsData } from 'payload/shared'

import { findDraftCombineSuggestion } from '../../lib/editRecovery/draftCombineSuggestion'
import { hasUnsavedWork } from '../../lib/editRecovery/kernel'
import { systemFlagsForRender } from '../../lib/systemFlags'
import { findReadableVersion, findReadableVersionChoices } from '../../lib/readBundle'
import { isEditorFor, staffUser, toId } from '../../access'
import {
  findPersonalFavorites,
  findPersonalPresentationFavorites,
} from '../../lib/personalFavorites'
import { postTagLabels } from '../../lib/discussionText'
import { relId } from '../../lib/relId'
import { draftBaseReadContext } from '../../lib/versionReadAccess'
import {
  deckSeries,
  isImportedDeckVersion,
  planSeries,
  versionRoundNote,
  type VersionSeries,
} from '../../lib/versionSeries'
import { userDisplayName } from '../../lib/widgetUser'
import type { User } from '../../payload-types'
import LessonControls from './index'

/**
 * The version edit view's controls, registered as `beforeDocumentControls`: a server wrapper so
 * `LessonControls` (a client component) receives what it cannot read itself — the system flags (ALL
 * of them, so the next flag a control needs is a prop read, not another wrapper) and whether the
 * signed-in user already has a draft on this version, which enables "Continue editing" and
 * "Save as new version" in view mode (SPEC §5). Everything else comes from Payload's hooks.
 */
export default async function LessonControlsServer({
  payload,
  id,
  user,
  versionCollection: collection = planSeries.versions,
}: BeforeDocumentControlsServerProps & { versionCollection?: VersionSeries['versions'] }) {
  const versionId = Number(id)
  const signedIn = !!user && Number.isInteger(versionId)
  const isDeck = collection === deckSeries.versions
  // This is the editor view of this version, so it may open the caller's draft base after an upload
  // replaced it (issue 770, `lib/versionReadAccess.ts`). This version only, never the lists below.
  const editorView = signedIn ? draftBaseReadContext(versionId) : undefined
  const [flags, hasDraft, source] = await Promise.all([
    systemFlagsForRender(payload),
    // Existence only, keyed on the session user. The bar gates both draft actions on editing access.
    signedIn
      ? hasUnsavedWork(
          { payload, transactionID: undefined },
          { userId: Number(user.id), sourceVersionId: versionId, collection },
        )
      : false,
    signedIn && !isDeck
      ? findReadableVersion(payload, {
          id: versionId,
          user: user as User,
          context: editorView,
          select: {
            lessonPlan: true,
            subjectGrade: true,
            semver: true,
            round: true,
            replacedAt: true,
          },
        })
      : null,
  ])
  if (isDeck) {
    const version = signedIn
      ? await payload.findByID({
          collection: deckSeries.versions,
          id: versionId,
          user,
          overrideAccess: false,
          depth: 0,
          disableErrors: true,
          context: editorView,
          select: {
            deck: true,
            round: true,
            replacedAt: true,
            semver: true,
            releaseFingerprint: true,
            author: true,
            sourceVersion: true,
          },
        })
      : null
    const deckId = relId(version?.deck)
    const caller = staffUser(user)
    const [deck, choices, favorites] =
      deckId == null
        ? [null, { docs: [] }, undefined]
        : await Promise.all([
            payload.findByID({
              collection: deckSeries.parent,
              id: deckId,
              user,
              overrideAccess: false,
              depth: 0,
              disableErrors: true,
              select: { lessonPlan: true, round: true },
            }),
            payload.find({
              collection: deckSeries.versions,
              user,
              overrideAccess: false,
              depth: 1, // the author's name
              populate: { users: { name: true } },
              pagination: false,
              sort: '-createdAt',
              where: { deck: { equals: deckId } },
              select: {
                semver: true,
                round: true,
                replacedAt: true,
                createdAt: true,
                author: true,
                changeTags: true,
                changeNote: true,
                ...curationApprovalSelect,
              },
            }),
            caller ? findPersonalPresentationFavorites(payload, caller, [deckId]) : undefined,
          ])
    const favorite = deckId == null ? undefined : favorites?.get(deckId)
    return (
      <LessonControls
        key={`${collection}/${versionId}`}
        collection={collection}
        deckPlanId={relId(deck?.lessonPlan)}
        favoriteId={
          caller && choices.docs.some((choice) => choice.id === versionId)
            ? favorite?.versionId === versionId
              ? favorite.id
              : null
            : undefined
        }
        flags={flags}
        hasDraft={hasDraft}
        imported={version ? isImportedDeckVersion(version) : false}
        versions={choices.docs.map((choice) => ({
          id: choice.id,
          semver: choice.semver,
          createdAt: choice.createdAt,
          note: versionRoundNote(deckSeries, choice, deck?.round),
          savedBy:
            choice.author && typeof choice.author === 'object'
              ? userDisplayName(choice.author)
              : null,
          reasons: postTagLabels(choice.changeTags),
          reasonNote: choice.changeNote,
          curationApprovedAt: choice.curationApprovedAt,
          curationApprover: curationApproverName(choice),
        }))}
        roundNote={version ? versionRoundNote(deckSeries, version, deck?.round) : null}
      />
    )
  }
  const caller = staffUser(user)
  const favorites =
    caller && source ? await findPersonalFavorites(payload, { user: caller, versionId }) : null
  const planId = relId(source?.lessonPlan)
  // The plan's current round, for "Based on an older plan" (issue 770). Every signed-in user may
  // read every plan, and only the round is read.
  const plan =
    planId === null
      ? null
      : await payload.findByID({
          collection: planSeries.parent,
          id: planId,
          depth: 0,
          overrideAccess: true,
          disableErrors: true,
          select: { round: true },
        })
  // The Combine picker's list, only for someone who may combine here (editing access).
  const versions =
    user && source && planId !== null && isEditorFor(user as User, toId(source.subjectGrade))
      ? (await findReadableVersionChoices(payload, { planId, user: user as User })).map(
          (choice) => ({ ...choice, note: versionRoundNote(planSeries, choice, plan?.round) }),
        )
      : []
  // Advice must never stop the editor or draft restoration if this optional query fails.
  const draftCombineSuggestion =
    hasDraft && source && user
      ? await findDraftCombineSuggestion(payload, source, user as User).catch(() => null)
      : null
  const draftFieldLabels: Record<string, string> = {}
  traverseFields({
    fields: payload.collections[planSeries.versions].config.fields,
    callback: ({ field, parentPath, next }) => {
      const admin = field.admin
      if (
        admin &&
        (('hidden' in admin && admin.hidden) || ('readOnly' in admin && admin.readOnly))
      ) {
        next?.()
        return
      }
      if (fieldAffectsData(field) && typeof field.label === 'string') {
        draftFieldLabels[parentPath + field.name] = field.label
      }
    },
  })
  return (
    <LessonControls
      flags={flags}
      hasDraft={hasDraft}
      favoriteId={favorites ? (favorites.docs[0]?.id ?? null) : undefined}
      versions={versions}
      draftFieldLabels={draftFieldLabels}
      draftCombineSuggestion={draftCombineSuggestion}
      roundNote={source ? versionRoundNote(planSeries, source, plan?.round) : null}
    />
  )
}
