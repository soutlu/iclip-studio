import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import {
  generationsRefetchInterval,
  historyShotOf,
  readConversationVideoJobs,
} from './storyboard.api'

const cid = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'

describe('storyboard.api', () => {
  it('historyShotOf 校验并取回结构化 shot，拒收非法格式；generationsRefetchInterval 仅在进行中轮询', () => {
    const history = {
      global_settings: '设定。',
      timeline: [
        { timestamps: [0, 3.5], prompt: '一。', image_indexes: [] },
        { timestamps: [4.25, 8.5], prompt: '二 @Image1。', image_indexes: [1] },
      ],
    }
    const mk = (request: Record<string, unknown>) => makeGenerationJob({ shotIndex: 2, request })
    expect(historyShotOf(mk({ prompt: '正文', shot: history }))).toEqual(history)
    for (const bad of [
      { prompt: '仅正文' },
      { prompt: '空', shot: null },
      { shot: { global_settings: '设定', timeline: [] } },
      {
        shot: {
          global_settings: '设定',
          timeline: [{ image_indexes: [], prompt: '一', timestamps: [3] }],
        },
      },
    ])
      expect(historyShotOf(mk(bad))).toBeUndefined()

    expect(generationsRefetchInterval([{ status: 'completed' }, { status: 'submitted' }])).toBe(
      5000,
    )
    expect(generationsRefetchInterval([{ status: 'pending' }])).toBe(5000)
    expect(generationsRefetchInterval([{ status: 'completed' }, { status: 'failed' }])).toBe(false)
    expect(generationsRefetchInterval([])).toBe(false)
  })

  it('readConversationVideoJobs 按游标翻页直到短页/空页，游标停滞时报错', async () => {
    const fullPage = () => Array.from({ length: 100 }, () => makeGenerationJob())
    for (const lastPage of [[], [makeGenerationJob()]]) {
      const pages = [fullPage(), lastPage]
      const reqs: Record<string, string>[] = []
      server.use(
        http.get('*/api/generations', ({ request }) => {
          reqs.push(Object.fromEntries(new URL(request.url).searchParams))
          return HttpResponse.json({ items: pages[reqs.length - 1] ?? [] })
        }),
      )
      const jobs = await readConversationVideoJobs(cid, new AbortController().signal)
      expect(jobs.map((j) => j.id)).toEqual(pages.flat().map((j) => j.id))
      expect(reqs).toEqual([
        { conversationId: cid, kind: 'video', limit: '100' },
        { conversationId: cid, kind: 'video', limit: '100', before: pages[0]?.at(-1)?.id },
      ])
    }

    const stuck = fullPage()
    let reads = 0
    server.use(http.get('*/api/generations', () => (++reads, HttpResponse.json({ items: stuck }))))
    await expect(readConversationVideoJobs(cid, new AbortController().signal)).rejects.toThrow(
      '分页异常',
    )
    expect(reads).toBe(2)
  })
})
