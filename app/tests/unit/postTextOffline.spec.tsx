/** Discussion posts on an Offline school (issue 897): an outside link says it needs the internet. */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'

import { PostText } from '../../src/components/Discussions/PostText'

const text =
  'Watch https://www.youtube.com/watch?v=abc then read http://ares.local:8069/module and http://school.lan/lessons/1'

it('labels only the outside link on an Offline school', () => {
  const html = renderToStaticMarkup(<PostText text={text} offlineAddresses={['school.lan:3000']} />)
  expect(html.match(/needs internet/g)).toHaveLength(1)
  expect(html).toContain(
    '<a href="https://www.youtube.com/watch?v=abc" target="_blank" rel="noopener noreferrer">https://www.youtube.com/watch?v=abc</a> <span class="needs-internet">needs internet</span>',
  )
})

it('adds no label on an Online school', () => {
  expect(renderToStaticMarkup(<PostText text={text} />)).not.toContain('needs internet')
})
