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
        relatedContent={() => null}
      />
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
/** 时间轴：各步写着时刻和人名。 */
const steps = () => within(panel()).getByRole('list', { name: '进度' })
const button = (name: string) => within(panel()).getByRole('button', { name })
const picker = () => within(panel()).getByLabelText('上传交付视频', { selector: 'input' })

// 底部栏左侧的入口，不算动作
const LINKS = ['', '关联对话', '处理记录']

/** 面板里能做的动作：底部栏右侧的按钮加「⋯」菜单里的动作；菜单里没有动作时没有「⋯」。 */
const panelActions = async (user: User) => {
  const footer = within(panel()).getByRole('group', { name: '需求单操作' })
  const buttons = within(footer)
    .getAllByRole('button')
    .map((each) => each.textContent)
    .filter((name) => !LINKS.includes(name))
  const more = within(footer).queryByRole('button', { name: '更多操作' })
  if (more === null) return buttons.sort()
  await user.click(more)
  const menu = await screen.findByRole('menu')
  const items = within(menu)
    .getAllByRole('menuitem')
    .map((each) => each.textContent)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  return [...buttons, ...items].sort()
}

/** 待验收：V1 有修改意见，V2 还没有结论。 */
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
  ['草稿 · 下单人', () => ({ creator: me(), producer: null, status: 'draft' }), ['删除', '编辑']],
  [
    '待认领 · 下单人 · 交付过后被放弃认领',
    () => ({ creator: me(), deliveries: [sentBackV1()], producer: null, status: 'submitted' }),
    ['复制为新单', '认领需求'],
  ],
  ['待认领 · 旁人', () => ({ producer: null, status: 'submitted' }), ['认领需求']],
  [
    '待认领 · 下单人',
    () => ({ creator: me(), producer: null, status: 'submitted' }),
    ['删除', '撤回', '复制为新单', '认领需求'],
  ],
  [
    '已认领 · 下单人',
    () => ({ creator: me(), producer: governor() }),
    ['删除', '撤回', '复制为新单'],
  ],
  [
    '制作中 · 下单人',
    () => ({ creator: me(), producer: governor(), startedAt: new Date().toISOString() }),
    ['复制为新单'],
  ],
  [
    '待修改 · 下单人兼制作人',
    () => ({ creator: me(), deliveries: [sentBackV1()], producer: me() }),
    ['放弃认领', '复制为新单', '开始创作', '上传第 2 版'],
  ],
  ['进行中 · 旁人', () => ({ producer: wang() }), []],
  ['待验收 · 制作人', () => delivered(), ['撤回交付']],
  [
    '待验收 · 下单人',
    () => ({ ...delivered(), creator: me(), producer: governor() }),
    ['复制为新单', '提修改意见', '验收通过'],
  ],
  // 下单人也是制作人时两组动作都给
  [
    '待验收 · 下单人兼制作人',
    () => ({ ...delivered(), creator: me(), producer: me() }),
    ['撤回交付', '复制为新单', '提修改意见', '验收通过'],
  ],
  ['待验收 · 旁人', () => ({ ...delivered(), producer: wang() }), []],
  [
    '已验收 · 下单人',
    () => ({ ...accepted(), creator: me(), producer: governor() }),
    ['复制为新单'],
  ],
  ['已验收 · 制作人', () => accepted(), []],
  ['已验收 · 旁人', () => ({ ...accepted(), producer: wang() }), []],
]

describe('面板的动作', () => {
  // 测试用户默认是制作人、治理者是下单人，各行只改不同的地方
  it.each(MATRIX)('%s', async (_, overrides, shown) => {
    const { user } = await openPanel(addMockTask('动作需求单', overrides()))
    expect(await panelActions(user)).toEqual([...shown].sort())
  })

  it.each([
    ['待认领', { producer: null, status: 'submitted' } as const, []],
    ['进行中 · 制作人', {}, []],
    ['待验收 · 下单人', { ...delivered(), creator: me() }, []],
  ])('只能查看的用户（%s）没有写按钮，也不能改素材', async (_, overrides, shown) => {
    const task = addMockTask('只读需求单', {
      ...overrides,
      products: [mockTaskProduct('SBLS2407M', 'Black', ['https://example.com/a.jpg'])],
    })
    const { user } = await openPanel(task, {
      permissions: [PERMISSION.agentRead, PERMISSION.agentRun, PERMISSION.tasksRead],
    })
    expect(await panelActions(user)).toEqual(shown)
    expectMaterialEditing(false)
  })

  it.each([
    ['进行中 · 制作人', {}, true],
    ['进行中 · 下单人', { creator: me(), producer: governor() }, false],
    ['进行中 · 旁人', { producer: wang() }, false],
    ['待验收 · 制作人', delivered(), false],
  ])('有写权限时，只有进行中单的制作人能改素材（%s）', async (_, overrides, editable) => {
    const task = addMockTask('改图权限', {
      ...overrides,
      products: [mockTaskProduct('SBLS2407M', 'Black', ['https://example.com/a.jpg'])],
    })
    await openPanel(task)
    expectMaterialEditing(editable)
  })
})

const expectMaterialEditing = (editable: boolean) => {
  expect(button('查看第 1 款商品的产品图 1')).toBeVisible()
  for (const name of ['添加第 1 款商品的产品图', '移除第 1 款商品的产品图 1', '添加参考视频']) {
    expect(within(panel()).queryAllByRole('button', { name }), name).toHaveLength(editable ? 1 : 0)
  }
}

describe('面板里跑动作', () => {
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
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/已认领$/))
    expect(steps()).toHaveTextContent('小王')
    expect(within(panel()).queryByRole('button', { name: '认领需求' })).toBeNull()
  })

  it('上传交付视频：选好就上传，可以移除重选；被提意见后再交付是下一版', async () => {
    const task = addMockTask('视频交付', {
      deliveries: [
        mockDelivery({ outcome: 'changes_requested', feedback: '换背景', resolvedBy: governor() }),
        mockDelivery({ outcome: 'withdrawn', resolvedBy: me(), version: 2 }),
      ],
    })
    const sent = recordWrites()
    const { user } = await openPanel(task)
    // 撤回的版本也占号
    expect(button('上传第 3 版')).toBeVisible()
    await user.upload(picker(), file('初剪.mp4', 'first-cut'))
    expect(await within(panel()).findByRole('button', { name: '提交第 3 版' })).toBeEnabled()

    await user.click(button('移除'))
    expect(within(panel()).queryByRole('button', { name: '提交第 3 版' })).toBeNull()
    await user.upload(picker(), file('成片.MOV', 'second', 'video/quicktime'))
    await user.click(await within(panel()).findByRole('button', { name: '提交第 3 版' }))

    expect(await screen.findByText('已提交第 3 版')).toBeVisible()
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/待验收$/))
    expect(writesOf(sent)).toEqual([`POST /api/tasks/${task.id}/deliver`])
    expect(await lastWrite(sent)).toEqual({
      video: { fileName: '成片.MOV', uploadId: expect.any(String) },
    })
  })

  it('上传交付视频：没传完不能提交；再选一个不能用的文件时写出原因，已传好的那个还在', async () => {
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
    await openPanel(addMockTask('慢上传'))
    // 选文件框只收视频；拖进来的文件不经它过滤，这里关掉过滤模拟拖入一张图
    const user = userEvent.setup({ applyAccept: false, delay: null })
    await user.upload(picker(), file('慢.mp4'))
    expect(
      await within(panel()).findByRole('progressbar', { name: '慢.mp4 上传进度' }),
    ).toBeVisible()
    expect(within(panel()).getByText(/^上传中/)).toBeVisible()
    expect(within(panel()).queryByRole('button', { name: '提交第 1 版' })).toBeNull()

    release()
    const submit = await within(panel()).findByRole('button', { name: '提交第 1 版' })
    expect(within(panel()).queryByRole('progressbar')).toBeNull()

    await user.upload(picker(), file('封面.png', 'png', 'image/png'))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent(
      '文件格式不受支持，无法上传；请选择 MP4 或 MOV 视频',
    )
    expect(submit).toBeEnabled()
  })

  it('撤回需求：在底部栏里确认，取消后焦点回到「撤回」；确认后回到草稿', async () => {
    const task = addMockTask('确认需求单', { creator: me(), producer: governor() })
    const sent = recordWrites()
    const { user } = await openPanel(task)
    await user.click(button('撤回'))
    const ask = await within(panel()).findByRole('alertdialog', { name: '撤回到草稿箱？' })
    expect(ask).toHaveTextContent(`${governor().name}已认领，编号不变，改完可重新提交`)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('撤回')).toHaveFocus())
    expect(writesOf(sent)).toEqual([])

    await user.click(button('撤回'))
    const again = await within(panel()).findByRole('alertdialog', { name: '撤回到草稿箱？' })
    await user.click(within(again).getByRole('button', { name: '撤回' }))
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/草稿$/))
    expect(writesOf(sent)).toEqual(['POST /api/tasks/withdraw'])
    expect(steps()).not.toHaveTextContent(governor().name)
    expect(await panelActions(user)).toEqual(['删除', '编辑'].sort())
  })

  it('撤回交付：经确认弹窗后发出请求，这一版留着', async () => {
    const task = addMockTask('确认需求单', delivered())
    const sent = recordWrites()
    const { user } = await openPanel(task)
    await user.click(button('撤回交付'))
    const dialog = await screen.findByRole('dialog', { name: '撤回交付？' })
    // 上下文行写明是哪一张单、哪一版
    const context = within(dialog).getByRole('group', { name: '对象' })
    expect(within(context).getByText('确认需求单')).toBeVisible()
    expect(
      within(context).getByText(/^#\d+ · 第 2 版 · 测试用户 · \d\d\/\d\d \d\d:\d\d$/),
    ).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(button('撤回交付')).toHaveFocus())
    expect(writesOf(sent)).toEqual([])

    await user.click(button('撤回交付'))
    const again = await screen.findByRole('dialog', { name: '撤回交付？' })
    await user.click(within(again).getByRole('button', { name: '确认撤回' }))
    await waitFor(() => expect(row(task)).toHaveAccessibleName(/待重交$/))
    expect(writesOf(sent)).toEqual([`POST /api/tasks/${task.id}/withdraw-delivery`])
    expect(await panelActions(user)).toEqual(['放弃认领', '开始创作', '上传第 3 版'].sort())
    expect(within(panel()).getByRole('radio', { name: '第 2 版' })).toBeChecked()
  })

  it('编辑草稿：弹窗按草稿预填', async () => {
    const draft = addMockTask('', {
      creator: me(),
      description: '还在整理参考',
      producer: null,
      products: [mockTaskProduct('SDLS26012W')],
      status: 'draft',
    })
    const { user } = await openPanel(draft)
    await user.click(button('编辑'))
    const dialog = await screen.findByRole('dialog', { name: `编辑草稿 #${draft.number}` })
    expect(within(dialog).getByRole('button', { name: /^SDLS26012W/ })).toBeVisible()
    expect(within(dialog).getByRole('textbox', { name: '需求描述' })).toHaveValue('还在整理参考')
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
    await user.click(button('更多操作'))
    await user.click(await screen.findByRole('menuitem', { name: '复制为新单' }))
    const dialog = await screen.findByRole('dialog', { name: '新建需求' })
    expect(within(dialog).getByRole('button', { name: /^SBLS2407M/ })).toBeVisible()
    expect(within(dialog).getByRole('textbox', { name: '需求描述' })).toHaveValue(
      '复刻参考片的运镜',
    )
    expect(within(dialog).getByRole('button', { name: '自选日期' })).toBeVisible()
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
