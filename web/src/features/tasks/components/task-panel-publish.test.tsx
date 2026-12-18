import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION, useUser } from '@/shared/auth'
import { momentLabel } from '@/shared/publications'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { addMockPublication, type MockPublication } from '@/testing/mocks/publications'
import { server } from '@/testing/mocks/server'
import { mockDelivery, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_TASK_LIST } from '../tasks.api'
import { TasksRoute } from './tasks-route'

const MIB = 1024 * 1024
const me = () => mockTaskUser(mockAuthUser)
const governor = () => mockTaskUser(mockGovernor)

function Harness({ taskId }: { taskId: string }) {
  const [list, setList] = useState(DEFAULT_TASK_LIST)
  const [expanded, setExpanded] = useState<string | null>(taskId)
  if (useUser().data === undefined) return null
  return (
    <>
      <TasksRoute
        creation={{
          agents: { error: null, items: [], pending: false, retry: () => {} },
          start: vi.fn(() => Promise.resolve()),
        }}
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

/** 以测试用户展开这张单；`canPublish` 时另给发布权限。 */
const openPanel = async (task: MockTask, { canPublish = true } = {}) => {
  loginAs(
    mockAuthUser,
    canPublish
      ? { permissions: [...mockAuthUser.permissions, PERMISSION.publicationsPublish] }
      : {},
  )
  await renderWithProviders(<Harness taskId={task.id} />)
  await screen.findByRole('region', { name: '需求详情' })
  return userEvent.setup({ delay: null })
}

const FILE_NAME = '20261217_BRUNO MARC_SBLS2407M_TikTok_10001_US_V1.mp4'

/** 验收通过的一版，带视频（默认 40 MB）。 */
const acceptedVersion = (sizeBytes = 40 * MIB) =>
  mockDelivery({
    outcome: 'accepted',
    resolvedAt: '2026-12-11T12:00:00Z',
    resolvedBy: governor(),
    video: {
      durationMs: 15_000,
      fileName: FILE_NAME,
      sizeBytes,
      url: 'https://cdn.example.com/v1.mp4',
    },
  })

/** 治理者下单、测试用户制作，投放 TikTok，已验收。 */
const acceptedTask = (overrides: Partial<MockTask> = {}) =>
  addMockTask('发布需求单', {
    creator: governor(),
    deliveries: [acceptedVersion()],
    platform: 'TikTok',
    status: 'accepted',
    ...overrides,
  })

/** 给这张单最新的一版记一条发布记录。 */
const recordFor = (
  task: MockTask,
  fields: Partial<MockPublication> & Pick<MockPublication, 'status'>,
) => {
  const latest = task.deliveries.at(-1)
  if (latest === undefined) throw new Error('缺交付版本')
  return addMockPublication({ deliveryId: latest.id, taskId: task.id, ...fields })
}

type Sent = { method: string; path: string; body: unknown }

/** 记下发布相关的写请求与上传签名请求。 */
const recordWrites = () => {
  const sent: Sent[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method !== 'POST') return
    if (!pathname.startsWith('/api/publications') && pathname !== '/api/uploads/sign') return
    void request
      .clone()
      .text()
      .then((text) =>
        sent.push({ body: text === '' ? null : JSON.parse(text), method: 'POST', path: pathname }),
      )
  })
  return sent
}

const panel = () => screen.getByRole('region', { name: '需求详情' })
const button = (name: string) => within(panel()).getByRole('button', { name })
/** 底部动作行：左侧是还没发布完成的发布状态，右侧是动作。 */
const footer = () => within(panel()).getByRole('group', { name: '需求单操作' })
const rowOf = (task: MockTask) =>
  screen.getByRole('button', { name: new RegExp(`^#${task.number} `), expanded: true })
const PUBLISH_ACTIONS = ['发布到 TikTok', '重新发布', '取消排期']

const expectNoPublishActions = () => {
  for (const name of PUBLISH_ACTIONS) {
    expect(screen.queryByRole('button', { name }), name).toBeNull()
  }
}

const openPublishDialog = async (
  user: ReturnType<typeof userEvent.setup>,
  name = '发布到 TikTok',
) => {
  await user.click(await within(panel()).findByRole('button', { name }))
  return screen.findByRole('dialog', {
    name: name === '重新发布' ? '重新发布到 TikTok' : '发布到 TikTok',
  })
}

const chooseChannel = async (
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: string,
) => {
  await user.click(within(dialog).getByRole('button', { name: '账号' }))
  await user.click(await screen.findByRole('menuitemradio', { name }))
}

describe('动作行里的发布', () => {
  it('有发布权限、这一版没有发布记录：主按钮「发布到 TikTok」，下单人的「复制为新单」在「⋯」里', async () => {
    const user = await openPanel(acceptedTask({ creator: me(), producer: governor() }))
    await within(panel()).findByRole('button', { name: '发布到 TikTok' })
    expect(
      within(footer())
        .getAllByRole('button')
        .map((each) => each.textContent),
    ).toEqual(['发布到 TikTok'])
    await user.click(button('更多操作'))
    expect(await screen.findByRole('menuitem', { name: '复制为新单' })).toBeVisible()
  })

  it.each([
    ['发布失败', 'failed', '重新发布', '发布失败：账号连接已断开'],
    [
      '已排期',
      'scheduled',
      '取消排期',
      `已排期 · ${momentLabel('2099-01-01T02:00:00Z')} · iris_1017_`,
    ],
  ] as const)('%s：发布动作只有「%s」，左侧照实写状态', async (_, status, shown, text) => {
    const task = acceptedTask()
    recordFor(task, {
      error: status === 'failed' ? '账号连接已断开' : null,
      scheduledAt: status === 'scheduled' ? '2099-01-01T02:00:00Z' : null,
      status,
    })
    await openPanel(task)
    expect(await within(panel()).findByRole('button', { name: shown })).toBeVisible()
    expect(within(footer()).getByText(text)).toBeVisible()
    for (const name of PUBLISH_ACTIONS.filter((each) => each !== shown)) {
      expect(screen.queryByRole('button', { name }), name).toBeNull()
    }
  })

  it('发布中：写正在发布，没有发布动作', async () => {
    const task = acceptedTask()
    recordFor(task, { status: 'publishing' })
    await openPanel(task)
    expect(await within(footer()).findByText('正在发布到 TikTok…')).toBeVisible()
    expectNoPublishActions()
  })

  // 各行都给这一版记一条失败的发布：写出失败原因，说明发布记录已经读回来，再看没有发布动作
  it.each<[string, () => Partial<MockTask>, boolean]>([
    ['没有发布权限', () => ({}), false],
    ['投放平台不是 TikTok', () => ({ platform: 'Amazon' }), true],
    [
      '还没验收',
      () => ({
        deliveries: [{ ...acceptedVersion(), outcome: null, resolvedAt: null, resolvedBy: null }],
        status: 'delivered',
      }),
      true,
    ],
  ])('%s：没有发布动作', async (_, overrides, canPublish) => {
    const task = acceptedTask(overrides())
    recordFor(task, { error: '账号连接已断开', status: 'failed' })
    await openPanel(task, { canPublish })
    expect(await within(footer()).findByText('发布失败：账号连接已断开')).toBeVisible()
    expectNoPublishActions()
  })

  it('这一版没有视频：不读发布记录，也没有发布动作', async () => {
    const task = acceptedTask({
      deliveries: [mockDelivery({ outcome: 'accepted', url: 'https://drive.example.com/v1' })],
    })
    recordFor(task, { error: '账号连接已断开', status: 'failed' })
    await openPanel(task)
    expect(await within(panel()).findByRole('list', { name: '交付时间线' })).toBeVisible()
    expect(within(panel()).queryByText(/发布失败/)).toBeNull()
    expectNoPublishActions()
  })

  it('平台名不分大小写', async () => {
    await openPanel(acceptedTask({ platform: ' tiktok ' }))
    expect(await within(panel()).findByRole('button', { name: '发布到 TikTok' })).toBeVisible()
  })

  it('视频超过 100 MB：「发布到 TikTok」置灰并说明原因，点了不开弹窗', async () => {
    const user = await openPanel(acceptedTask({ deliveries: [acceptedVersion(100 * MIB + 1)] }))
    const publish = await within(panel()).findByRole('button', { name: '发布到 TikTok' })
    expect(publish).toHaveAttribute('aria-disabled', 'true')
    await user.hover(publish)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      '视频超过 100 MB，不能发布到 TikTok',
    )
    await user.click(publish)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('已发布的单', () => {
  const PUBLISHED_AT = '2026-12-16T09:27:32Z'
  const CAPTURED_AT = '2026-12-18T06:31:32Z'

  const publishedTask = (snapshots: Parameters<typeof addMockPublication>[1] = []) => {
    const task = acceptedTask()
    const latest = task.deliveries.at(-1)
    if (latest === undefined) throw new Error('缺交付版本')
    addMockPublication(
      {
        deliveryId: latest.id,
        externalUrl: 'https://social.example.test/p/1',
        publishedAt: PUBLISHED_AT,
        status: 'published',
        taskId: task.id,
      },
      snapshots,
    )
    return task
  }

  it('右栏分「发布数据」「交付时间线」两页：帖子一行、四项数据与趋势；另一页是各版', async () => {
    const task = publishedTask([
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
    const user = await openPanel(task)
    const tabs = await within(panel()).findByRole('tablist', { name: '已发布需求单' })
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((each) => each.textContent),
    ).toEqual(['发布数据', '交付时间线'])
    const post = within(panel()).getByRole('group', { name: '已发布的帖子' })
    expect(post).toHaveTextContent('iris_1017_')
    expect(post).toHaveTextContent('第 1 版已发布')
    const link = within(post).getByRole('link', { name: '在 TikTok 打开' })
    expect(link).toHaveAttribute('href', 'https://social.example.test/p/1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(within(post).getByRole('button', { name: `下载 ${FILE_NAME}` })).toBeVisible()

    const data = within(panel()).getByRole('group', { name: '发布数据' })
    expect(Array.from(data.children, (cell) => cell.textContent)).toEqual([
      '播放160',
      '点赞12',
      '评论4',
      '分享暂无',
    ])
    expect(within(panel()).getByText(`更新于 ${momentLabel(CAPTURED_AT)}`)).toBeVisible()
    // 已发布的不再在动作行写发布状态
    expect(within(panel()).queryByRole('group', { name: '需求单操作' })).toBeNull()

    await user.click(within(tabs).getByRole('tab', { name: '交付时间线' }))
    expect(within(panel()).getByRole('list', { name: '交付时间线' })).toHaveTextContent(
      '第 1 版已验收',
    )
  })

  it('「数据详情」开「发布数据」弹窗：帖子一行与八项数据', async () => {
    const task = publishedTask([
      {
        capturedAt: CAPTURED_AT,
        day: '2026-12-18',
        values: { comments: 4, reactions: 12, views: 160 },
      },
    ])
    const user = await openPanel(task)
    await user.click(await within(panel()).findByRole('button', { name: '数据详情' }))
    const dialog = await screen.findByRole('dialog', { name: '发布数据' })
    expect(within(dialog).getByRole('group', { name: '已发布的帖子' })).toHaveTextContent(
      'iris_1017_',
    )
    const data = within(dialog).getByRole('group', { name: '发布数据' })
    expect(data.children).toHaveLength(8)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(button('数据详情')).toHaveFocus())
  })

  it('暂无数据：照实说明', async () => {
    await openPanel(publishedTask())
    expect(await within(panel()).findByText('暂无平台数据')).toBeVisible()
    expectNoPublishActions()
  })
})

describe('发布弹窗', () => {
  // 12:02 → 默认定时 13:05（加 1 小时向上取整到 5 分钟）
  const NOW = new Date(2026, 11, 17, 12, 2)

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('立即发布：选账号、写文案，请求不带定时时间；关弹窗后动作行写「正在发布」', async () => {
    const task = acceptedTask()
    const sent = recordWrites()
    const user = await openPanel(task)
    const dialog = await openPublishDialog(user)

    // 视频名是需求单标题加版本号，后面是编号；封面上写时长
    const video = within(dialog).getByRole('group', { name: '要发布的视频' })
    expect(within(video).getByTitle(`${task.title}_V1`)).toBeVisible()
    expect(video).toHaveTextContent(`#${task.number}`)
    expect(within(video).getByRole('button', { name: `播放 ${task.title}_V1` })).toHaveTextContent(
      '0:15',
    )
    // 两个账号时要自己选
    const submit = within(dialog).getByRole('button', { name: '发布' })
    expect(await within(dialog).findByRole('button', { name: '账号' })).toHaveTextContent(
      '选择 TikTok 账号',
    )
    expect(submit).toBeDisabled()
    await chooseChannel(user, dialog, 'urban.pack.daily')
    expect(within(dialog).getByRole('button', { name: '账号' })).toHaveTextContent(
      'urban.pack.daily',
    )

    await user.type(within(dialog).getByRole('textbox', { name: '文案' }), '  通勤也能装下一切  ')
    expect(within(dialog).getByRole('radio', { name: '立即发布' })).toBeChecked()
    await user.click(submit)

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent.map((each) => each.path)).toEqual(['/api/publications'])
    expect(sent[0]?.body).toEqual({
      aiGenerated: true,
      caption: '通勤也能装下一切',
      channelId: 'mock-channel-urban',
      deliveryId: task.deliveries[0]?.id,
    })
    expect(await within(footer()).findByText('正在发布到 TikTok…')).toBeVisible()
    expectNoPublishActions()
  })

  it('只有一个账号时直接选中', async () => {
    server.use(
      http.get('*/api/publishing/channels', () =>
        HttpResponse.json({ items: [{ avatarUrl: null, id: 'only', name: 'solo.account' }] }),
      ),
    )
    const user = await openPanel(acceptedTask())
    const dialog = await openPublishDialog(user)
    expect(await within(dialog).findByRole('button', { name: '账号' })).toHaveTextContent(
      'solo.account',
    )
    expect(within(dialog).getByRole('button', { name: '发布' })).toBeEnabled()
  })

  it('定时发布：默认当前加 1 小时取整到 5 分钟，提交带时区的时间，对应输入的本地时间', async () => {
    const task = acceptedTask()
    const sent = recordWrites()
    const user = await openPanel(task)
    const dialog = await openPublishDialog(user)
    await chooseChannel(user, dialog, 'iris_1017_')

    await user.click(within(dialog).getByRole('radio', { name: '定时发布' }))
    expect(within(dialog).getByRole('combobox', { name: '定时发布日期' })).toHaveTextContent(
      '2026/12/17',
    )
    const time = within(dialog).getByLabelText('定时发布时刻')
    expect(time).toHaveValue('13:05')
    fireEvent.change(time, { target: { value: '18:40' } })
    await user.click(within(dialog).getByRole('button', { name: '定时发布' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const body = sent[0]?.body as { scheduledAt: string }
    expect(body.scheduledAt).toMatch(/(Z|[+-]\d{2}:\d{2})$/)
    expect(Date.parse(body.scheduledAt)).toBe(new Date(2026, 11, 17, 18, 40).getTime())
    // 视频传完、帖子建好之前记录还是发布中：写正在排期，还不能取消
    expect(
      await within(footer()).findByText(
        `正在排期 · ${momentLabel(new Date(2026, 11, 17, 18, 40).toISOString())} · iris_1017_`,
      ),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: '取消排期' })).toBeNull()
  })

  it('定时时间不到 15 分钟后：字段下报错，不能提交', async () => {
    const sent = recordWrites()
    const user = await openPanel(acceptedTask())
    const dialog = await openPublishDialog(user)
    await chooseChannel(user, dialog, 'iris_1017_')
    await user.click(within(dialog).getByRole('radio', { name: '定时发布' }))
    fireEvent.change(within(dialog).getByLabelText('定时发布时刻'), {
      target: { value: '12:15' },
    })
    expect(within(dialog).getByText('请选择至少 15 分钟后的时间')).toBeVisible()
    const submit = within(dialog).getByRole('button', { name: '定时发布' })
    expect(submit).toBeDisabled()
    await user.click(submit)
    expect(sent).toEqual([])

    fireEvent.change(within(dialog).getByLabelText('定时发布时刻'), {
      target: { value: '12:20' },
    })
    expect(within(dialog).queryByText('请选择至少 15 分钟后的时间')).toBeNull()
    expect(submit).toBeEnabled()
  })

  it.each([
    ['AI 制作', 'ai', true],
    ['实拍', 'live', false],
  ] as const)('AI 生成内容的默认值跟制作方式（%s）', async (_, productionMethod, checked) => {
    const user = await openPanel(acceptedTask({ productionMethod }))
    const dialog = await openPublishDialog(user)
    const ai = within(dialog).getByRole('switch', { name: '标记为 AI 生成内容' })
    expect(ai).toHaveAttribute('aria-checked', String(checked))
  })

  it('账号读取失败：显示原因与重试，不能提交', async () => {
    server.use(
      http.get('*/api/publishing/channels', () =>
        HttpResponse.json({ detail: 'Buffer 暂时连不上，请稍后重试' }, { status: 502 }),
      ),
    )
    const user = await openPanel(acceptedTask())
    const dialog = await openPublishDialog(user)
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Buffer 暂时连不上，请稍后重试',
    )
    expect(within(dialog).getByRole('button', { name: '重试' })).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '发布' })).toBeDisabled()
  })

  it('没有可用账号：照实说明，不能提交', async () => {
    server.use(http.get('*/api/publishing/channels', () => HttpResponse.json({ items: [] })))
    const user = await openPanel(acceptedTask())
    const dialog = await openPublishDialog(user)
    expect(await within(dialog).findByText('没有可用的 TikTok 账号')).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '发布' })).toBeDisabled()
  })

  it('接口答 409：原因显示在弹窗里，弹窗不关', async () => {
    server.use(
      http.post('*/api/publications', () =>
        HttpResponse.json(
          { detail: '该版本正在发布、已排期或已发布，不能再次发布' },
          { status: 409 },
        ),
      ),
    )
    const user = await openPanel(acceptedTask())
    const dialog = await openPublishDialog(user)
    await chooseChannel(user, dialog, 'iris_1017_')
    await user.click(within(dialog).getByRole('button', { name: '发布' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      '该版本正在发布、已排期或已发布，不能再次发布',
    )
    expect(screen.getByRole('dialog', { name: '发布到 TikTok' })).toBeVisible()
  })

  it('文案最多 2200 个字，多出的输不进去', async () => {
    const sent = recordWrites()
    const user = await openPanel(acceptedTask())
    const dialog = await openPublishDialog(user)
    await chooseChannel(user, dialog, 'iris_1017_')
    const caption = within(dialog).getByRole('textbox', { name: '文案' })
    await user.click(caption)
    await user.paste('字'.repeat(2300))
    expect(caption).toHaveValue('字'.repeat(2200))
    expect(within(dialog).getByText('2200 / 2200')).toBeVisible()
    await user.click(within(dialog).getByRole('button', { name: '发布' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect((sent[0]?.body as { caption: string }).caption).toHaveLength(2200)
  })
})

describe('重新发布与取消排期', () => {
  it('重新发布：顶部写出上次的失败原因，带出上次的账号、文案与 AI 标记', async () => {
    const task = acceptedTask()
    recordFor(task, {
      account: 'urban.pack.daily',
      aiGenerated: false,
      caption: '上次的文案',
      error: '账号连接已断开',
      status: 'failed',
    })
    const sent = recordWrites()
    const user = await openPanel(task)
    const dialog = await openPublishDialog(user, '重新发布')
    expect(within(dialog).getAllByRole('alert')[0]).toHaveTextContent(
      '上次发布失败：账号连接已断开',
    )
    expect(within(dialog).getByRole('textbox', { name: '文案' })).toHaveValue('上次的文案')
    expect(within(dialog).getByRole('switch', { name: '标记为 AI 生成内容' })).toHaveAttribute(
      'aria-checked',
      'false',
    )
    expect(await within(dialog).findByRole('button', { name: '账号' })).toHaveTextContent(
      'urban.pack.daily',
    )
    await user.click(within(dialog).getByRole('button', { name: '重新发布' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent[0]?.body).toMatchObject({
      aiGenerated: false,
      caption: '上次的文案',
      channelId: 'mock-channel-urban',
    })
    expect(await within(footer()).findByText('正在发布到 TikTok…')).toBeVisible()
  })

  it('取消排期：确认后发出取消请求，记录消失，回到「发布到 TikTok」', async () => {
    const task = acceptedTask()
    const scheduledAt = new Date(Date.now() + 2 * 86_400_000).toISOString()
    const record = recordFor(task, { scheduledAt, status: 'scheduled' })
    const sent = recordWrites()
    const user = await openPanel(task)
    expect(await within(footer()).findByText(/^已排期/)).toBeVisible()

    await user.click(button('取消排期'))
    const dialog = await screen.findByRole('dialog', { name: '取消排期？' })
    expect(within(dialog).getByRole('group', { name: '对象' })).toHaveTextContent(
      /#\d+ · 第 1 版 · 测试用户 · /,
    )
    expect(dialog).toHaveTextContent(
      `取消后，这条视频将不会在 ${momentLabel(scheduledAt)} 发布到 TikTok。`,
    )
    await user.click(within(dialog).getByRole('button', { name: '保留排期' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual([])

    await user.click(button('取消排期'))
    const again = await screen.findByRole('dialog', { name: '取消排期？' })
    await user.click(within(again).getByRole('button', { name: '确认取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent.map((each) => each.path)).toEqual([`/api/publications/${record.id}/cancel`])
    expect(await within(panel()).findByRole('button', { name: '发布到 TikTok' })).toBeVisible()
    expect(within(panel()).queryByText(/已排期/)).toBeNull()
  })

  it('取消排期失败：原因显示在弹窗里', async () => {
    server.use(
      http.post('*/api/publications/:id/cancel', () =>
        HttpResponse.json({ detail: '帖子已开始发布，不能取消' }, { status: 409 }),
      ),
    )
    const task = acceptedTask()
    recordFor(task, { scheduledAt: '2099-01-01T02:00:00Z', status: 'scheduled' })
    const user = await openPanel(task)
    await user.click(await within(panel()).findByRole('button', { name: '取消排期' }))
    const dialog = await screen.findByRole('dialog', { name: '取消排期？' })
    await user.click(within(dialog).getByRole('button', { name: '确认取消' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('帖子已开始发布，不能取消')
    expect(screen.getByRole('dialog', { name: '取消排期？' })).toBeVisible()
  })
})

describe('发布中的自动刷新', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('发布中时每隔几秒重取，变成已发布后面板换成发布数据，行上的状态跟着变成已发布', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const task = acceptedTask()
    const record = recordFor(task, { status: 'publishing' })
    await openPanel(task)
    expect(await within(footer()).findByText('正在发布到 TikTok…')).toBeVisible()
    expect(rowOf(task)).toHaveAccessibleName(/已验收$/)

    Object.assign(record, {
      externalUrl: 'https://social.example.test/p/2',
      publishedAt: '2026-12-17T08:00:00Z',
      status: 'published',
    })
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(await within(panel()).findByRole('tablist', { name: '已发布需求单' })).toBeVisible()
    await waitFor(() => expect(rowOf(task)).toHaveAccessibleName(/已发布$/))
  })

  it('定时发布排好之前写「正在排期」，排好后变成「已排期」并可以取消', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const task = acceptedTask()
    const scheduledAt = '2099-01-01T02:00:00Z'
    const record = recordFor(task, { scheduledAt, status: 'publishing' })
    await openPanel(task)
    expect(
      await within(footer()).findByText(`正在排期 · ${momentLabel(scheduledAt)} · iris_1017_`),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: '取消排期' })).toBeNull()

    Object.assign(record, { status: 'scheduled' })
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(
      await within(footer()).findByText(`已排期 · ${momentLabel(scheduledAt)} · iris_1017_`),
    ).toBeVisible()
    expect(button('取消排期')).toBeVisible()
  })
})

describe('待验收那一版的发布情况', () => {
  /** 我是制作人的已交付单；待验收的这一版按 `status` 记一条发布。 */
  const deliveredWith = (status: 'published' | 'publishing' | 'scheduled' | 'failed' | null) => {
    const task = acceptedTask({
      deliveries: [{ ...acceptedVersion(), outcome: null, resolvedAt: null, resolvedBy: null }],
      status: 'delivered',
    })
    if (status !== null) {
      recordFor(task, {
        error: status === 'failed' ? '账号连接已断开' : null,
        scheduledAt: status === 'scheduled' ? '2099-01-01T02:00:00Z' : null,
        status,
      })
    }
    return task
  }

  it.each([
    ['已发布', 'published', true],
    ['发布中', 'publishing', true],
    ['已排期', 'scheduled', true],
    ['发布失败', 'failed', false],
    ['没有发布记录', null, false],
  ] as const)('撤回交付（%s）', async (_, status, blocked) => {
    const user = await openPanel(deliveredWith(status), { canPublish: false })
    const withdraw = button('撤回交付')
    if (!blocked) {
      expect(withdraw).not.toHaveAttribute('aria-disabled')
      await user.click(withdraw)
      expect(await screen.findByRole('dialog', { name: '撤回交付？' })).toBeVisible()
      return
    }
    await waitFor(() => expect(button('撤回交付')).toHaveAttribute('aria-disabled', 'true'))
    await user.hover(button('撤回交付'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      '视频正在发布、已排期或已发布，无法撤回交付',
    )
    await user.click(button('撤回交付'))
    expect(screen.queryByRole('dialog', { name: '撤回交付？' })).toBeNull()
  })
})

describe('交付弹窗的 TikTok 大小上限', () => {
  const bigVideo = () => {
    const file = new File(['mp4'], '成片.mp4', { type: 'video/mp4' })
    Object.defineProperty(file, 'size', { value: 100 * MIB + 1 })
    return file
  }

  it('投放 TikTok 的单：选了超过 100 MB 的视频当场报错，不上传', async () => {
    const task = addMockTask('TikTok 交付', { platform: 'TikTok' })
    const sent = recordWrites()
    const user = await openPanel(task, { canPublish: false })
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    expect(within(dialog).getByText('mp4、mov，一个视频，不超过 100 MB')).toBeVisible()
    await user.upload(within(dialog).getByLabelText('选择交付视频'), bigVideo())
    expect(
      await within(dialog).findByText('投放平台为 TikTok 的需求单，交付视频不能超过 100 MB'),
    ).toBeVisible()
    expect(within(dialog).getByRole('button', { name: '确认交付' })).toBeDisabled()
    expect(sent).toEqual([])
  })

  it('其他平台的单不受影响', async () => {
    const task = addMockTask('亚马逊交付', { platform: 'Amazon' })
    const sent = recordWrites()
    const user = await openPanel(task, { canPublish: false })
    await user.click(button('提交交付物'))
    const dialog = await screen.findByRole('dialog', { name: '提交交付物' })
    expect(within(dialog).getByText('mp4、mov，一个视频，不超过 512 MB')).toBeVisible()
    await user.upload(within(dialog).getByLabelText('选择交付视频'), bigVideo())
    await waitFor(() => expect(sent.map((each) => each.path)).toEqual(['/api/uploads/sign']))
    expect(within(dialog).queryByText(/交付视频不能超过/)).toBeNull()
  })
})
