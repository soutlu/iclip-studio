import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { VIDEO_CLIP_MODELS } from '@/testing/video-models'
import { submitClipGeneration } from './video-editor.api'

const modelOf = (id: string) => {
  const m = VIDEO_CLIP_MODELS.find((item) => item.id === id)
  if (!m) throw new Error(`missing model ${id}`)
  return m
}
const [SEED, WAN] = [modelOf('vendor-a-seedance-2-5'), modelOf('wan3.0-video')]
const CID = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
const SID = '0d6b2f0e-1c4f-4a0e-9a2b-0f2f3a4b5c6d'
const REF = 'https://cdn.example.com/ref.png'

describe('submitClipGeneration', () => {
  let reqs: string[]
  let body: Record<string, unknown> | undefined
  const call = (over: Partial<Parameters<typeof submitClipGeneration>[0]> = {}) =>
    submitClipGeneration({
      conversationId: CID,
      taskId: null,
      sourceJobId: SID,
      range: { start: 2, end: 3 },
      model: WAN,
      prompt: '人物走两步',
      referenceImageUrls: [REF],
      generation: { mode: 'edit' },
      ...over,
    })

  beforeEach(() => {
    reqs = []
    body = undefined
    server.events.removeAllListeners('request:start')
    server.events.on('request:start', ({ request }) => {
      reqs.push(`${request.method} ${new URL(request.url).pathname}`)
    })
    server.use(
      http.post('*/api/generations/video-edits', async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>
        const generation = makeGenerationJob({ status: 'pending', sourceJobId: SID })
        return HttpResponse.json({ generation }, { status: 202 })
      }),
    )
  })

  it('编辑与图生提交正确载荷，边界容忍毫秒浮点误差', async () => {
    await call({ range: { start: 1.917, end: 6.5 }, prompt: '换成浅灰背景' })
    expect(reqs).toEqual(['POST /api/generations/video-edits'])
    expect(body).toEqual({
      conversation_id: CID,
      task_id: null,
      source_job_id: SID,
      range_start_ms: 1917,
      range_end_ms: 6500,
      mode: 'edit',
      model: WAN.id,
      prompt: '换成浅灰背景',
      reference_image_urls: [REF],
    })
    const pick = () => [
      body?.['mode'],
      body?.['model'],
      body?.['range_start_ms'],
      body?.['range_end_ms'],
      body?.['seconds'],
    ]
    await call({ model: SEED, generation: { mode: 'image', seconds: 5 } })
    expect(pick()).toEqual(['image', SEED.id, 2000, 3000, 5])
    await call({ model: SEED, range: { start: 0.1, end: 4.1 }, referenceImageUrls: [] })
    expect(pick()).toEqual(['edit', SEED.id, 100, 4100, undefined])
    await call({ model: WAN, range: { start: 1.1, end: 16.1 }, referenceImageUrls: [] })
    expect(pick()).toEqual(['edit', WAN.id, 1100, 16100, undefined])
  })

  it('无效图生时长、缺图与越界编辑区间均在本地拦截', async () => {
    const reject = (over: Parameters<typeof call>[0], msg: RegExp) =>
      expect(call(over)).rejects.toThrow(msg)
    for (const s of [3, 31, 5.5])
      await reject({ model: SEED, generation: { mode: 'image', seconds: s } }, /时长/)
    await reject({ generation: { mode: 'image', seconds: 1 } }, /时长/)
    await reject(
      { model: SEED, referenceImageUrls: [], generation: { mode: 'image', seconds: 5 } },
      /至少一张图片/,
    )
    for (const len of [3.999, 30.001])
      await reject(
        { model: SEED, range: { start: 2, end: 2 + len }, referenceImageUrls: [] },
        /至少|最多/,
      )
    for (const len of [0.999, 15.001])
      await reject(
        { model: WAN, range: { start: 2, end: 2 + len }, referenceImageUrls: [] },
        /至少|最多/,
      )
    expect(reqs).toEqual([])
    expect(body).toBeUndefined()
  })
})
