import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { sessionEnvelope } from '@/testing/ws'
import type { GenerationJob } from '../storyboard.api'
import { ConversationVideos } from './conversation-videos'

const cid = 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d'
const job = (i: number, over: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({
    id: `a82db548-d093-4f54-b71b-${i.toString(16).padStart(12, '0')}`,
    createdAt: '2026-09-01T10:00:00Z',
    outputUrl: `https://v.test/${i}.mp4`,
    shotIndex: 1,
    ...over,
  })
const video = (n: number) => screen.getByLabelText<HTMLVideoElement>(`镜头组 ${n}视频`)
const btn = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  vi.stubGlobal('scrollTo', () => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ConversationVideos', () => {
  it('分页读取旧页不误报空态；首屏与刷新失败可重试且保播放与手选版本', async () => {
    const failed = Array.from({ length: 100 }, (_, i) =>
      job(1000 - i, { status: 'failed', outputUrl: null }),
    )
    server.use(
      http.get('*/api/generations', ({ request }) => {
        const items = new URL(request.url).searchParams.has('before') ? [job(1)] : failed
        return HttpResponse.json({ items })
      }),
    )
    const first = await renderWithProviders(<ConversationVideos conversationId={cid} />)
    expect(await screen.findByLabelText('镜头组 1视频')).toHaveAttribute('src', job(1).outputUrl)
    expect(screen.queryByText('暂无视频产物')).toBeNull()
    first.unmount()

    let reads = 0
    server.use(
      http.get('*/api/generations', () => {
        if (++reads === 1 || reads === 3)
          return HttpResponse.json(
            { detail: reads === 1 ? '服务不可用' : '刷新中断' },
            { status: 503 },
          )
        const items = reads === 2 ? [job(1), job(2)] : [job(1), job(2), job(3)]
        return HttpResponse.json({ items })
      }),
    )
    const { queryClient } = await renderWithProviders(<ConversationVideos conversationId={cid} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('服务不可用')
    await userEvent.click(btn('重试'))
    await screen.findByLabelText('镜头组 1视频')
    await userEvent.click(btn('镜头组 1 V1'))
    await queryClient.invalidateQueries({ queryKey: ['generations'] })
    expect(await screen.findByRole('alert')).toHaveTextContent('刷新中断')
    expect(video(1)).toHaveAttribute('src', job(1).outputUrl)
    await userEvent.click(btn('重试'))
    await screen.findByRole('button', { name: '镜头组 1 V3' })
    expect(video(1)).toHaveAttribute('src', job(1).outputUrl)
  })

  it('切版/互播/放大暂停其他播放器并同步灯箱进度；轮询与 WS 按本对话更新', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const pause = vi.mocked(HTMLMediaElement.prototype.pause)
    let reads = 0
    const g2 = job(9, { shotIndex: 2 })
    server.use(
      http.get('*/api/generations', () => {
        const list =
          ++reads === 1
            ? [job(1), job(2, { status: 'submitted', outputUrl: null }), g2]
            : reads === 2
              ? [job(1), job(2), g2]
              : [job(1), job(2), job(3), g2]
        return HttpResponse.json({ items: list })
      }),
    )
    const { socket } = await renderWithProviders(<ConversationVideos conversationId={cid} />)
    await screen.findByLabelText('镜头组 1视频')
    await act(() => vi.advanceTimersByTime(5000))
    await screen.findByRole('button', { name: '镜头组 1 V2' })
    await act(() => vi.advanceTimersByTime(5000))
    expect(reads).toBe(2)

    const payload = {
      id: job(3).id,
      kind: 'video',
      operation: 'generate',
      status: 'completed',
      shot_index: 1,
    }
    const ev = (sid: string) => ({
      ...sessionEnvelope(sid),
      type: 'event.generation.changed' as const,
      session_id: sid,
      payload,
    })
    act(() => socket.deliver(ev('0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d')))
    await act(() => Promise.resolve())
    expect(reads).toBe(2)
    act(() => socket.deliver(ev(cid)))
    await screen.findByRole('button', { name: '镜头组 1 V3' })

    const v1 = video(1)
    vi.spyOn(v1, 'paused', 'get').mockReturnValue(false)
    fireEvent.play(video(2))
    expect(pause.mock.instances).toContain(v1)
    await userEvent.click(btn('镜头组 1 V1'))
    const sel = video(1)
    sel.currentTime = 4
    vi.spyOn(video(2), 'paused', 'get').mockReturnValue(false)
    const enlarge = within(screen.getByRole('region', { name: '镜头组 1' })).getByRole('button', {
      name: '放大',
    })
    await userEvent.click(enlarge)
    expect(pause.mock.instances).toContain(sel)
    expect(pause.mock.instances).toContain(video(2))
    const dlg = await screen.findByRole('dialog', { name: '镜头组 1' })
    const enlarged = within(dlg).getByLabelText<HTMLVideoElement>('镜头组 1', { selector: 'video' })
    fireEvent.loadedMetadata(enlarged)
    expect(enlarged.currentTime).toBe(4)
    enlarged.currentTime = 6
    await userEvent.keyboard('{Escape}')
    expect(sel.currentTime).toBe(6)
    await waitFor(() => expect(enlarge).toHaveFocus())
  })
})
