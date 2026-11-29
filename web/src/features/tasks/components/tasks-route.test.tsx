import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/shared/api/client'
import { zTaskInputsOutput } from '@/shared/api/generated/zod.gen'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { makeMediaUpload } from '@/testing/media-upload'
import { loginAs, mockAuthUser, mockTasks, type MockUser } from '@/testing/mocks/handlers'
import { mockCreatedAt } from '@/testing/mocks/paging'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import type { TaskCreationAgents, TaskCreationDraft } from '../task-creation'
import { TasksRoute } from './tasks-route'

const AGENTS: TaskCreationAgents = {
  items: [{ id: 'storyboard', name: '分镜 Agent' }],
  pending: false,
  error: null,
  retry: () => undefined,
}
const makeTask = (overrides: Partial<(typeof mockTasks)[number]> = {}) => ({
  assigneeUserIds: [],
  createdAt: new Date().toISOString(),
  creatorUserId: mockAuthUser.id,
  deadline: null,
  id: crypto.randomUUID(),
  inputs: zTaskInputsOutput.parse({
    products: [{ style_no: 'DEMO24001W', image_oss_urls: [] }],
    reference_image_oss_urls: { model: [], outfit: [], prop: [] },
    reference_video_oss_url: null,
    video_spec: { aspect_ratio: null, duration_seconds: null },
  }),
  priority: 0,
  status: 'draft' as const,
  title: '未命名需求单',
  updatedAt: new Date().toISOString(),
  ...overrides,
})
const renderLoggedIn = (
  start?: (d: TaskCreationDraft, a: string) => Promise<void>,
  overrides: Partial<MockUser> = {},
) => {
  loginAs(mockAuthUser, overrides)
  return renderWithProviders(
    <TasksRoute {...(start ? { creation: { agents: AGENTS, start } } : {})} />,
  )
}
const fill = (s: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(s).getByLabelText(label), { target: { value } })
const btn = (s: HTMLElement, name: string) => within(s).getByRole('button', { name })
const qBtn = (s: HTMLElement, name: string) => within(s).queryByRole('button', { name })
const reg = (name: string) => within(screen.getByRole('region', { name }))
const chooseAgent = async (user: ReturnType<typeof userEvent.setup>, d: HTMLElement) => {
  await user.click(btn(d, '请选择 Agent'))
  await user.click(await screen.findByRole('menuitem', { name: '分镜 Agent' }))
}

afterEach(() => vi.unstubAllGlobals())

describe('TasksRoute', () => {
  it('我的需求单收起一行与搜索恢复；首屏与滚动续页失败重试接续', async () => {
    const getStyle = window.getComputedStyle.bind(window)
    vi.stubGlobal('getComputedStyle', (el: Element, pseudo?: string | null) =>
      Object.defineProperty(getStyle(el, pseudo), 'gridTemplateColumns', {
        value: '196px 196px 196px 196px',
      }),
    )
    mockTasks.push(
      ...Array.from({ length: 5 }, (_, i) =>
        makeTask({
          assigneeUserIds: [mockAuthUser.id],
          createdAt: mockCreatedAt(),
          status: 'confirmed',
          title: `认领 ${i + 1}`,
        }),
      ),
    )
    const user = userEvent.setup()
    const { unmount } = await renderLoggedIn()
    const mine = reg('我的需求单')
    const mineCards = () => mine.getAllByRole('button', { name: /^查看需求：/ })
    await user.click(await mine.findByRole('button', { name: '展开更多' }))
    expect(mineCards()).toHaveLength(5)
    await user.click(mine.getByRole('button', { name: '收起' }))
    const search = screen.getByRole('textbox', { name: '搜索需求单' })
    fireEvent.change(search, { target: { value: '认领 1' } })
    expect(mineCards()).toHaveLength(1)
    fireEvent.change(search, { target: { value: '' } })
    expect(mineCards()).toHaveLength(4)
    unmount()

    const pages = ['一', '二', '三'].map((t) => makeTask({ status: 'published', title: t }))
    const cursors: (string | null)[] = []
    let [firstDown, p2Down] = [true, true]
    server.use(
      http.get('*/api/tasks', ({ request }) => {
        const p = new URL(request.url).searchParams
        if (firstDown) return new HttpResponse(null, { status: 500 })
        if (p.get('claimedBy') === 'me')
          return HttpResponse.json({ items: [], nextCursor: null, total: 0 })
        const c = p.get('cursor')
        cursors.push(c)
        if (c === null) return HttpResponse.json({ items: [pages[0]], nextCursor: 'p2', total: 3 })
        if (c === 'p3') return HttpResponse.json({ items: [pages[2]], nextCursor: null, total: 3 })
        return p2Down
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json({ items: [pages[1]], nextCursor: 'p3', total: 3 })
      }),
    )
    const viewport = stubIntersectionObserver()
    await renderLoggedIn()
    const all = reg('全部需求单')
    expect(await all.findByRole('alert')).toHaveTextContent('读取需求单列表失败')
    firstDown = false
    await user.click(all.getByRole('button', { name: '重新加载' }))
    expect(await all.findByText('已显示 1 / 3')).toBeVisible()
    await viewport.scroll(true)
    expect(await all.findByRole('alert')).toHaveTextContent('读取需求单列表失败')
    p2Down = false
    await user.click(all.getByRole('button', { name: '重新加载' }))
    expect(await all.findByRole('button', { name: '查看需求：三' })).toBeVisible()
    expect(cursors).toEqual([null, 'p2', 'p2', 'p3'])
  })

  it('创建多款商品、规格归一化并回读冻结款号；并行上传完成才启用创建', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
    const ids = ['5baea4c7-4d82-48a2-9d3b-62c9f2f1b101', '5baea4c7-4d82-48a2-9d3b-62c9f2f1b102']
    let signed = 0
    const releases: (() => void)[] = []
    const gates = ids.map(() => new Promise<void>((r) => releases.push(r)))
    server.use(
      http.post('*/api/uploads/sign', () => {
        const uploadId = ids[signed++]
        return HttpResponse.json({
          uploadId,
          upload: {
            expiresAt: '2026-10-01T00:00:00Z',
            headers: {},
            url: `http://localhost/mock-oss/${uploadId}`,
          },
        })
      }),
      http.post('*/api/uploads/:id/confirm', async ({ params }) => {
        const id = String(params['id'])
        await gates[id === ids[0] ? 0 : 1]
        return HttpResponse.json(makeMediaUpload({ id, url: `http://localhost/mock-oss/${id}` }))
      }),
    )
    const user = userEvent.setup()
    await renderLoggedIn()
    await user.click(await screen.findByRole('button', { name: '新建需求单' }))
    const d = await screen.findByRole('dialog')
    fill(d, '需求单名称', '新品测评')
    fill(d, '商品 1 款号', 'SKU-1')
    fill(d, '发布平台', 'douyin')
    fill(d, '视频类型', 'product_showcase')
    expect(within(d).getByLabelText('发布平台')).toHaveValue('抖音')
    await user.click(btn(d, '添加商品'))
    await user.click(btn(d, '添加商品'))
    fill(d, '商品 3 款号', 'SKU-3')
    await user.click(btn(d, '移除商品 2'))
    expect(within(d).getByLabelText('商品 2 款号')).toHaveValue('SKU-3')

    await user.upload(
      within(d).getByLabelText('选择商品 1 图片文件'),
      new File(['a'], 'a.png', { type: 'image/png' }),
    )
    await waitFor(() => expect(signed).toBe(1))
    expect(qBtn(d, '添加商品')).toBeNull()
    fireEvent.drop(within(d).getByRole('group', { name: '模特参考图' }), {
      dataTransfer: {
        files: [new File(['b'], 'b.png', { type: 'image/png' })],
        items: [],
        types: ['Files'],
      },
    })
    await waitFor(() => expect(signed).toBe(2))
    fill(d, '创作要求', '上传期间保留')
    releases[0]?.()
    expect(await within(d).findByRole('button', { name: '预览商品 1 图片 1' })).toBeVisible()
    expect(btn(d, '创建需求单')).toBeDisabled()
    releases[1]?.()
    await waitFor(() => expect(btn(d, '创建需求单')).toBeEnabled())
    await user.click(btn(d, '创建需求单'))

    expect(await screen.findByText('新品测评')).toBeVisible()
    expect(mockTasks[0]?.inputs).toMatchObject({
      creative_requirement: '上传期间保留',
      reference_image_oss_urls: { model: [`http://localhost/mock-oss/${ids[1]}`] },
      video_spec: { platform: 'douyin', video_type: 'product_showcase' },
    })
    await user.click(screen.getByText('新品测评'))
    const reopened = await screen.findByRole('dialog')
    expect(within(reopened).getByLabelText('商品 2 款号')).toBeDisabled()
    expect(qBtn(reopened, '添加商品')).toBeNull()
  })

  it('重命名归属、详情 503 重试、创作前置守卫与各状态/权限冻结规则', async () => {
    const mineTask = makeTask({
      assigneeUserIds: [mockAuthUser.id],
      status: 'confirmed',
      title: '我的需求',
    })
    mineTask.inputs.creative_requirement = '保留原文'
    mockTasks.push(
      mineTask,
      makeTask({ deadline: '2026-10-01T12:00:00Z', title: '待发布草稿' }),
      makeTask({ status: 'published', title: '已发布需求' }),
    )
    const sent: TaskCreationDraft[] = []
    const user = userEvent.setup()
    const { unmount } = await renderLoggedIn(async (d) => {
      sent.push(d)
      if (sent.length === 1) throw new ApiError(503, '启动连接失败')
    })

    const [mine, all] = [reg('我的需求单'), reg('全部需求单')]
    await mine.findByText('我的需求')
    expect(all.queryByRole('button', { name: '更多操作' })).toBeNull()
    await user.click(mine.getByRole('button', { name: '更多操作' }))
    await user.click(await screen.findByRole('menuitem', { name: '重命名' }))
    const ren = await screen.findByRole('dialog', { name: '重命名需求单' })
    fill(ren, '新的需求单名称', '改名需求')
    await user.click(btn(ren, '保存'))
    await waitFor(() => expect(mineTask.title).toBe('改名需求'))

    let failDetail = true
    server.use(
      http.get('*/api/tasks/:id', ({ params }) =>
        params['id'] === mineTask.id && failDetail
          ? HttpResponse.json({ detail: '无法读取' }, { status: 503 })
          : undefined,
      ),
    )
    await user.click(mine.getByText('改名需求'))
    const retry = await screen.findByRole('dialog')
    expect(await within(retry).findByRole('alert')).toHaveTextContent('无法读取')
    failDetail = false
    await user.click(btn(retry, '重试'))
    fill(retry, '创作要求', '未保存改动')
    expect(btn(retry, '开始创作')).toBeDisabled()
    fill(retry, '创作要求', '保留原文')
    await user.click(btn(retry, '开始创作'))

    let preview = await screen.findByRole('dialog', { name: '发起创作' })
    await chooseAgent(user, preview)
    await user.click(btn(preview, '确认并开始'))
    expect(await within(preview).findByRole('alert')).toHaveTextContent('启动连接失败')
    await user.click(btn(preview, '确认并开始'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent[1]).toBe(sent[0])

    await user.click(mine.getByText('改名需求'))
    await user.click(btn(await screen.findByRole('dialog'), '开始创作'))
    preview = await screen.findByRole('dialog', { name: '发起创作' })
    mineTask.status = 'withdrawn'
    mineTask.inputs.creative_requirement = '他处改写'
    await chooseAgent(user, preview)
    await user.click(btn(preview, '确认并开始'))
    expect(await within(preview).findByRole('alert')).toHaveTextContent('需求单已撤回')
    expect(within(preview).getByLabelText<HTMLTextAreaElement>('发送文字预览').value).not.toContain(
      '他处改写',
    )
    await user.click(btn(preview, '关闭'))

    await user.click(all.getByText('待发布草稿'))
    const d1 = await screen.findByRole('dialog')
    fill(d1, '创作要求', '改动')
    expect(btn(d1, '发布')).toBeDisabled()
    await user.click(btn(d1, '关闭'))

    await user.click(mine.getByText('改名需求'))
    const ro = await screen.findByRole('dialog')
    expect(within(ro).getByLabelText('创作要求')).toBeDisabled()
    expect(qBtn(ro, '保存')).toBeNull()
    unmount()

    await renderLoggedIn(undefined, { permissions: ['tasks:read'] })
    await user.click(await screen.findByText('已发布需求'))
    expect(within(await screen.findByRole('dialog')).getByLabelText('创作要求')).toBeDisabled()
  })
})
