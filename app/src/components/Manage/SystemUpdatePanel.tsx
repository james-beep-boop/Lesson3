'use client'

import Link from 'next/link'
import { PRODUCT_NAME } from '@/lib/productName'
import { AccordionPanel } from './Accordion'

/** `online` is false on an Offline school (issue 897), which is not offered the internet source. */
export function SystemUpdatePanel({ online = true }: { online?: boolean }) {
  return (
    <AccordionPanel id="system.update" title={`Update ${PRODUCT_NAME}`} help="manage.update">
      <p className="lp-manage__desc">
        Install a newer version of {PRODUCT_NAME} from{' '}
        {online
          ? 'a phone, a USB key, the internet or the server image'
          : 'a phone, a USB key or the server image'}
        .
      </p>
      <Link className="btn lp-btn" href="/update">
        Open update
      </Link>
    </AccordionPanel>
  )
}
