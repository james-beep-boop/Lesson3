import type { Payload, PayloadRequest } from 'payload'

import { relId } from './relId'
import { notReplaced } from './versionReadAccess'
import type { VersionSeries } from './versionSeries'

/**
 * Parent ids for retained version links. A lesson page or a saved reference needs to tell a
 * working-copy link from a deleted or replaced one. Read only the parent relationship as the
 * system. The lesson page still reads the version it renders through collection access.
 */
export async function findVersionLinkTargets(
  payload: Payload,
  series: VersionSeries,
  ids: number[],
  req?: PayloadRequest,
): Promise<Map<number, number>> {
  const targets = new Map<number, number>()
  if (!ids.length) return targets

  const { docs } = await payload.find({
    collection: series.versions,
    where: { and: [notReplaced, { id: { in: ids } }] },
    select: { [series.parentKey]: true },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    req,
  })
  for (const version of docs) {
    const parentId = relId('lessonPlan' in version ? version.lessonPlan : version.deck)
    if (parentId != null) targets.set(version.id, parentId)
  }
  return targets
}
