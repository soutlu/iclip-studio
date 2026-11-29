import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskPreview } from '@/shared/lib/task-preview'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { mockLatestMasterUrls, mockVideoProgress } from '@/testing/mocks/conversations'
import {
  addMockConversation,
  addMockTask,
  addMockUser,
  loginAs,
  mockAuthUser,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { sessionEnvelope } from '@/testing/ws'
import { DEFAULT_AUDIT_FILTERS, type AuditFilters } from '../audit.api'
import { useLiveConversations } from '../conversations.live'
import { ConversationsRoute } from './conversations-route'

const RUNNING = { busy: true, lastTurnReason: null, pendingInteraction: 'none' } as const
const COMPLETED = { busy: false, lastTurnReason: 'completed', pendingInteraction: 'none' } as const
type RouteProps = {
  tasks?: readonly { id: string; label: string }[]
  previews?: ReadonlyMap<string, TaskPreview>
}

function StatefulRoute({ tasks = [], previews = new Map() }: RouteProps) {
  useLiveConversations()
  const [filters, setFilters] = useState<AuditFilters>(DEFAULT_AUDIT_FILTERS)
  return (
    <ConversationsRoute
      filters={filters}
      onFiltersChange={setFilters}
      taskPreviewState="ready"
      taskPreviews={previews}
      tasks={{ error: undefined, isPending: false, onRetry: undefined, options: tasks }}
    />
  )
}
const renderRoute = async (props: RouteProps = {}) => {
  loginAs(mockAuthUser, { permissions: [...mockAuthUser.permissions, 'users:manage'] })
  return { ...(await renderWithProviders(<StatefulRoute {...props} />)), user: userEvent.setup() }
}
const rowOf = (title: string) => screen.findByRole('link', { name: new RegExp(title) })
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })
const radio = (name: string) => screen.getByRole('radio', { name })
const listLinks = () => within(screen.getByRole('list')).getAllByRole('link')

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ConversationsRoute', () => {
  it('封面按商品图 > OSS 首帧降级，非 OSS 与加载失败回退空态', async () => {
    const imgUrl = 'https://bucket.oss-ap-southeast-1.aliyuncs.com/p/s.jpg'
    const master = 'https://bucket.oss-ap-southeast-1.aliyuncs.com/m/c.mp4'
    const [withImg, noImg] = [addMockTask('有图'), addMockTask('无图')]
    const [both, frameOnly] = [addMockConversation('都有'), addMockConversation('仅素材片')]
    both.taskId = withImg.id
    frameOnly.taskId = noImg.id
    mockLatestMasterUrls.set(both.id, master)
    mockLatestMasterUrls.set(frameOnly.id, master)
    mockLatestMasterUrls.set(addMockConversation('非OSS').id, 'https://example.com/c.webm')

    await renderRoute({
      previews: new Map([
        [withImg.id, { imageUrl: imgUrl, requirement: '', title: withImg.title }],
        [noImg.id, { imageUrl: null, requirement: '', title: noImg.title }],
      ]),
    })
    const bothRow = await rowOf('都有')
    const img = within(bothRow).getByRole('img', { name: '都有的封面' })
    expect(img).toHaveAttribute('src', `${imgUrl}?x-oss-process=image/resize,s_160/format,webp`)
    expect(within(await rowOf('仅素材片')).getByRole('img')).toHaveAttribute(
      'src',
      `${master}?x-oss-process=video/snapshot,t_0,f_jpg,w_256,h_0,m_fast`,
    )
    expect(within(await rowOf('非OSS')).queryByRole('img')).toBeNull()
    fireEvent.error(img)
    expect(within(bothRow).queryByRole('img')).toBeNull()
  })

  it('状态/已删除/需求单筛选、浮层切换重置与用户名册 503 重试', async () => {
    const other = addMockUser('小王')
    const task = addMockTask('秋季新品')
    const add = (title: string, at: string, extra = {}) =>
      Object.assign(addMockConversation(title, at), extra)
    add('小王的秋季片', '2026-09-02T00:00:00Z', {
      activity: RUNNING,
      ownerUserId: other.id,
      taskId: task.id,
    })
    add('跑完的片', '2026-08-30T00:00:00Z', {
      activity: COMPLETED,
      completedAt: '2026-08-31T00:00:00Z',
      lastRunId: 'r1',
      ownerUserId: other.id,
    })
    const gone = add('删掉的片', '2026-09-03T00:00:00Z', {
      deletedAt: '2026-09-04T00:00:00Z',
      ownerUserId: other.id,
    })
    server.use(
      http.get('*/api/users', () => HttpResponse.json({ detail: '暂不可用' }, { status: 503 }), {
        once: true,
      }),
    )
    const { user } = await renderRoute({ tasks: [{ id: task.id, label: task.title }] })
    const theirsRow = await rowOf('小王的秋季片')

    await user.click(btn('用户：用户'))
    const uDlg = await screen.findByRole('dialog', { name: '选择用户' })
    expect(await within(uDlg).findByRole('alert')).toBeVisible()
    await user.click(btn('重新加载', uDlg))
    expect(await within(theirsRow).findByText('小王')).toBeVisible()
    fireEvent.change(within(uDlg).getByRole('combobox', { name: '搜索用户' }), {
      target: { value: '小王' },
    })
    await user.click(btn('需求单：需求单'))
    expect(screen.queryByRole('dialog', { name: '选择用户' })).toBeNull()
    const tDlg = await screen.findByRole('dialog', { name: '选择需求单' })
    await user.click(within(tDlg).getByRole('option', { name: '秋季新品' }))
    await waitFor(() => expect(listLinks()).toHaveLength(1))
    await user.click(btn('需求单：秋季新品'))
    await user.click(await screen.findByRole('option', { name: '秋季新品', selected: true }))

    await user.click(radio('已完成'))
    await waitFor(() => expect(screen.queryByRole('link', { name: /小王的秋季片/ })).toBeNull())
    expect(await rowOf('跑完的片')).toBeVisible()
    await user.click(radio('全部'))
    await user.click(radio('已删除'))
    expect(within(await rowOf('删掉的片')).getByText(/^已删除 ·/)).toHaveAttribute(
      'datetime',
      gone.deletedAt,
    )
    await user.click(radio('不限'))
    await waitFor(() => expect(listLinks()).toHaveLength(3))
  })

  it('实时帧同步视频角标/封面/状态/新行，每页 50 条滚底续读余量', async () => {
    const other = addMockUser('小王')
    const theirs = Object.assign(addMockConversation('小王的秋季片'), { ownerUserId: other.id })
    mockVideoProgress.set(theirs.id, 'queued')
    const v1 = await renderRoute()
    expect(await within(await rowOf('小王的秋季片')).findByText('排队中')).toBeVisible()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const master = 'https://bucket.oss-ap-southeast-1.aliyuncs.com/m/new.mp4'
    mockVideoProgress.set(theirs.id, 'running')
    mockLatestMasterUrls.set(theirs.id, master)
    theirs.activity = RUNNING
    const fresh = Object.assign(addMockConversation('刚开的片'), {
      activity: RUNNING,
      ownerUserId: other.id,
    })
    const send = (id: string, type: string, payload: unknown) =>
      v1.socket.deliver({ ...sessionEnvelope(id), payload, session_id: id, type })
    send(theirs.id, 'event.generation.changed', {
      id: 'j',
      kind: 'video',
      operation: 'generate',
      status: 'completed',
    })
    send(theirs.id, 'event.session.work_changed', { busy: true, pending_interaction: 'none' })
    send(fresh.id, 'event.session.work_changed', { busy: true, pending_interaction: 'none' })
    await act(async () => {
      await Promise.resolve()
      vi.advanceTimersByTime(1500)
    })
    await vi.waitFor(() => {
      const link = screen.getByRole('link', { name: /小王的秋季片/ })
      expect(link).toHaveTextContent('生成中')
      expect(link).toHaveTextContent('进行中')
      expect(within(link).getByRole('img')).toHaveAttribute(
        'src',
        `${master}?x-oss-process=video/snapshot,t_0,f_jpg,w_256,h_0,m_fast`,
      )
      expect(screen.getByRole('link', { name: /刚开的片/ })).toHaveTextContent('进行中')
    })
    v1.unmount()
    vi.useRealTimers()

    for (let i = 0; i < 53; i += 1)
      addMockConversation(`第${i}段`, new Date(Date.UTC(2026, 7, 1, 0, i)).toISOString())
    const viewport = stubIntersectionObserver()
    await renderRoute()
    expect(await screen.findByText('已显示 50 / 55')).toBeVisible()
    await viewport.scroll(true)
    await waitFor(() => expect(listLinks()).toHaveLength(55))
  })
})
