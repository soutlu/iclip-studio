import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { readConversationVideoJobs } from './storyboard.api'

const cid = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'

describe('storyboard.api', () => {
  it('readConversationVideoJobs 游标停滞时报错', async () => {
    const stuck = Array.from({ length: 100 }, () => makeGenerationJob())
    let reads = 0
    server.use(http.get('*/api/generations', () => (++reads, HttpResponse.json({ items: stuck }))))
    await expect(readConversationVideoJobs(cid, new AbortController().signal)).rejects.toThrow(
      '分页异常',
    )
    expect(reads).toBe(2)
  })
})
