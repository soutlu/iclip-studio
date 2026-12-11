import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import type { zGenerationOut } from '@/shared/api/generated/zod.gen'
import { enhanceNoticeId } from '@/shared/api/video-enhancements'
import { Toaster, toast } from '@/shared/ui/toast'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { VideoDownload } from './video-download'

const JOB_ID = '0b9c2f4e-5d8a-4c1b-9e3f-7a6d5c4b3a21'
const CLEAN = 'https://downloads.example.test/clean.mp4'
const MARKED = 'https://downloads.example.test/marked.mp4'
const HD = 'https://downloads.example.test/hd-1080.mp4'
type Job = z.output<typeof zGenerationOut>
type Tier = { resolution: '1080p' | '720p'; job: Job | null; mine?: boolean }

const stubSaving = () => {
  const fetched: string[] = []
  server.use(
    http.get('https://downloads.example.test/*', ({ request }) => {
      fetched.push(request.url)
      return new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } })
    }),
  )
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = () => 'blob:v'
      static override revokeObjectURL() {}
    },
  )
  return {
    fetched,
    saved: vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}),
  }
}
const trackEvents = () => {
  const events: unknown[] = []
  server.use(
    http.post('*/api/tracking/events', async ({ request }) => {
      events.push(await request.json())
      return new HttpResponse(null, { status: 204 })
    }),
  )
  return events
}
const job = (status: Job['status'], o: Partial<Job> = {}) =>
  makeGenerationJob({
    createdAt: new Date(Date.now() - 42_000).toISOString(),
    operation: 'enhance',
    request: { fps: 30, resolution: '1080p' },
    sourceJobId: JOB_ID,
    status,
    ...o,
  })
const serveTiers = (initial: Tier[], fps: number | null = 30) => {
  let current = initial
  server.use(
    http.get(`*/api/generations/${JOB_ID}/enhancements`, () =>
      HttpResponse.json({ fps, tiers: current.map((t) => ({ ...t, mine: t.mine ?? true })) }),
    ),
  )
  return (next: Tier[]) => {
    current = next
  }
}
const itemTexts = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((i) => i.textContent)
const dlBtn = (name = '下载视频') => screen.getByRole('button', { name })
const renderDl = async (props: Partial<Parameters<typeof VideoDownload>[0]> = {}) => {
  const r = await renderWithProviders(
    <>
      <Toaster />
      <VideoDownload jobId={JOB_ID} url={CLEAN} watermarkUrl={null} {...props} />
    </>,
  )
  if (props.enhanceSourceId)
    await waitFor(() =>
      expect(r.queryClient.getQueryData(['video-enhancements', JOB_ID])).toBeDefined(),
    )
  return { ...r, user: userEvent.setup() }
}
const openMenu = async (u: ReturnType<typeof userEvent.setup>) => {
  await u.click(dlBtn())
  return screen.findByRole('menu')
}

beforeEach(() => vi.stubGlobal('scrollTo', () => {}))
afterEach(() => {
  toast.dismiss()
  vi.unstubAllGlobals()
})

describe('VideoDownload', () => {
  it('水印/直下上报事件且埋点失败静默；下载异常防连点、报错不记事件并可重试', async () => {
    const { fetched, saved } = stubSaving()
    const events = trackEvents()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const v1 = await renderDl({ watermarkUrl: MARKED })
    await v1.user.click(
      within(await openMenu(v1.user)).getByRole('menuitem', { name: '下载水印版' }),
    )
    await waitFor(() => expect(events).toEqual([{ jobId: JOB_ID, name: 'video.downloaded' }]))
    expect(fetched).toEqual([MARKED])
    server.use(
      http.post('*/api/tracking/events', () => HttpResponse.json({ detail: 'e' }, { status: 500 })),
    )
    await v1.user.click(within(await openMenu(v1.user)).getByRole('menuitem', { name: '下载原片' }))
    await waitFor(() => expect(warn).toHaveBeenCalledTimes(1))
    expect(
      within(screen.getByRole('region', { name: /Notifications/ })).queryAllByRole('listitem'),
    ).toHaveLength(0)
    v1.unmount()

    saved.mockClear()
    let reqs = 0
    let release = () => {}
    const gate = new Promise<void>((r) => void (release = r))
    server.use(
      http.get(CLEAN, async () => {
        reqs += 1
        await gate
        return reqs === 1 ? new HttpResponse('e', { status: 503 }) : HttpResponse.error()
      }),
    )
    const vf = await renderDl()
    await vf.user.click(dlBtn())
    const busy = dlBtn('正在准备下载…')
    expect(busy).toHaveAttribute('aria-disabled', 'true')
    await vf.user.click(busy)
    await waitFor(() => expect(reqs).toBe(1))
    release()
    expect(await screen.findByText('视频下载失败，请重试')).toBeVisible()
    await vf.user.click(dlBtn())
    await waitFor(() => expect(reqs).toBe(2))
    expect(saved).not.toHaveBeenCalled()
  })

  it('视频超分分区：不可点的标题，档名带帧率；没有帧率时只写清晰度，没有时长时只写「生成」', async () => {
    serveTiers([
      { job: null, resolution: '1080p' },
      { job: null, resolution: '720p' },
    ])
    const v1 = await renderDl({ durationMs: 6000, enhanceSourceId: JOB_ID, watermarkUrl: MARKED })
    const m1 = await openMenu(v1.user)
    expect(within(m1).getByText('视频超分')).toBeVisible()
    expect(itemTexts(m1)).toEqual([
      '下载原片',
      '下载水印版',
      '1080p 30fps生成（约 2 分钟）',
      '720p 30fps生成（约 2 分钟）',
    ])
    v1.unmount()

    serveTiers([{ job: null, resolution: '1080p' }], null)
    const v2 = await renderDl({ enhanceSourceId: JOB_ID })
    const m2 = await openMenu(v2.user)
    expect(within(m2).getByText('视频超分')).toBeVisible()
    expect(itemTexts(m2)).toEqual(['下载原片', '1080p生成'])
  })

  it('各档状态：未生成可提交、进行中不可点、失败重试不关菜单、已完成下载并关通知与已读语义', async () => {
    const setTiers = serveTiers([
      { job: null, resolution: '1080p' },
      { job: job('submitted', { request: { fps: 30, resolution: '720p' } }), resolution: '720p' },
    ])
    const v1 = await renderDl({ durationMs: 6000, enhanceSourceId: JOB_ID, watermarkUrl: MARKED })
    expect(dlBtn()).toHaveAccessibleDescription('视频超分进行中')
    const m1 = await openMenu(v1.user)
    expect(itemTexts(m1)).toEqual([
      '下载原片',
      '下载水印版',
      '1080p 30fps生成（约 2 分钟）',
      expect.stringMatching(/^720p 30fps0:4\d$/),
    ])
    expect(within(m1).getByRole('menuitem', { name: /^720p 30fps/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    v1.unmount()

    const bodies: unknown[] = []
    server.use(
      http.post('*/api/generations/video-enhancements', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ generation: job('pending') }, { status: 202 })
      }),
    )
    setTiers([{ job: job('failed'), resolution: '1080p' }])
    const v3 = await renderDl({ enhanceSourceId: JOB_ID })
    expect(dlBtn()).toHaveAccessibleDescription('视频超分失败')
    const m3 = await openMenu(v3.user)
    setTiers([{ job: job('pending'), resolution: '1080p' }])
    await v3.user.click(within(m3).getByRole('menuitem', { name: '1080p 30fps生成失败，请重试' }))
    await waitFor(() =>
      expect(within(m3).getByRole('menuitem', { name: /^1080p 30fps\d+:\d{2}$/ })).toHaveAttribute(
        'aria-disabled',
        'true',
      ),
    )
    await waitFor(() => expect(bodies).toEqual([{ resolution: '1080p', sourceJobId: JOB_ID }]))
    v3.unmount()

    const done = job('completed', { outputUrl: HD })
    setTiers([{ job: done, resolution: '1080p' }])
    const { fetched, saved } = stubSaving()
    const events = trackEvents()
    const v4 = await renderDl({ enhanceSourceId: JOB_ID })
    expect(dlBtn()).toHaveAccessibleDescription('视频超分已完成')
    act(() => {
      toast('第 2 组的视频超分 1080p 30fps 已完成', { id: enhanceNoticeId(JOB_ID, '1080p') })
    })
    const m4 = await openMenu(v4.user)
    expect(itemTexts(m4)).toEqual(['下载原片', '1080p 30fps'])
    await v4.user.click(within(m4).getByRole('menuitem', { name: '1080p 30fps' }))
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1))
    expect(fetched).toEqual([HD])
    await waitFor(() => expect(events).toEqual([{ jobId: done.id, name: 'video.downloaded' }]))
    await waitFor(() =>
      expect(screen.queryByText('第 2 组的视频超分 1080p 30fps 已完成')).not.toBeInTheDocument(),
    )
    v4.unmount()

    await renderDl({ enhanceSourceId: JOB_ID })
    expect(dlBtn()).not.toHaveAccessibleDescription()
  })
})
