import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useLiveConversations } from '@/features/conversations'
import { TasksRoute } from '@/features/tasks'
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
import { renderWithProviders } from '@/testing/render'
import { SERVER_HELLO, sessionEnvelope } from '@/testing/ws'
import { TaskRelatedConversations } from './-task-related-conversations'
import { useStartTaskCreation } from './-use-start-task-creation'

function LiveFrames() {
  useLiveConversations()
  return null
}
function CreationTasks() {
  return <TasksRoute creation={useStartTaskCreation()} />
}
type User = ReturnType<typeof userEvent.setup>
const live = () => mockConversations.filter((i) => i.deletedAt === null)
const fbtn = (el: HTMLElement, name: string | RegExp) => within(el).findByRole('button', { name })
const mitem = (name: string) => screen.findByRole('menuitem', { name })
const failJson = (detail: string, status = 503) => HttpResponse.json({ detail }, { status })
const renderRelated = async (who = mockAuthUser) => {
  loginAs(who)
  server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [] })))
  return {
    ...(await renderWithProviders(
      <>
        <LiveFrames />
        <TasksRoute relatedContent={(id) => <TaskRelatedConversations taskId={id} />} />
      </>,
    )),
    user: userEvent.setup({ delay: null }),
  }
}
const openTask = async (user: User, title: string) => {
  const all = await screen.findByRole('region', { name: '全部需求单' })
  await user.click(await fbtn(all, `查看需求：${title}`))
  return screen.findByRole('dialog', { name: title })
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
  it('折叠保表单与重开恢复、失败重试、普通用户与治理者可见范围', async () => {
    const task = addMockTask('夏季口播视频')
    const own = addMockConversation('我的创作')
    own.taskId = task.id
    const other = addMockConversation('同事创作', undefined, mockGovernor.id)
    other.taskId = task.id
    let fail = true
    server.use(
      http.get('*/api/conversations/by-task/:id', () => (fail ? failJson('失败') : undefined)),
    )

    const plain = await renderRelated()
    const dlg = await openTask(plain.user, task.title)
    const panel = await within(dlg).findByRole('complementary', { name: '关联任务与视频' })
    expect(await within(panel).findByRole('alert')).toHaveTextContent('关联任务加载失败')
    fail = false
    await plain.user.click(within(panel).getByRole('button', { name: '重试' }))
    expect(await within(panel).findByRole('heading', { name: own.title })).toBeVisible()
    expect(
      within(panel).getByRole('link', { name: `打开任务：${own.title}（新标签页）` }),
    ).toHaveAttribute('href', `/c/${own.id}`)
    expect(within(panel).queryByRole('heading', { name: other.title })).toBeNull()

    await plain.user.type(within(dlg).getByLabelText('创作要求'), '未保存要求')
    await plain.user.click(within(panel).getByRole('button', { name: '收起关联任务与视频' }))
    expect(within(dlg).queryByRole('complementary')).toBeNull()
    expect(within(dlg).getByLabelText('创作要求')).toHaveValue('未保存要求')
    await plain.user.click(within(dlg).getByRole('button', { name: '关闭' }))
    expect(
      await within(await openTask(plain.user, task.title)).findByRole('complementary'),
    ).toBeVisible()
    plain.unmount()

    const gov = await renderRelated(mockGovernor)
    const govPanel = await within(await openTask(gov.user, task.title)).findByRole('complementary')
    expect(await within(govPanel).findByRole('heading', { name: other.title })).toBeVisible()
    expect(within(govPanel).queryByText('仅我的任务')).toBeNull()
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
    const { user } = await renderRelated({
      ...mockAuthUser,
      permissions: mockAuthUser.permissions.filter((i) => i !== perm),
    })
    const panel = await within(await openTask(user, task.title)).findByRole('complementary')
    expect(await within(panel).findByText(msg)).toBeVisible()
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
    const own = await renderRelated()
    const row = await within(await openTask(own.user, task.title)).findByRole('region', {
      name: conv.title,
    })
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
  it('不预选 Agent，名册失败重试/空名册禁用，选定后发起；创建/回执丢/503 幂等复用，404 换新对话', async () => {
    loginAs(mockAuthUser)
    const task = addMockTask('短靴创作需求')
    Object.assign(task, {
      assigneeUserIds: [mockAuthUser.id],
      deadline: '2099-01-01T12:00:00Z',
      inputs: { ...task.inputs, creative_requirement: '保留原文。' },
      status: 'confirmed',
    })

    const createIds: string[] = []
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/conversations')
        createIds.push(((await request.clone().json()) as { id: string }).id)
    })
    const prompts: { id: string; body: { prompt_id: string; content: unknown[] } }[] = []
    server.use(
      http.get('*/api/conversations/agents', () => failJson('目录失败'), { once: true }),
      http.get(
        '*/api/conversations/agents',
        () => HttpResponse.json({ default: null, items: [] }),
        { once: true },
      ),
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

    const { queryClient, router } = await renderWithProviders(<CreationTasks />)
    const user = userEvent.setup({ delay: null })
    const mine = await screen.findByRole('region', { name: '我的需求单' })
    await user.click(await fbtn(mine, /短靴创作需求/))
    await user.click(await screen.findByRole('button', { name: '开始创作' }))
    const preview = await screen.findByRole('dialog', { name: '发起创作' })
    const submit = () => screen.getByRole('button', { name: /确认并开始|重试发送/ })

    expect(submit()).toBeDisabled()
    await user.click(await fbtn(preview, 'Agent 加载失败'))
    await user.click(await mitem('重新加载 Agent'))
    expect(await fbtn(preview, '暂无可用 Agent')).toBeVisible()
    await queryClient.invalidateQueries()
    await user.click(await fbtn(preview, '请选择 Agent'))
    await user.click(await mitem('完全复刻'))

    await user.click(submit())
    await waitFor(() => expect(createIds).toHaveLength(1))
    expect(prompts).toHaveLength(0)

    await user.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法发送')
    expect(createIds[1]).toBe(createIds[0])

    task.inputs = { ...task.inputs, creative_requirement: '后来改动' }
    const removed = mockConversations[0]
    if (!removed) throw new Error('missing conversation')
    await fetch(`/api/conversations/${removed.id}`, { method: 'DELETE' })
    await user.click(submit())
    expect(await screen.findByRole('alert')).toHaveTextContent('对话已不存在')
    expect(prompts[1]?.body).toEqual(prompts[0]?.body)
    expect(JSON.stringify(prompts[1]?.body)).not.toContain('后来改动')

    await user.click(submit())
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/c\//))
    expect(prompts[2]?.id).not.toBe(removed.id)
    expect(live()[0]).toMatchObject({ agentId: 'replica', id: prompts[2]?.id, taskId: task.id })
  })
})
