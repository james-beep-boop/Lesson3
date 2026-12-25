import React from 'react'

import { PRODUCT_NAME, SUITE_NAME } from '@/lib/productName'

/**
 * The two names at the left of every signed-in header: BORESHA LEARNING over Content Manager. The first
 * is hidden from screen readers, so the home link is still called "Content Manager".
 */
export default function Wordmark() {
  return (
    <>
      <span className="brand__suite" aria-hidden="true">
        {SUITE_NAME}
      </span>
      <span>{PRODUCT_NAME}</span>
    </>
  )
}
