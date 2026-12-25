import { describe, expect, it } from 'vitest'

import { JOB_QUEUE_PROCESSING_ORDER } from '../../src/jobs/generateVersionArtifact'

describe('job queue ordering', () => {
  it('sorts the interactive export queue ahead of default', () => {
    expect(JOB_QUEUE_PROCESSING_ORDER).toEqual(['-queue', 'createdAt'])

    const [queueSort] = JOB_QUEUE_PROCESSING_ORDER
    const direction = queueSort.startsWith('-') ? -1 : 1
    const field = queueSort.replace(/^-/, '')
    const queues = ['default', 'interactive'].sort((a, b) =>
      field === 'queue' ? direction * a.localeCompare(b) : 0,
    )

    expect(queues).toEqual(['interactive', 'default'])
  })
})
