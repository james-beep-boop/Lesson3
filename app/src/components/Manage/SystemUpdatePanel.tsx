'use client'

import Link from 'next/link'
import { PRODUCT_NAME } from '@/lib/productName'
import { AccordionPanel } from './Accordion'

export function SystemUpdatePanel() {
  return (
    <AccordionPanel id="system.update" title={`Update ${PRODUCT_NAME}`}>
      <p className="lp-manage__desc">
        Install a newer version of {PRODUCT_NAME} from a phone, a USB key, the internet or the
        server image.
      </p>
      <Link className="btn lp-btn" href="/update-lesson3">
        Open update
      </Link>
    </AccordionPanel>
  )
}
