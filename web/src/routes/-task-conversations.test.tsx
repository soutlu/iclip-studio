import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLiveConversations } from '@/features/conversations'
import { buildTaskCreationDraft, type Task } from '@/features/tasks'
import { errorMessageOf } from '@/shared/api/client'
import { mockConversations, mockVideoProgress } from '@/testing/mocks/conversations'
import {
  addMockConversation,
  addMockTask,
  liveMockConversation,
  loginAs,
  mockAuthUser,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { SERVER_HELLO, sessionEnvelope } from '@/testing/ws'
import { TaskRelatedConversations } from './-task-related-conversations'
import { useStartTaskCreation } from './-use-start-task-creation'

function LiveFrames() {
  useLiveConversations()
  return null
}
// 发起创作的界面在需求单展开的面板里，这里只按面板的用法把整理好的需求单交给发起钩子
function StartCreation({ task }: { task: Task }) {
  const creation = useStartTaskCreation()
  const [draft] = useState(() => buildTaskCreationDraft(task))
  const [error, setError] = useState<string | null>(null)
  const start = () =>
    creation.start(draft, 'replica').then(
      () => setError(null),
      (cause: unknown) => setError(errorMessageOf(cause, '开始创作失败')),
    )
  return (
    <>
      <button
        disabled={creation.agents.items === undefined}
        onClick={() => void start()}
        type="button"
      >
        开始创作
      </button>
      {error === null ? null : <p role="alert">{error}</p>}
    </>
  )
}
const live = () => mockConversations.filter((i) => i.deletedAt === null)
const failJson = (detail: string, status = 503) => HttpResponse.json({ detail }, { status })
const renderRelated = async (taskId: string, who = mockAuthUser) => {
  loginAs(who)
  server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [] })))
  return {
    ...(await renderWithProviders(
      <>
        <LiveFrames />
        <TaskRelatedConversations taskId={taskId} />
      </>,
    )),
    user: userEvent.setup({ delay: null }),
  }
}
const videoFrame = (id: string, kind: 'video' | 'image' = 'video') => ({
  ...sessionEnvelope(id),
  payload: {
    id: crypto.randomUUID(),
    kind,
    operation: 'generate',
    shot_index: 1,
    status: 'pending',
  },
  session_id: id,
  type: 'event.generation.changed',
})
afterEach(() => vi.useRealTimers())

describe('需求单关联任务与实时同步', () => {
  it('失败重试、普通用户与治理者可见范围', async () => {
    const task = addMockTask('夏季口播视频')
    const own = addMockConversation('我的创作')
    own.taskId = task.id
    const other = addMockConversation('同事创作', undefined, mockGovernor.id)
    other.taskId = task.id
    let fail = true
    server.use(
      http.get('*/api/conversations/by-task/:id', () => (fail ? failJson('失败') : undefined)),
    )

    const plain = await renderRelated(task.id)
    expect(await screen.findByRole('alert')).toHaveTextContent('关联任务加载失败')
    fail = false
    await plain.user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('heading', { name: own.title })).toBeVisible()
    expect(
      screen.getByRole('link', { name: `打开任务：${own.title}（新标签页）` }),
    ).toHaveAttribute('href', `/c/${own.id}`)
    expect(screen.queryByRole('heading', { name: other.title })).toBeNull()
    plain.unmount()

    await renderRelated(task.id, mockGovernor)
    expect(await screen.findByRole('heading', { name: other.title })).toBeVisible()
    expect(screen.queryByText('仅我的任务')).toBeNull()
  })

  it.each([
    ['agent:read', '当前账号没有查看关联任务的权限'],
    ['generation:read', '当前账号没有查看视频的权限'],
  ])('缺少 %s 显示权限说明且不请求受限接口', async (perm, msg) => {
    const task = addMockTask('权限需求单')
    addMockConversation('权限对话').taskId = task.id
    const paths: string[] = []
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (p.startsWith('/api/conversations') || p === '/api/generations') paths.push(p)
    })
    await renderRelated(task.id, {
      ...mockAuthUser,
      permissions: mockAuthUser.permissions.filter((i) => i !== perm),
    })
    expect(await screen.findByText(msg)).toBeVisible()
    if (perm === 'agent:read') expect(paths).toEqual([])
    else
      expect(new Set(paths)).toEqual(
        new Set([`/api/conversations/by-task/${task.id}`, '/api/conversations/video-progress']),
      )
  })

  it('实时帧同步：忽略无关/图片帧，视频帧刷进度，新挂对话与重连触发重拉', async () => {
    const task = addMockTask('实时需求单')
    const conv = addMockConversation('空闲尝试', undefined, mockAuthUser.id)
    conv.taskId = task.id
    const reads = { list: 0, progress: 0, row: 0 }
    server.events.on('request:start', ({ request }) => {
      const p = new URL(request.url).pathname
      if (p.startsWith('/api/conversations/by-task/')) reads.list += 1
      if (p === `/api/conversations/${conv.id}`) reads.row += 1
      if (p === '/api/conversations/video-progress') reads.progress += 1
    })
    const own = await renderRelated(task.id)
    const row = await screen.findByRole('region', { name: conv.title })
    const p0 = reads.progress
    act(() => own.socket.deliver(videoFrame(crypto.randomUUID())))
    act(() => own.socket.deliver(videoFrame(conv.id, 'image')))
    await act(() => new Promise((r) => setTimeout(r, 40)))
    expect(reads.row).toBe(0)

    mockVideoProgress.set(conv.id, 'queued')
    act(() => own.socket.deliver(videoFrame(conv.id)))
    expect(await within(row).findByText('排队中', undefined, { timeout: 3000 })).toBeVisible()
    expect([reads.progress, reads.list]).toEqual([p0 + 1, 1])

    const added = addMockConversation('新挂上的尝试', undefined, mockAuthUser.id)
    added.taskId = task.id
    act(() =>
      own.socket.deliver({
        ...sessionEnvelope(added.id),
        payload: { ...added },
        session_id: added.id,
        type: 'event.session.updated',
      }),
    )
    expect(await screen.findByRole('region', { name: '新挂上的尝试' })).toBeVisible()
    expect(reads.list).toBe(2)

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    own.socket.onclose?.()
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    vi.useRealTimers()
    act(() => own.socket.deliver(SERVER_HELLO))
    await waitFor(() => expect(reads.list).toBe(3))
  })
})

describe('需求单发起创作', () => {
  it('创建/回执丢/503 幂等复用，404 换新对话', async () => {
    loginAs(mockAuthUser)
    const task = addMockTask('短靴创作需求', { deadline: '2099-01-01', description: '保留原文。' })

    const createIds: string[] = []
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/conversations')
        createIds.push(((await request.clone().json()) as { id: string }).id)
    })
    const prompts: { id: string; body: { prompt_id: string; content: unknown[] } }[] = []
    server.use(
      http.post(
        '*/api/conversations',
        async ({ request }) => {
          const b = (await request.json()) as { id: string; taskId: string; title: string }
          Object.assign(addMockConversation(b.title), { id: b.id, taskId: b.taskId })
          return HttpResponse.error()
        },
        { once: true },
      ),
      http.post('*/api/conversations/:id/prompts', async ({ params, request }) => {
        const id = String(params['id'])
        const body = (await request.json()) as { prompt_id: string; content: unknown[] }
        prompts.push({ body, id })
        if (!liveMockConversation(id)) return failJson('对话已不存在', 404)
        if (prompts.length === 1) return failJson('暂时无法发送')
        return HttpResponse.json({
          createdAt: new Date().toISOString(),
          promptId: body.prompt_id,
          status: 'queued',
        })
      }),
    )

    const { router } = await renderWithProviders(<StartCreation task={mockTaskOutput(task)} />)
    const user = userEvent.setup({ delay: null })
    const submit = () => screen.getByRole('button', { name: '开始创作' })

    await waitFor(() => expect(submit()).toBeEnabled())
    await user.click(submit())
    await waitFor(() => expect(createIds).toHaveLength(1))
    expect(prompts).toHaveLength(0)

    await user.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法发送')
    expect(createIds[1]).toBe(createIds[0])
    expect(JSON.stringify(prompts[0]?.body)).toContain('保留原文。')

    const removed = mockConversations[0]
    if (!removed) throw new Error('missing conversation')
    await fetch(`/api/conversations/${removed.id}`, { method: 'DELETE' })
    await user.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent('对话已不存在')
    expect(prompts[1]?.body).toEqual(prompts[0]?.body)

    await user.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/c\//))
    expect(prompts[2]?.id).not.toBe(removed.id)
    expect(live()[0]).toMatchObject({ agentId: 'replica', id: prompts[2]?.id, taskId: task.id })
  })
})
