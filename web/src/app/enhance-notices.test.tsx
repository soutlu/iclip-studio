import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSeenEnhancements } from '@/shared/api/video-enhancements-seen'
import { Toaster, toast } from '@/shared/ui/toast'
import { VideoDownload } from '@/shared/ui/video-download'
import { makeGenerationJob } from '@/testing/generation-job'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { SERVER_HELLO } from '@/testing/ws'
import { EnhanceNotices } from './enhance-notices'

const SRC = '3c4d5e6f-7a8b-4c9d-8e0f-1a2b3c4d5e6f'
const HD = 'https://downloads.example.test/hd.mp4'
const OTHER = '22222222-2222-4222-8222-222222222222'
const SeenList = () => (
  <output data-testid="seen-ids">{[...useSeenEnhancements()].join(',')}</output>
)
const frame = (status: string, id: string, owner = mockAuthUser.id, operation = 'enhance') => ({
  owner_user_id: owner,
  payload: { id, kind: 'video', operation, status },
  timestamp: '2026-10-30T08:00:00+00:00',
  type: 'event.generation.changed',
})
const serveRecords = (list: Parameters<typeof makeGenerationJob>[0][]) => {
  const jobs = list.map((r) =>
    makeGenerationJob({
      operation: 'enhance',
      outputUrl: HD,
      request: { fps: 30, resolution: '1080p' },
      shotIndex: 2,
      sourceJobId: SRC,
      status: 'completed',
      ...r,
    }),
  )
  const byId = new Map(jobs.map((j) => [j.id, j]))
  let enhReads = 0
  server.use(
    http.get('*/api/generations/:id', ({ params }) =>
      HttpResponse.json({ generation: byId.get(String(params['id'])) }),
    ),
    http.get(`*/api/generations/${SRC}/enhancements`, () => {
      enhReads += 1
      return HttpResponse.json({ fps: 30, tiers: [] })
    }),
  )
  return { getEnhReads: () => enhReads, ids: jobs.map((j) => j.id) }
}
const renderNotices = async () => {
  const v = await renderWithProviders(
    <>
      <Toaster />
      <EnhanceNotices />
      <SeenList />
      <VideoDownload
        enhanceSourceId={SRC}
        jobId={SRC}
        url="https://downloads.example.test/c.mp4"
        watermarkUrl={null}
      />
    </>,
  )
  await waitFor(() => expect(v.queryClient.getQueryData(['auth', 'current-user'])).toBeTruthy())
  return v
}
const seenIds = () => screen.getByTestId('seen-ids').textContent ?? ''
const noticeOf = async (text: string) => {
  const li = (await screen.findByText(text)).closest('li')
  if (!li) throw new Error(text)
  return li
}

beforeEach(() => loginAs(mockAuthUser))
afterEach(() => {
  vi.useRealTimers()
  act(() => {
    toast.dismiss()
  })
  vi.unstubAllGlobals()
})

describe('EnhanceNotices', () => {
  it('完成/失败通知：下载保存记事件标已读，失败点重试重提交并标已读', async () => {
    const events: unknown[] = []
    const bodies: unknown[] = []
    server.use(
      http.post('*/api/tracking/events', async ({ request }) => {
        events.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      }),
      http.get(
        HD,
        () => new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } }),
      ),
      http.post('*/api/generations/video-enhancements', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json(
          {
            generation: makeGenerationJob({
              operation: 'enhance',
              sourceJobId: SRC,
              status: 'pending',
            }),
          },
          { status: 202 },
        )
      }),
    )
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = () => 'blob:v'
        static override revokeObjectURL() {}
      },
    )
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const [id1 = '', id2 = ''] = serveRecords([
      {},
      {
        outputUrl: null,
        request: { fps: null, resolution: '720p' },
        shotIndex: null,
        status: 'failed',
      },
    ]).ids
    const { socket } = await renderNotices()

    act(() => socket.deliver(frame('completed', id1)))
    await userEvent.click(
      within(await noticeOf('第 2 组的视频超分 1080p 30fps 已完成')).getByRole('button', {
        name: '下载',
      }),
    )
    await waitFor(() => expect(events).toEqual([{ jobId: id1, name: 'video.downloaded' }]))
    await waitFor(() => expect(seenIds()).toContain(id1))

    act(() => socket.deliver(frame('failed', id2)))
    await userEvent.click(
      within(await noticeOf('视频的视频超分 720p 失败，请重试')).getByRole('button', {
        name: '重试',
      }),
    )
    await waitFor(() => expect(bodies).toEqual([{ resolution: '720p', sourceJobId: SRC }]))
    await waitFor(() => expect(seenIds()).toContain(id2))
  })

  it('过滤他人/进行中/非超分帧、重连刷新，划走标已读而 8 秒自动收起不算已读', async () => {
    const {
      getEnhReads,
      ids: [id1 = '', id2 = ''],
    } = serveRecords([{}, { request: { fps: 30, resolution: '720p' } }])
    const { socket } = await renderNotices()
    await waitFor(() => expect(getEnhReads()).toBe(1))

    act(() => {
      socket.deliver(frame('completed', id1, OTHER))
      socket.deliver(frame('submitted', id1))
      socket.deliver(frame('completed', id1, mockAuthUser.id, 'generate'))
    })
    await waitFor(() => expect(getEnhReads()).toBe(3))
    expect(screen.queryByText(/视频超分/)).not.toBeInTheDocument()

    act(() => socket.deliver(frame('completed', id1)))
    const notice = await noticeOf('第 2 组的视频超分 1080p 30fps 已完成')
    for (const [fn, y] of [
      [fireEvent.pointerDown, 0],
      [fireEvent.pointerMove, -5],
      [fireEvent.pointerMove, -120],
      [fireEvent.pointerUp, -120],
    ] as const)
      fn(notice, { clientX: 0, clientY: y, pointerId: 1 })
    await waitFor(() => expect(seenIds()).toContain(id1))

    vi.useFakeTimers({ shouldAdvanceTime: true })
    act(() => socket.onclose?.())
    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    await waitFor(() => expect(socket.onmessage).not.toBeNull())
    act(() => socket.deliver(SERVER_HELLO))
    await waitFor(() => expect(getEnhReads()).toBe(4))

    act(() => socket.deliver(frame('completed', id2)))
    expect(await screen.findByText('第 2 组的视频超分 720p 30fps 已完成')).toBeVisible()
    act(() => {
      vi.advanceTimersByTime(9_000)
    })
    await waitFor(() =>
      expect(screen.queryByText('第 2 组的视频超分 720p 30fps 已完成')).not.toBeInTheDocument(),
    )
    expect(seenIds()).not.toContain(id2)
  })
})
