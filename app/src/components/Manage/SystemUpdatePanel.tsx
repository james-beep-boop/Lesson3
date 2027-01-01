'use client'

import Link from 'next/link'
import { PRODUCT_NAME } from '@/lib/productName'
import type { ServerVersions } from '@/lib/publishedVersions'
import { AccordionPanel } from './Accordion'
import { PhoneVersionCheck } from './PhoneVersionCheck'

/**
 * `online` is false on an Offline school (issue 897), which is not offered the internet source.
 * An Offline school instead gets the phone check (issue 900), given what this server has.
 */
export function SystemUpdatePanel({
  online = true,
  versions,
}: {
  online?: boolean
  versions?: ServerVersions
}) {
  return (
    <AccordionPanel id="system.update" title={`Update ${PRODUCT_NAME}`} help="manage.update">
      <p className="lp-manage__desc">
        Install a newer version of {PRODUCT_NAME} from{' '}
        {online
          ? 'a phone or computer, a USB key, the internet or the server image'
          : 'a phone or computer, a USB key or the server image'}
        .
      </p>
      <Link className="btn" href="/update">
        Open update
      </Link>
      {!online && versions && <PhoneVersionCheck {...versions} />}
    </AccordionPanel>
  )
}
