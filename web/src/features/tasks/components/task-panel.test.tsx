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
import { mockDelivery, mockTaskProduct, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { TaskConversationOptions, TaskCreationStarter } from '../task-creation'
import { DEFAULT_TASK_LIST } from '../tasks.api'
import { TasksRoute } from './tasks-route'

type Sent = { method: string; path: string; body: Promise<unknown> }
type User = ReturnType<typeof userEvent.setup>

const me = () => mockTaskUser(mockAuthUser)
const governor = () => mockTaskUser(mockGovernor)
const wang = () => mockTaskUser(addMockUser('小王'))

const NO_CONVERSATIONS: TaskConversationOptions = {
  error: null,
  items: [],
  pending: false,
  retry: () => {},
}

const fakeCreation = (conversations = NO_CONVERSATIONS) => ({
  conversations: ((_taskId, render) =>
    render(conversations)) satisfies TaskCreationStarter['conversations'],
  open: vi.fn<TaskCreationStarter['open']>(),
})

function Harness({ creation, taskId }: { creation: TaskCreationStarter; taskId: string }) {
  const [list, setList] = useState(DEFAULT_TASK_LIST)
  const [expanded, setExpanded] = useState<string | null>(taskId)
  // 真实页面进来之前已经有登录用户（路由守卫），这里也等用户读回来再挂
  if (useUser().data === undefined) return null
  return (
    <>
      <TasksRoute
        creation={creation}
        expanded={expanded}
        list={list}
        onExpandedChange={setExpanded}
        onListChange={setList}
        relatedContent={() => <p>关联对话内容</p>}
      />
      <output aria-label="展开的单">{expanded ?? ''}</output>
      <Toaster />
    </>
  )
}

/** 以测试用户（或给定的权限）在列表里展开这张单。 */
const openPanel = async (
  task: MockTask,
  {
    creation = fakeCreation(),
    permissions,
  }: { creation?: TaskCreationStarter; permissions?: string[] } = {},
) => {
  loginAs(mockAuthUser, permissions === undefined ? {} : { permissions, roles: ['viewer'] })
  await renderWithProviders(<Harness creation={creation} taskId={task.id} />)
  await screen.findByRole('region', { name: '需求详情' })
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

const panel = () => screen.getByRole('region', { name: '需求详情' })
/** 行按钮的名称是「#编号 标题 状态」。 */
const row = (task: MockTask) =>
  screen.getByRole('button', { name: new RegExp(`^#${task.number} `), expanded: true })
// 头部的人员一行：「下单人 某某 · 制作人 某某」
const people = () => within(panel()).getByText('下单人').closest('p')
const button = (name: string) => within(panel()).getByRole('button', { name })
const toasts = () => screen.getByRole('region', { name: /Notifications/ })
const timelineItems = () =>
  within(within(panel()).getByRole('list', { name: '交付时间线' })).getAllByRole('listitem')

/** 面板里能做的动作：底部动作行的按钮加「⋯」菜单里的动作（复制编号、复制标题不算）。 */
const panelActions = async (user: User) => {
  const footer = within(panel()).queryByRole('group', { name: '需求单操作' })
  const buttons =
    footer === null
      ? []
      : within(footer)
          .getAllByRole('button')
          .map((each) => each.textContent)
  await user.click(button('更多操作'))
  const menu = await screen.findByRole('menu')
  const items = within(menu)
    .getAllByRole('menuitem')
    .map((each) => each.textContent)
    .filter((name) => name !== '复制编号' && name !== '复制完整标题')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  return [...buttons, ...items].sort()
}

/** 在菜单里的动作要先开「⋯」。 */
const MENU_ACTIONS = new Set(['放弃认领', '复制为新单'])
const trigger = async (user: User, name: string) => {
  const direct = within(panel()).queryByRole('button', { name })
  if (direct !== null || !MENU_ACTIONS.has(name)) {
    await user.click(button(name))
    return
  }
  await user.click(button('更多操作'))
  await user.click(await screen.findByRole('menuitem', { name }))
}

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
    '待认领 · 下单人 · 交付过后被放弃认领',
    () => ({ creator: me(), deliveries: [sentBackV1()], producer: null, status: 'submitted' }),
    ['复制为新单', '认领需求'],
  ],
  ['待认领 · 旁人', () => ({ producer: null, status: 'submitted' }), ['认领需求']],
  ['进行中 · 制作人', () => ({}), ['放弃认领', '开始创作', '提交交付物']],
  ['进行中 · 下单人', () => ({ creator: me(), producer: governor() }), ['撤回需求', '复制为新单']],
  [
    '待修改 · 下单人兼制作人',
    () => ({ creator: me(), deliveries: [sentBackV1()], producer: me() }),
    ['放弃认领', '复制为新单', '开始创作', '提交交付物'],
  ],
  ['进行中 · 旁人', () => ({ producer: wang() }), []],
  ['已交付 · 制作人', () => delivered(), ['撤回交付']],
  [
    '已交付 · 下单人',
    () => ({ ...delivered(), creator: me(), producer: governor() }),
    ['复制为新单', '提修改意见', '验收通过'],
  ],
  // 下单人也是制作人时两组动作都给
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

describe('面板的动作', () => {
  // 测试用户默认是制作人、治理者是下单人，各行只改不同的地方
  it.each(MATRIX)('%s', async (_, overrides, shown) => {
    const { user } = await openPanel(addMockTask('动作需求单', overrides()))
    expect(await panelActions(user)).toEqual([...shown].sort())
  })

  // 下单人兼制作人：两组动作都在，撤回需求和别的次要动作一样在底部
  it('放弃认领在「⋯」里，其余动作在底部；只剩复制为新单时它放在底部', async () => {
    const { user } = await openPanel(addMockTask('分处', { creator: me(), producer: me() }))
    const footer = within(panel()).getByRole('group', { name: '需求单操作' })
    expect(within(footer).queryByRole('button', { name: '放弃认领' })).toBeNull()
    expect(within(footer).getByRole('button', { name: '撤回需求' })).toBeVisible()
    await user.click(button('更多操作'))
    expect(await screen.findByRole('menuitem', { name: '放弃认领' })).toBeVisible()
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
    const { user } = await openPanel(task, {
      permissions: [PERMISSION.agentRead, PERMISSION.agentRun, PERMISSION.tasksRead],
    })
    expect(await panelActions(user)).toEqual(shown)
    await expectImageEditing(user, false)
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
    const { user } = await openPanel(task)
    await expectImageEditing(user, editable)
  })
})

const expectImageEditing = async (user: User, editable: boolean) => {
  expect(button('查看第 1 款商品的产品图 1')).toBeVisible()
  const edit = within(panel()).queryByRole('button', { name: '编辑产品图' })
  if (!editable) {
    expect(edit).toBeNull()
    return
  }
  if (edit === null) throw new Error('缺「编辑产品图」')
  await user.click(edit)
  for (const name of [
    '添加第 1 款商品的产品图',
    '移除第 1 款商品的产品图 1',
    '清空第 1 款商品的产品图',
  ]) {
    expect(button(name), name).toBeVisible()
  }
}

describe('面板里跑动作', () => {
  it('认领成功后状态是进行中，制作人是当前用户', async () => {
    const first = addMockTask('先来的单', {
      creator: governor(),
      producer: null,
      status: 'submitted',
    })
    const { user } = await openPanel(first)
    await user.click(button('认领需求'))
    expect(await screen.findByText('已认领')).toBeVisible()
    await waitFor(() => expect(row(first)).toHaveAccessibleName(/进行中$/))
    expect(people()).toHaveTextContent('制作人测试用户')
    expect(within(panel()).queryByRole('button', { name: '认领需求' })).toBeNull()
  })

  it('认领撞上 409：显示后端文案，刷新出别人认领后的样子', async () => {
    const task = addMockTask('抢单', { creator: governor(), producer: null, status: 'submitted' })
    const { user } = await openPanel(task)
    const rival = wang()
    Object.assign(task, {
      claimedAt: new Date().toISOString(),
      producer: rival,
      status: 'producing',
    })
    await user.click(button('认领需求'))
    expect(await screen.findByText(/需求单不在待认领状态/)).toBeVisible()
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/进行中$/))
    expect(people()).toHaveTextContent('制作人小王')
    expect(within(panel()).queryByRole('button', { name: '认领需求' })).toBeNull()
  })

  it('提交交付物：只填链接也能交付；非法链接就地提示不发请求', async () => {
    const task = addMockTask('交付需求单')
    const sent = recordWrites()
    const { user } = await openPanel(task)
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    expect(dialog).toHaveTextContent(`#${task.number}`)
    expect(within(dialog).getByText('本次交付为第 1 版')).toBeVisible()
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
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/已交付$/))
    const [item] = timelineItems()
    if (item === undefined) throw new Error('缺版本')
    expect(item).toHaveTextContent(/^第 1 版待验收测试用户 · \d\d\/\d\d \d\d:\d\d交付链接/)
    const link = within(item).getByRole('link', { name: 'https://drive.example.com/final' })
    expect(link).toHaveAttribute('href', 'https://drive.example.com/final')
    expect(link).toHaveAttribute('target', '_blank')
    expect(within(item).queryByRole('button', { name: /^下载/ })).toBeNull()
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
    const { user } = await openPanel(task)
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    // 撤回的版本也占号
    expect(within(dialog).getByText('本次交付为第 3 版')).toBeVisible()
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
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/已交付$/))
    const latest = timelineItems().at(-1)
    if (latest === undefined) throw new Error('缺版本')
    // 交付后文件名由需求单标题与版本号生成，原名只取扩展名
    expect(within(latest).getByRole('button', { name: '播放 视频交付_V3.mov' })).toBeVisible()
    expect(within(latest).getByRole('button', { name: '下载 视频交付_V3.mov' })).toBeVisible()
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
    const { user } = await openPanel(task)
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
      // 一版都没交付过的单才能撤回；进行中的见「面板的动作」
      overrides: () => ({ creator: me(), producer: null, status: 'submitted' as const }),
      title: '撤回需求？',
      context: /^#\d+$/,
      message: '撤回后，该需求会停止处理。需要重新提交时可以复制为新单。',
      confirm: '确认撤回',
      path: 'withdraw',
      after: { status: '已撤回', producer: null, actions: ['复制为新单'], version: null },
      toast: '已撤回需求',
    },
    {
      name: '撤回交付',
      overrides: delivered,
      title: '撤回交付？',
      context: /^#\d+ · 第 2 版 · 测试用户 · \d\d\/\d\d \d\d:\d\d$/,
      message: '撤回后，需求单回到进行中，这一版会标为已撤回。',
      confirm: '确认撤回',
      path: 'withdraw-delivery',
      after: {
        status: '待重交',
        producer: '测试用户',
        actions: ['放弃认领', '开始创作', '提交交付物'],
        version: '第 2 版已撤回',
      },
      toast: '已撤回交付',
    },
    {
      name: '验收通过',
      overrides: () => ({ ...delivered(), creator: me(), producer: governor() }),
      title: '验收通过？',
      context: /^#\d+ · 第 2 版 · 测试用户 · \d\d\/\d\d \d\d:\d\d$/,
      message: '验收后需求单完成，这一版可以发布，之后不能再提修改意见。',
      confirm: '确认验收',
      path: 'accept',
      after: {
        status: '已验收',
        producer: '治理者',
        actions: ['复制为新单'],
        version: '第 2 版已验收',
      },
      toast: '已验收',
    },
    {
      name: '放弃认领',
      overrides: () => ({}),
      title: '放弃认领？',
      context: /^#\d+$/,
      message: '放弃后，需求单将回到待认领，已关联的对话会保留。',
      confirm: '确认放弃',
      path: 'unclaim',
      after: { status: '待认领', producer: null, actions: ['认领需求'], version: null },
      toast: '已放弃认领',
    },
  ])('$name：经确认弹窗后发出请求', async (each) => {
    const task = addMockTask('确认需求单', each.overrides())
    const sent = recordWrites()
    const { user } = await openPanel(task)
    await trigger(user, each.name)
    const dialog = await screen.findByRole('dialog', { name: each.title })
    // 上下文行写明是哪一张单、哪一版
    const context = within(dialog).getByRole('group', { name: '对象' })
    expect(within(context).getByText('确认需求单')).toBeVisible()
    expect(within(context).getByText(each.context)).toBeVisible()
    expect(within(dialog).getByText(each.message)).toBeVisible()
    expect(writesOf(sent)).toEqual([])
    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    // 不经菜单的按钮，取消后焦点回到触发的按钮
    if (!MENU_ACTIONS.has(each.name)) {
      await waitFor(() => expect(button(each.name)).toHaveFocus())
    }

    await trigger(user, each.name)
    const again = await screen.findByRole('dialog', { name: each.title })
    await user.click(within(again).getByRole('button', { name: each.confirm }))
    await waitFor(() => expect(row(task)).toHaveAccessibleName(new RegExp(`${each.after.status}$`)))
    expect(writesOf(sent)).toEqual([`POST /api/tasks/${task.id}/${each.path}`])
    if (each.after.producer === null) expect(people()).not.toHaveTextContent('制作人')
    else expect(people()).toHaveTextContent(`制作人${each.after.producer}`)
    expect(await panelActions(user)).toEqual([...each.after.actions].sort())
    if (each.after.version !== null) {
      // 版本只增不删，这一版留着并标出结论
      expect(timelineItems().at(-1)).toHaveTextContent(each.after.version)
    }
    expect(within(toasts()).getByText(each.toast)).toBeVisible()
  })

  it('删除草稿：确认后 DELETE 并收起，不再读这张单', async () => {
    const draft = addMockTask('', { creator: me(), producer: null, status: 'draft' })
    const sent = recordWrites()
    const { user } = await openPanel(draft)
    await user.click(button('删除草稿'))
    const dialog = await screen.findByRole('dialog', { name: '删除草稿？' })
    await user.click(within(dialog).getByRole('button', { name: '删除' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '需求详情' })).toBeNull())
    expect(screen.getByRole('status', { name: '展开的单' })).toHaveTextContent('')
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
    const { user } = await openPanel(draft)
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
    const { user } = await openPanel(task)
    await trigger(user, '复制为新单')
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

  const changesRequested = (): Partial<MockTask> => ({
    ...products(),
    deliveries: [
      mockDelivery({ outcome: 'changes_requested', feedback: '换背景', resolvedBy: governor() }),
    ],
  })
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

  it('不是待修改的单直接去首页新开对话，不弹菜单', async () => {
    const task = addMockTask('创作需求单', products())
    const creation = fakeCreation()
    const { user } = await openPanel(task, { creation })
    await user.click(button('开始创作'))
    expect(creation.open).toHaveBeenCalledExactlyOnceWith(task.id, null)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('待修改且本人没有挂着的对话时直接新开', async () => {
    const task = addMockTask('待修改无对话', changesRequested())
    const creation = fakeCreation()
    const { user } = await openPanel(task, { creation })
    await user.click(button('开始创作'))
    expect(creation.open).toHaveBeenCalledExactlyOnceWith(task.id, null)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('待修改且有本人的对话时选在哪段继续：最近更新的在前，行里有标题、时间、状态，末项新开对话', async () => {
    const task = addMockTask('待修改有对话', changesRequested())
    const creation = fakeCreation({
      ...NO_CONVERSATIONS,
      items: [
        { id: 'older', status: 'idle', title: '第一次尝试', updatedAt: ago(180) },
        { id: 'newer', status: 'completed', title: '第二次尝试', updatedAt: ago(5) },
      ],
    })
    const { user } = await openPanel(task, { creation })
    await user.click(button('开始创作'))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText('选择继续修改的对话')).toBeVisible()
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['第二次尝试已完成5分钟前', '第一次尝试暂无运行记录3小时前', '新开对话'])
    await user.click(within(menu).getByRole('menuitem', { name: /第一次尝试/ }))
    expect(creation.open).toHaveBeenLastCalledWith(task.id, 'older')

    await user.click(button('开始创作'))
    await user.click(await screen.findByRole('menuitem', { name: '新开对话' }))
    expect(creation.open).toHaveBeenLastCalledWith(task.id, null)
    expect(creation.open).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['读取中', { pending: true }, '正在读取对话…', false],
    ['读取失败', { error: new Error('网络中断') }, '读取对话失败', true],
  ])('待修改的单对话%s时说明情况，仍可新开对话', async (_, state, message, failed) => {
    const retry = vi.fn()
    const task = addMockTask('待修改读取中', changesRequested())
    const creation = fakeCreation({ ...NO_CONVERSATIONS, items: undefined, retry, ...state })
    const { user } = await openPanel(task, { creation })
    await user.click(button('开始创作'))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByText(message)).toBeVisible()
    const retryItem = within(menu).queryByRole('menuitem', { name: '重新读取' })
    if (!failed) expect(retryItem).toBeNull()
    else {
      if (retryItem === null) throw new Error('缺「重新读取」')
      await user.click(retryItem)
      expect(retry).toHaveBeenCalledTimes(1)
      await user.click(button('开始创作'))
    }
    await user.click(await screen.findByRole('menuitem', { name: '新开对话' }))
    expect(creation.open).toHaveBeenCalledExactlyOnceWith(task.id, null)
  })

  it('没有 agent:run 时按钮不可用并说明原因', async () => {
    const task = addMockTask('无权创作', products())
    const creation = fakeCreation()
    const { user } = await openPanel(task, {
      creation,
      permissions: mockAuthUser.permissions.filter((each) => each !== PERMISSION.agentRun),
    })
    const start = button('开始创作')
    expect(start).toHaveAttribute('aria-disabled', 'true')
    await user.hover(start)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('当前账号没有运行任务的权限')
    await user.click(start)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(creation.open).not.toHaveBeenCalled()
  })
})

describe('面板头部', () => {
  it.each([
    ['草稿', { creator: me(), producer: null, status: 'draft' } as const, false],
    ['待认领', { producer: null, status: 'submitted' } as const, false],
    ['已撤回', { producer: null, status: 'withdrawn' } as const, false],
    ['进行中', {}, true],
    ['已交付', delivered(), true],
    ['已验收', accepted(), true],
  ])('「关联对话」只在有制作人时出现（%s），弹窗内容来自注入', async (_, overrides, related) => {
    const { user } = await openPanel(addMockTask('关联需求单', overrides))
    const open = within(panel()).queryByRole('button', { name: '关联对话' })
    if (!related) {
      expect(open).toBeNull()
      expect(people()).not.toHaveTextContent('制作人')
      return
    }
    if (open === null) throw new Error('缺「关联对话」')
    await user.click(open)
    const dialog = await screen.findByRole('dialog', { name: '关联对话' })
    expect(within(dialog).getByText('关联对话内容')).toBeVisible()
  })

  it('「⋯」复制编号与完整标题', async () => {
    const task = addMockTask('一个很长的完整标题', {})
    const { user } = await openPanel(task)
    const writeText = vi.spyOn(navigator.clipboard, 'writeText')
    await user.click(button('更多操作'))
    await user.click(await screen.findByRole('menuitem', { name: '复制编号' }))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(`#${task.number}`))
    expect(await within(toasts()).findByText('已复制编号')).toBeVisible()
    await user.click(button('更多操作'))
    await user.click(await screen.findByRole('menuitem', { name: '复制完整标题' }))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith('一个很长的完整标题'))
  })
})

describe('需求信息', () => {
  // jsdom 不排版：让观察一开始就回调，用桩出来的高度决定描述是否被截断
  const layOut = (clipped: boolean) => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private readonly callback: () => void
        constructor(callback: () => void) {
          this.callback = callback
        }
        observe() {
          this.callback()
        }
        disconnect() {}
        unobserve() {}
      },
    )
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(clipped ? 200 : 80)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(80)
  }
  const restore = () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  }

  it('描述没被截断时没有「查看全文」；规格一行照写，没有参考项时不显示参考视频', async () => {
    layOut(false)
    try {
      await openPanel(addMockTask('短描述', { country: 'US', description: '一句话的需求' }))
      const brief = within(panel()).getByRole('region', { name: '需求信息' })
      expect(within(brief).getByText('一句话的需求')).toBeVisible()
      expect(within(brief).queryByRole('button', { name: '查看全文' })).toBeNull()
      expect(within(brief).getByText(/^MKT · 美国 · /)).toBeVisible()
      expect(within(brief).queryByRole('list', { name: '参考视频' })).toBeNull()
    } finally {
      restore()
    }
  })

  it('描述被截断时给「查看全文」，弹窗里是完整描述，独占一行的时间段加粗', async () => {
    layOut(true)
    try {
      const description = '开场先给鞋\n0–3 秒 · 站台\n人物走进站台'
      const task = addMockTask('长描述', { description })
      const { user } = await openPanel(task)
      await user.click(button('查看全文'))
      const dialog = await screen.findByRole('dialog', { name: new RegExp(`^长描述`) })
      expect(dialog).toHaveTextContent(`#${task.number}`)
      const body = within(dialog).getByRole('region', { name: '需求描述全文' })
      expect(body.textContent).toBe(description)
      expect(body).toHaveAttribute('tabindex', '0')
      expect(within(body).getByRole('strong')).toHaveTextContent('0–3 秒 · 站台')
      await user.keyboard('{Escape}')
      await waitFor(() => expect(button('查看全文')).toHaveFocus())
    } finally {
      restore()
    }
  })
})

describe('处理记录', () => {
  it('还没有交付时右栏是处理记录，从旧到新', async () => {
    await openPanel(
      addMockTask('新认领', {
        claimedAt: '2026-12-07T12:00:00Z',
        submittedAt: '2026-12-06T12:00:00Z',
      }),
    )
    const events = within(within(panel()).getByRole('list', { name: '处理记录' })).getAllByRole(
      'listitem',
    )
    expect(events.map((event) => event.textContent)).toEqual([
      expect.stringMatching(/^治理者 提交需求/),
      expect.stringMatching(/^测试用户 认领需求/),
    ])
  })

  it('「处理记录」弹窗：从旧到新，动作按版本写，提修改意见写原文，有视频的那一版能播放', async () => {
    const { deliveries, status } = delivered()
    const { user } = await openPanel(
      addMockTask('记录需求单', {
        claimedAt: '2026-12-07T12:00:00Z',
        deliveries,
        status,
        submittedAt: '2026-12-06T12:00:00Z',
      }),
    )
    await user.click(button('处理记录'))
    const dialog = await screen.findByRole('dialog', { name: '处理记录' })
    const events = within(dialog).getAllByRole('listitem')
    expect(events.map((event) => event.textContent?.replace(/^\d\d\/\d\d \d\d:\d\d/, ''))).toEqual([
      '治理者提交需求',
      '测试用户认领需求',
      '测试用户完成交付 · 第 1 版',
      '治理者提出修改意见 · 第 1 版片头节奏偏慢',
      '测试用户完成交付 · 第 2 版',
    ])
    await user.click(within(dialog).getByRole('button', { name: '播放第 2 版' }))
    expect(await screen.findByRole('dialog', { name: '需求单_V2.mp4' })).toBeVisible()
  })
})
