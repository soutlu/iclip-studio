import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { PERMISSION, useUser } from '@/shared/auth'
import { Toaster } from '@/shared/ui/toast'
import {
  addMockTask,
  addMockUser,
  loginAs,
  mockAuthUser,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { momentLabel } from '@/shared/publications/publication-format'
import { addMockPublication } from '@/testing/mocks/publications'
import { mockDelivery, mockTaskProduct, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { TaskCreationStarter } from '../task-creation'
import type { TaskDetailTab } from '../task-labels'
import { TaskDetail } from './task-detail'

type Sent = { method: string; path: string; body: Promise<unknown> }

const me = () => mockTaskUser(mockAuthUser)
const governor = () => mockTaskUser(mockGovernor)
const wang = () => mockTaskUser(addMockUser('小王'))

const fakeCreation = (): TaskCreationStarter => ({
  agents: {
    error: null,
    items: [{ id: 'replica', name: '完全复刻' }],
    pending: false,
    retry: () => {},
  },
  start: vi.fn(() => Promise.resolve()),
})

function Harness({ creation, taskId }: { creation: TaskCreationStarter; taskId: string }) {
  const [tab, setTab] = useState<TaskDetailTab>('progress')
  const [open, setOpen] = useState(true)
  // 真实页面进来之前已经有登录用户（路由守卫），这里也等用户读回来再挂详情
  if (useUser().data === undefined) return null
  return (
    <>
      {open ? (
        <TaskDetail
          creation={creation}
          listed={undefined}
          nextId={null}
          onClose={() => setOpen(false)}
          onStep={() => {}}
          onTabChange={setTab}
          previousId={null}
          relatedContent={() => <p>关联对话内容</p>}
          tab={tab}
          taskId={taskId}
        />
      ) : (
        <p>已回到列表</p>
      )}
      <Toaster />
    </>
  )
}

/** 以测试用户（或给定的权限）打开这张单的详情。 */
const openDetail = async (
  task: MockTask,
  {
    creation = fakeCreation(),
    permissions,
  }: { creation?: TaskCreationStarter; permissions?: string[] } = {},
) => {
  loginAs(mockAuthUser, permissions === undefined ? {} : { permissions, roles: ['viewer'] })
  await renderWithProviders(<Harness creation={creation} taskId={task.id} />)
  await screen.findByRole('heading', { level: 1 })
  return { creation, user: userEvent.setup({ delay: null }) }
}

const recordWrites = () => {
  const sent: Sent[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith('/api/tasks')) return
    sent.push({
      body: request
        .clone()
        .text()
        .then((text) => (text === '' ? null : (JSON.parse(text) as unknown))),
      method: request.method,
      path: pathname,
    })
  })
  return sent
}
const writesOf = (sent: readonly Sent[]) =>
  sent.filter((each) => each.method !== 'GET').map((each) => `${each.method} ${each.path}`)
const lastWrite = (sent: readonly Sent[]) =>
  sent.filter((each) => each.method !== 'GET').at(-1)?.body

const file = (name: string, content = 'mp4', type = 'video/mp4') =>
  new File([content], name, { type })

const statusLine = (task: MockTask) => screen.getByText(`#${task.number}`).parentElement
const fact = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement
const button = (name: string) => screen.getByRole('button', { name })
const toasts = () => screen.getByRole('region', { name: /Notifications/ })

const ALL_ACTIONS = [
  '删除草稿',
  '继续编辑',
  '撤回需求',
  '复制为新单',
  '认领需求',
  '放弃认领',
  '开始创作',
  '提交交付物',
  '撤回交付',
  '提修改意见',
  '验收通过',
]

/** 已交付：V1 有修改意见，V2 待验收。 */
const sentBackV1 = () =>
  mockDelivery({
    deliveredAt: '2026-12-08T12:00:00Z',
    feedback: '片头节奏偏慢',
    outcome: 'changes_requested',
    resolvedAt: '2026-12-09T12:00:00Z',
    resolvedBy: governor(),
    url: 'https://drive.example.com/v1',
  })

const delivered = () => ({
  deliveries: [
    sentBackV1(),
    mockDelivery({
      deliveredAt: '2026-12-10T12:00:00Z',
      version: 2,
      video: {
        durationMs: 15_000,
        fileName: '需求单_V2.mp4',
        sizeBytes: 40_475_034,
        url: 'https://cdn.example.com/v2.mp4',
      },
    }),
  ],
  status: 'delivered' as const,
})

/** 已验收：只有一版，验收通过。 */
const accepted = (version = 1) => ({
  deliveries: [
    mockDelivery({
      deliveredAt: '2026-12-10T12:00:00Z',
      outcome: 'accepted',
      resolvedAt: '2026-12-11T12:00:00Z',
      resolvedBy: governor(),
      url: `https://drive.example.com/v${version}`,
      version,
    }),
  ],
  status: 'accepted' as const,
})

type Row = [string, () => Partial<MockTask>, string[]]

const MATRIX: Row[] = [
  [
    '草稿 · 下单人',
    () => ({ creator: me(), producer: null, status: 'draft' }),
    ['删除草稿', '继续编辑'],
  ],
  [
    '待认领 · 下单人',
    () => ({ creator: me(), producer: null, status: 'submitted' }),
    ['撤回需求', '复制为新单'],
  ],
  ['待认领 · 旁人', () => ({ producer: null, status: 'submitted' }), ['认领需求']],
  ['进行中 · 制作人', () => ({}), ['放弃认领', '开始创作', '提交交付物']],
  ['进行中 · 下单人', () => ({ creator: me(), producer: governor() }), ['复制为新单']],
  ['进行中 · 旁人', () => ({ producer: wang() }), []],
  ['已交付 · 制作人', () => delivered(), ['撤回交付']],
  [
    '已交付 · 下单人',
    () => ({ ...delivered(), creator: me(), producer: governor() }),
    ['复制为新单', '提修改意见', '验收通过'],
  ],
  // 存量数据里有下单人也是制作人的单，两组动作都给
  [
    '已交付 · 下单人兼制作人',
    () => ({ ...delivered(), creator: me(), producer: me() }),
    ['撤回交付', '复制为新单', '提修改意见', '验收通过'],
  ],
  ['已交付 · 旁人', () => ({ ...delivered(), producer: wang() }), []],
  [
    '已验收 · 下单人',
    () => ({ ...accepted(), creator: me(), producer: governor() }),
    ['复制为新单'],
  ],
  ['已验收 · 制作人', () => accepted(), []],
  ['已验收 · 旁人', () => ({ ...accepted(), producer: wang() }), []],
  [
    '已撤回 · 下单人',
    () => ({ creator: me(), producer: null, status: 'withdrawn' }),
    ['复制为新单'],
  ],
  ['已撤回 · 旁人', () => ({ producer: null, status: 'withdrawn' }), []],
]

const expectActions = (shown: readonly string[]) => {
  for (const name of ALL_ACTIONS) {
    if (shown.includes(name)) expect(button(name), name).toBeVisible()
    else expect(screen.queryByRole('button', { name }), name).toBeNull()
  }
}

describe('需求单详情的动作条', () => {
  // 测试用户默认是制作人、治理者是下单人，各行只改不同的地方
  it.each(MATRIX)('%s', async (_, overrides, shown) => {
    await openDetail(addMockTask('动作需求单', overrides()))
    expectActions(shown)
  })

  it.each([
    ['待认领', { producer: null, status: 'submitted' } as const, []],
    ['进行中 · 制作人', {}, []],
    ['已交付 · 下单人', { ...delivered(), creator: me() }, []],
  ])('只能查看的用户（%s）没有写按钮，也不能改产品图', async (_, overrides, shown) => {
    const task = addMockTask('只读需求单', {
      ...overrides,
      products: [mockTaskProduct('SBLS2407M', 'Black', ['https://example.com/a.jpg'])],
    })
    const { user } = await openDetail(task, {
      permissions: [PERMISSION.agentRead, PERMISSION.agentRun, PERMISSION.tasksRead],
    })
    expectActions(shown)
    await user.click(screen.getByRole('tab', { name: '需求信息' }))
    expectImageEditing(false)
  })

  it.each([
    ['进行中 · 制作人', {}, true],
    ['进行中 · 下单人', { creator: me(), producer: governor() }, false],
    ['进行中 · 旁人', { producer: wang() }, false],
    ['已交付 · 制作人', delivered(), false],
  ])('有写权限时，只有进行中单的制作人能改产品图（%s）', async (_, overrides, editable) => {
    const task = addMockTask('改图权限', {
      ...overrides,
      products: [mockTaskProduct('SBLS2407M', 'Black', ['https://example.com/a.jpg'])],
    })
    const { user } = await openDetail(task)
    await user.click(screen.getByRole('tab', { name: '需求信息' }))
    expectImageEditing(editable)
  })
})

const expectImageEditing = (editable: boolean) => {
  expect(button('查看第 1 款商品的产品图 1')).toBeVisible()
  for (const name of [
    '添加第 1 款商品的产品图',
    '移除第 1 款商品的产品图 1',
    '清空第 1 款商品的产品图',
  ]) {
    if (editable) expect(button(name), name).toBeVisible()
    else expect(screen.queryByRole('button', { name }), name).toBeNull()
  }
}

describe('需求单详情的动作', () => {
  it('认领成功后状态是进行中，制作人是当前用户', async () => {
    const first = addMockTask('先来的单', {
      creator: governor(),
      producer: null,
      status: 'submitted',
    })
    const { user } = await openDetail(first)
    await user.click(button('认领需求'))
    expect(await screen.findByText('已认领')).toBeVisible()
    await waitFor(() => expect(statusLine(first)).toHaveTextContent(/进行中$/))
    expect(fact('制作人')).toHaveTextContent('测试用户')
    expect(screen.queryByRole('button', { name: '认领需求' })).toBeNull()
  })

  it('认领撞上 409：显示后端文案，刷新出别人认领后的样子', async () => {
    const task = addMockTask('抢单', { creator: governor(), producer: null, status: 'submitted' })
    const { user } = await openDetail(task)
    const rival = wang()
    Object.assign(task, {
      claimedAt: new Date().toISOString(),
      producer: rival,
      status: 'producing',
    })
    await user.click(button('认领需求'))
    expect(await screen.findByText(/需求单不在待认领状态/)).toBeVisible()
    await waitFor(() => expect(statusLine(task)).toHaveTextContent(/进行中$/))
    expect(fact('制作人')).toHaveTextContent('小王')
    expect(screen.queryByRole('button', { name: '认领需求' })).toBeNull()
  })

  it('提交交付物：只填链接也能交付；非法链接就地提示不发请求', async () => {
    const task = addMockTask('交付需求单')
    const sent = recordWrites()
    const { user } = await openDetail(task)
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    expect(dialog).toHaveTextContent(`#${task.number}`)
    expect(within(dialog).getByText('本次交付为 V1')).toBeVisible()
    expect(within(dialog).getByText('视频和交付链接至少填一项')).toBeVisible()
    const confirm = within(dialog).getByRole('button', { name: '确认交付' })
    expect(confirm).toBeDisabled()

    const input = within(dialog).getByRole('textbox', { name: '交付链接' })
    await user.type(input, 'drive.example.com/final')
    await user.click(confirm)
    expect(within(dialog).getByText('请填写 http 或 https 开头的链接')).toBeVisible()
    expect(writesOf(sent)).toEqual([])

    await user.clear(input)
    await user.type(input, 'https://drive.example.com/final')
    await user.click(confirm)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writesOf(sent)).toEqual([`POST /api/tasks/${task.id}/deliver`])
    expect(await lastWrite(sent)).toEqual({
      deliveryUrl: 'https://drive.example.com/final',
      video: null,
    })
    expect(statusLine(task)).toHaveTextContent(/已交付$/)
    const deliveries = screen.getByRole('region', { name: '交付物' })
    const [row] = within(deliveries).getAllByRole('listitem')
    expect(row).toHaveTextContent(/^V1待验收交付链接测试用户 · /)
    const link = within(deliveries).getByRole('link', { name: 'https://drive.example.com/final' })
    expect(link).toHaveAttribute('href', 'https://drive.example.com/final')
    expect(link).toHaveAttribute('target', '_blank')
    expect(within(deliveries).queryByRole('button', { name: /^下载/ })).toBeNull()
    expect(screen.getByText('已提交交付物')).toBeVisible()
  })

  it('提交交付物：一次一个视频，可以移除重选；被提意见后再交付是下一版，文件名带版本号', async () => {
    const task = addMockTask('视频交付', {
      deliveries: [
        mockDelivery({ outcome: 'changes_requested', feedback: '换背景', resolvedBy: governor() }),
        mockDelivery({ outcome: 'withdrawn', resolvedBy: me(), version: 2 }),
      ],
    })
    const sent = recordWrites()
    const { user } = await openDetail(task)
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    // 撤回的版本也占号
    expect(within(dialog).getByText('本次交付为 V3')).toBeVisible()
    const picker = within(dialog).getByLabelText('选择交付视频')
    await user.upload(picker, file('初剪.mp4', 'first-cut'))
    const chosen = within(dialog).getByRole('group', { name: '交付视频' })
    expect(await within(chosen).findByText('9 B')).toBeVisible()
    // 选了一个之后不再有添加入口
    expect(within(dialog).queryByRole('button', { name: /选择视频/ })).toBeNull()

    await user.click(within(chosen).getByRole('button', { name: '移除 初剪.mp4' }))
    await user.click(within(dialog).getByRole('button', { name: /选择视频/ }))
    await user.upload(picker, file('成片.MOV', 'second', 'video/quicktime'))
    expect(await within(dialog).findByText('6 B')).toBeVisible()

    await user.click(within(dialog).getByRole('button', { name: '确认交付' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writesOf(sent)).toEqual([`POST /api/tasks/${task.id}/deliver`])
    expect(await lastWrite(sent)).toEqual({
      deliveryUrl: null,
      video: { fileName: '成片.MOV', uploadId: expect.any(String) },
    })
    expect(statusLine(task)).toHaveTextContent(/已交付$/)
    const deliveries = screen.getByRole('region', { name: '交付物' })
    // 交付后文件名由需求单标题与版本号生成，原名只取扩展名
    expect(within(deliveries).getByRole('button', { name: '播放 视频交付_V3.mov' })).toBeVisible()
    expect(within(deliveries).getByRole('button', { name: '下载 视频交付_V3.mov' })).toBeVisible()
  })

  it('提交交付物：视频没传完不能确认，失败的视频显示原因且要移除后才能确认', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.put('*/mock-oss/:uploadId', async () => {
        await held
        return new HttpResponse(null, { status: 200 })
      }),
    )
    const task = addMockTask('慢上传')
    const { user } = await openDetail(task)
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    await user.type(
      within(dialog).getByRole('textbox', { name: '交付链接' }),
      'https://drive.example.com/a',
    )
    const picker = within(dialog).getByLabelText('选择交付视频')
    await user.upload(picker, [file('慢.mp4')])
    expect(
      await within(dialog).findByRole('progressbar', { name: '慢.mp4 上传进度' }),
    ).toBeVisible()
    expect(within(dialog).getByText('视频上传中')).toBeVisible()
    const confirm = within(dialog).getByRole('button', { name: '确认交付' })
    expect(confirm).toBeDisabled()

    release()
    await waitFor(() => expect(confirm).toBeEnabled())
    expect(within(dialog).queryByRole('progressbar')).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: '移除 慢.mp4' }))

    // 选文件框只收视频；拖进来的文件不经它过滤，这里关掉过滤模拟拖入一张图
    const dropping = userEvent.setup({ applyAccept: false, delay: null })
    await dropping.upload(picker, [file('封面.png', 'png', 'image/png')])
    expect(
      await within(dialog).findByText('文件格式不受支持，无法上传；请选择 MP4 或 MOV 视频'),
    ).toBeVisible()
    expect(confirm).toBeDisabled()
    await user.click(within(dialog).getByRole('button', { name: '移除 封面.png' }))
    expect(confirm).toBeEnabled()
  })

  it.each([
    {
      name: '撤回需求',
      overrides: () => ({ creator: me(), producer: null, status: 'submitted' as const }),
      title: (n: number) => `撤回需求 #${n}？`,
      message: '撤回后，该需求会停止处理。需要重新提交时可以复制为新单。',
      confirm: '确认撤回',
      path: 'withdraw',
      after: { status: '已撤回', producer: '待分配', actions: ['复制为新单'], version: null },
      toast: '已撤回需求',
    },
    {
      name: '撤回交付',
      overrides: delivered,
      title: (n: number) => `撤回交付 #${n}？`,
      message: '撤回后，需求单回到进行中，这一版会标为已撤回。',
      confirm: '确认撤回',
      path: 'withdraw-delivery',
      after: {
        status: '进行中',
        producer: '测试用户',
        actions: ['放弃认领', '开始创作', '提交交付物'],
        version: /V2已撤回/,
      },
      toast: '已撤回交付',
    },
    {
      name: '验收通过',
      overrides: () => ({ ...delivered(), creator: me(), producer: governor() }),
      title: (n: number) => `验收通过 #${n} V2？`,
      message: '验收后需求单完成，这一版可以发布，之后不能再提修改意见。',
      confirm: '确认验收',
      path: 'accept',
      after: {
        status: '已验收',
        producer: '治理者',
        actions: ['复制为新单'],
        version: /V2已验收/,
      },
      toast: '已验收',
    },
    {
      name: '放弃认领',
      overrides: () => ({}),
      title: (n: number) => `放弃认领 #${n}？`,
      message: '放弃后，需求单将回到待认领，已关联的对话会保留。',
      confirm: '确认放弃',
      path: 'unclaim',
      after: { status: '待认领', producer: '待分配', actions: ['认领需求'], version: null },
      toast: '已放弃认领',
    },
  ])('$name：经确认弹窗后发出请求', async (each) => {
    const task = addMockTask('确认需求单', each.overrides())
    const sent = recordWrites()
    const { user } = await openDetail(task)
    await user.click(button(each.name))
    const dialog = await screen.findByRole('dialog', { name: each.title(task.number) })
    expect(within(dialog).getByText(each.message)).toBeVisible()
    expect(writesOf(sent)).toEqual([])
    // 取消后焦点回到触发的按钮
    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(button(each.name)).toHaveFocus())

    await user.click(button(each.name))
    const again = await screen.findByRole('dialog', { name: each.title(task.number) })
    await user.click(within(again).getByRole('button', { name: each.confirm }))
    await waitFor(() =>
      expect(statusLine(task)).toHaveTextContent(new RegExp(`${each.after.status}$`)),
    )
    expect(writesOf(sent)).toEqual([`POST /api/tasks/${task.id}/${each.path}`])
    expect(fact('制作人')).toHaveTextContent(each.after.producer)
    expectActions(each.after.actions)
    if (each.after.version !== null) {
      // 版本只增不删，这一版留着并标出结论
      const [latest] = within(screen.getByRole('region', { name: '交付物' })).getAllByRole(
        'listitem',
      )
      expect(latest).toHaveTextContent(each.after.version)
    }
    expect(within(toasts()).getByText(each.toast)).toBeVisible()
  })

  it('删除草稿：确认后 DELETE 并回到列表，不再读这张单', async () => {
    const draft = addMockTask('', { creator: me(), producer: null, status: 'draft' })
    const sent = recordWrites()
    const { user } = await openDetail(draft)
    await user.click(button('删除草稿'))
    const dialog = await screen.findByRole('dialog', { name: '删除草稿？' })
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    expect(await screen.findByText('已回到列表')).toBeVisible()
    const deleted = sent.findIndex((each) => each.method === 'DELETE')
    expect(sent[deleted]?.path).toBe(`/api/tasks/${draft.id}`)
    expect(
      sent.slice(deleted + 1).filter((each) => each.path === `/api/tasks/${draft.id}`),
    ).toEqual([])
  })

  it('继续编辑：弹窗按草稿预填，保存走 PUT', async () => {
    const draft = addMockTask('', {
      creator: me(),
      description: '还在整理参考',
      producer: null,
      products: [mockTaskProduct('SDLS26012W')],
      status: 'draft',
    })
    const sent = recordWrites()
    const { user } = await openDetail(draft)
    await user.click(button('继续编辑'))
    const dialog = await screen.findByRole('dialog', { name: '编辑草稿' })
    expect(within(dialog).getByRole('button', { name: /^SDLS26012W，第 1 款商品/ })).toBeVisible()
    const description = within(dialog).getByRole('textbox', { name: '需求描述' })
    expect(description).toHaveValue('还在整理参考')
    await user.type(description, '，补充开场')
    await user.click(within(dialog).getByRole('button', { name: '保存草稿' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writesOf(sent)).toEqual([`PUT /api/tasks/${draft.id}`])
    expect(await lastWrite(sent)).toMatchObject({ description: '还在整理参考，补充开场' })
  })

  it('复制为新单：下单字段预填、期望交付日空着，保存用新 id 走 POST', async () => {
    const task = addMockTask('原单', {
      country: 'GB',
      creator: me(),
      deadline: '2099-03-01',
      description: '复刻参考片的运镜',
      platform: 'TikTok',
      producer: governor(),
      products: [mockTaskProduct('SBLS2407M', 'Black', ['https://example.com/a.jpg'])],
      referenceUrls: ['https://example.com/ref'],
    })
    const sent = recordWrites()
    const { user } = await openDetail(task)
    await user.click(button('复制为新单'))
    const dialog = await screen.findByRole('dialog', { name: '新建需求单' })
    expect(within(dialog).getByRole('button', { name: /^SBLS2407M，第 1 款商品/ })).toBeVisible()
    expect(within(dialog).getByRole('textbox', { name: '需求描述' })).toHaveValue(
      '复刻参考片的运镜',
    )
    expect(within(dialog).getByRole('combobox', { name: '期望交付日期' })).toHaveTextContent(
      '选择日期',
    )
    await user.click(within(dialog).getByRole('button', { name: '保存草稿' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writesOf(sent)).toEqual(['POST /api/tasks'])
    const body = (await lastWrite(sent)) as Record<string, unknown>
    expect(body['id']).not.toBe(task.id)
    expect(body).toMatchObject({
      country: 'GB',
      deadline: null,
      description: '复刻参考片的运镜',
      platform: 'TikTok',
      products: [
        { color: 'Black', imageUrls: ['https://example.com/a.jpg'], styleNo: 'SBLS2407M' },
      ],
      referenceUrls: ['https://example.com/ref'],
    })
  })
})

describe('开始创作', () => {
  const products = (): Partial<MockTask> => ({
    description: '展示鞋面质感',
    products: [
      mockTaskProduct('SBLS2407M', 'Black', [
        'https://example.com/a.jpg',
        'https://example.com/b.jpg',
      ]),
      mockTaskProduct('SDKB2307W', 'Brown', ['https://example.com/c.jpg']),
    ],
  })

  it('选一个 Agent，把文字和全部产品图交给注入的开对话函数', async () => {
    const task = addMockTask('创作需求单', products())
    const { creation, user } = await openDetail(task)
    await user.click(button('开始创作'))
    await user.click(await screen.findByRole('menuitem', { name: '完全复刻' }))
    await waitFor(() => expect(creation.start).toHaveBeenCalledTimes(1))
    const [draft, agentId] = vi.mocked(creation.start).mock.calls[0] ?? []
    expect(agentId).toBe('replica')
    expect(draft?.taskId).toBe(task.id)
    const [text, ...images] = draft?.content ?? []
    expect(text).toMatchObject({ type: 'text' })
    expect(text?.type === 'text' ? text.text : '').toContain('展示鞋面质感')
    expect(text?.type === 'text' ? text.text : '').toContain('SDKB2307W')
    expect(images).toEqual(
      ['a', 'b', 'c'].map((name) => ({
        source: { kind: 'url', url: `https://example.com/${name}.jpg` },
        type: 'image',
      })),
    )
  })

  it('没有 agent:run 时按钮不可用并说明原因', async () => {
    const task = addMockTask('无权创作', products())
    const { creation, user } = await openDetail(task, {
      permissions: mockAuthUser.permissions.filter((each) => each !== PERMISSION.agentRun),
    })
    const start = button('开始创作')
    expect(start).toHaveAttribute('aria-disabled', 'true')
    await user.hover(start)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('当前账号没有运行任务的权限')
    await user.click(start)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(creation.start).not.toHaveBeenCalled()
  })
})

describe('处理进度', () => {
  it.each([
    ['待认领', { producer: null, status: 'submitted' } as const, [true, false, false, false], null],
    ['进行中', {}, [true, false, false, false], '进行中'],
    // 被提了修改意见，回到进行中
    ['回到进行中', { deliveries: [sentBackV1()] }, [true, false, false, false], '进行中'],
    ['已交付', delivered(), [true, true, true, false], null],
    ['已验收', accepted(), [true, true, true, true], null],
  ])('四步进度（%s）：已完成的打勾，进行中的一步标为当前', async (_, overrides, done, current) => {
    await openDetail(addMockTask('进度需求单', overrides))
    const steps = within(screen.getByRole('list', { name: '进度' })).getAllByRole('listitem')
    expect(
      steps.map((step) => within(step).queryByRole('img', { name: '已完成' }) !== null),
    ).toEqual(done)
    const marked = steps.filter((step) => step.getAttribute('aria-current') === 'step')
    expect(marked.map((step) => step.textContent?.slice(0, 3))).toEqual(
      current === null ? [] : [current],
    )
  })

  it('已交付取当前这一版的交付日，已验收取验收日；处理记录按版本写', async () => {
    const { deliveries, status } = accepted(2)
    await openDetail(
      addMockTask('日期需求单', {
        claimedAt: '2026-12-07T12:00:00Z',
        deliveries: [sentBackV1(), ...deliveries],
        status,
        submittedAt: '2026-12-06T12:00:00Z',
      }),
    )
    const steps = within(screen.getByRole('list', { name: '进度' })).getAllByRole('listitem')
    expect(steps.slice(2).map((step) => step.textContent)).toEqual(['已交付12/10', '已验收12/11'])
    const events = within(screen.getByRole('list', { name: '处理记录' })).getAllByRole('listitem')
    expect(events.map((event) => event.textContent?.replace(/^\S/, ''))).toEqual([
      expect.stringMatching(/^治理者验收通过 V2/),
      expect.stringMatching(/^测试用户完成交付 V2/),
      expect.stringMatching(/^治理者提出修改意见 V1/),
      expect.stringMatching(/^测试用户完成交付 V1/),
      expect.stringMatching(/认领需求/),
      expect.stringMatching(/提交需求/),
    ])
  })

  it.each([
    [
      '草稿',
      { creator: me(), producer: null, status: 'draft' } as const,
      '草稿尚未提交，制作团队暂不可见。',
    ],
    [
      '已撤回',
      { producer: null, status: 'withdrawn', withdrawnAt: '2026-12-11T12:00:00Z' } as const,
      '已于 12 月 11 日 撤回。',
    ],
  ])('%s不显示三步，只有一句说明', async (_, overrides, text) => {
    await openDetail(addMockTask('说明需求单', overrides))
    expect(screen.getByText(text)).toBeVisible()
    expect(screen.queryByRole('list', { name: '进度' })).toBeNull()
    expect(fact('制作人')).toHaveTextContent('待分配')
  })
})

describe('详情页签', () => {
  it.each([
    ['草稿', { creator: me(), producer: null, status: 'draft' } as const, false],
    ['待认领', { producer: null, status: 'submitted' } as const, false],
    ['已撤回', { producer: null, status: 'withdrawn' } as const, false],
    ['进行中', {}, true],
    ['已交付', delivered(), true],
    ['已验收', accepted(), true],
  ])('「关联对话」只在有制作人时出现（%s），内容来自注入', async (_, overrides, related) => {
    const task = addMockTask('页签需求单', overrides)
    const { user } = await openDetail(task)
    const tabs = screen.getAllByRole('tab').map((tab) => tab.textContent)
    expect(tabs).toEqual(related ? ['处理进度', '需求信息', '关联对话'] : ['处理进度', '需求信息'])
    if (!related) return
    await user.click(screen.getByRole('tab', { name: '关联对话' }))
    expect(screen.getByText('关联对话内容')).toBeVisible()
  })
})

describe('交付物的发布情况', () => {
  const PUBLISHED_AT = '2026-12-16T09:27:32Z'
  const CAPTURED_AT = '2026-12-18T06:31:32Z'
  const SCHEDULED_AT = '2026-12-24T10:40:18Z'

  /** 我是制作人的已交付单，两版；待验收的 V2 按 `status` 记一条发布，V1 不发布。 */
  const deliveredWith = (
    status: 'published' | 'publishing' | 'scheduled' | 'failed' | null,
    snapshots: Parameters<typeof addMockPublication>[1] = [],
  ) => {
    const task = addMockTask('发布情况', { ...delivered(), creator: governor(), producer: me() })
    const pending = task.deliveries.at(-1)
    if (status !== null && pending !== undefined) {
      addMockPublication(
        {
          deliveryId: pending.id,
          error: status === 'failed' ? '账号连接已断开' : null,
          externalUrl: status === 'published' ? 'https://social.example.test/p/1' : null,
          publishedAt: status === 'published' ? PUBLISHED_AT : null,
          scheduledAt: status === 'scheduled' ? SCHEDULED_AT : null,
          status,
          taskId: task.id,
        },
        snapshots,
      )
    }
    return task
  }

  const rows = () => within(screen.getByRole('region', { name: '交付物' })).getAllByRole('listitem')

  it('已发布有数据：时间与账号、打开链接、四项数据与较上一份的新增、数据截至；点一格切换趋势', async () => {
    const task = deliveredWith('published', [
      {
        capturedAt: '2026-12-16T23:00:00Z',
        day: '2026-12-17',
        values: { reactions: 10, views: 100 },
      },
      {
        capturedAt: CAPTURED_AT,
        day: '2026-12-18',
        values: { comments: 4, reactions: 12, views: 160 },
      },
    ])
    const { user } = await openDetail(task)
    const [row, other] = rows()
    if (row === undefined || other === undefined) throw new Error('缺交付物行')

    expect(
      await within(row).findByText(`已发布 · ${momentLabel(PUBLISHED_AT)} · iris_1017_`),
    ).toBeVisible()
    const link = within(row).getByRole('link', { name: '在 TikTok 打开' })
    expect(link).toHaveAttribute('href', 'https://social.example.test/p/1')
    expect(link).toHaveAttribute('target', '_blank')

    const data = within(row).getByRole('group', { name: '发布数据' })
    const cells = within(data)
      .getAllByRole('button')
      .map((cell) => cell.textContent)
    expect(cells).toEqual(['播放160+60', '点赞12+2', '评论4', '分享暂无'])
    expect(within(row).getByText(`数据截至 ${momentLabel(CAPTURED_AT)}`)).toBeVisible()

    expect(within(row).getByText('每日新增播放')).toBeVisible()
    await user.click(within(data).getByRole('button', { name: /^点赞/ }))
    expect(within(data).getByRole('button', { name: /^点赞/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(within(row).getByText('每日新增点赞')).toBeVisible()

    // 没有发布记录的版本保持原样
    expect(within(other).queryByText(/发布|打开/)).toBeNull()
  })

  it('只有一份快照时不写新增', async () => {
    const task = deliveredWith('published', [
      { capturedAt: CAPTURED_AT, day: '2026-12-18', values: { views: 100 } },
    ])
    await openDetail(task)
    const [row] = rows()
    if (row === undefined) throw new Error('缺交付物行')
    const data = await within(row).findByRole('group', { name: '发布数据' })
    expect(within(data).getByRole('button', { name: /^播放/ })).toHaveTextContent(/^播放100$/)
  })

  it.each([
    ['已发布暂无数据', 'published', '已发布，暂无数据'],
    ['发布中', 'publishing', '正在发布到 TikTok…'],
    ['已排期', 'scheduled', `已排期 · ${momentLabel(SCHEDULED_AT)} · iris_1017_`],
    ['发布失败', 'failed', '发布失败：账号连接已断开'],
  ] as const)('%s：照实写状态，不显示数据', async (_, status, text) => {
    await openDetail(deliveredWith(status))
    const [row] = rows()
    if (row === undefined) throw new Error('缺交付物行')
    expect(await within(row).findByText(text)).toBeVisible()
    expect(within(row).queryByRole('group', { name: '发布数据' })).toBeNull()
    expect(within(row).queryByText(/数据截至/)).toBeNull()
  })

  it.each([
    ['已发布', 'published', true],
    ['发布中', 'publishing', true],
    ['已排期', 'scheduled', true],
    ['发布失败', 'failed', false],
    ['没有发布记录', null, false],
  ] as const)('撤回交付（%s）', async (_, status, blocked) => {
    const { user } = await openDetail(deliveredWith(status))
    const withdraw = button('撤回交付')
    if (!blocked) {
      expect(withdraw).not.toHaveAttribute('aria-disabled')
      await user.click(withdraw)
      expect(await screen.findByRole('dialog', { name: /撤回交付/ })).toBeVisible()
      return
    }
    await waitFor(() => expect(button('撤回交付')).toHaveAttribute('aria-disabled', 'true'))
    await user.hover(button('撤回交付'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('视频已发布，不能撤回交付')
    await user.click(button('撤回交付'))
    expect(screen.queryByRole('dialog', { name: /撤回交付/ })).toBeNull()
  })
})
