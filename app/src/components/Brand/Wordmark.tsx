import React from 'react'

import { PRODUCT_NAME, SUITE_NAME } from '@/lib/productName'
import BrandIcon from './BrandIcon'

/**
 * The icon and the two names at the left of every signed-in header: BORESHA LEARNING over Content
 * Manager. The icon and the first name are hidden from screen readers, so the home link is still called
 * "Content Manager".
 */
export default function Wordmark() {
  return (
    <>
      <BrandIcon />
      <span className="brand__names">
        <span className="brand__suite" aria-hidden="true">
          {SUITE_NAME}
        </span>
        <span>{PRODUCT_NAME}</span>
      </span>
    </>
  )
}
