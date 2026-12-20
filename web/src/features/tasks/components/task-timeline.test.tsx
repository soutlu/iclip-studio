import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { useUser } from '@/shared/auth'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockDelivery, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_TASK_LIST, tasksQueryKeys } from '../tasks.api'
import { TasksRoute } from './tasks-route'

const me = () => mockTaskUser(mockAuthUser)
const governor = () => mockTaskUser(mockGovernor)

function Harness({ taskId }: { taskId: string }) {
  const [list, setList] = useState(DEFAULT_TASK_LIST)
  const [expanded, setExpanded] = useState<string | null>(taskId)
  if (useUser().data === undefined) return null
  return (
    <>
      <TasksRoute
        creation={{ conversations: () => null, open: () => {} }}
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

/** 以测试用户展开这张单。 */
const openPanel = async (task: MockTask) => {
  loginAs(mockAuthUser)
  const { queryClient } = await renderWithProviders(<Harness taskId={task.id} />)
  await screen.findByRole('region', { name: '需求详情' })
  return { queryClient, user: userEvent.setup({ delay: null }) }
}

const panel = () => screen.getByRole('region', { name: '需求详情' })
const button = (name: string) => within(panel()).getByRole('button', { name })
const rowOf = (task: MockTask) =>
  screen.getByRole('button', { name: new RegExp(`^#${task.number} `), expanded: true })
const versionRows = () =>
  within(within(panel()).getByRole('list', { name: '交付时间线' })).getAllByRole('listitem')

const video = (fileName: string, durationMs: number | null, sizeBytes: number) => ({
  durationMs,
  fileName,
  sizeBytes,
  url: `https://cdn.example.com/${fileName}`,
})

const LONG_FEEDBACK =
  '片头 3 秒节奏偏慢，鞋的特写再靠前一点。\n字幕换成品牌字体，参考：https://drive.example.com/brand/fonts/guideline-2026-final-version-with-a-very-long-path'

const MOMENT = String.raw`\d\d/\d\d \d\d:\d\d`

describe('交付时间线', () => {
  it('各版从旧到新：版本与状态、交付人与时刻、交付链接、修改意见原文；只有链接的版本没有下载', async () => {
    const task = addMockTask('多版需求单', {
      creator: me(),
      deliveries: [
        mockDelivery({
          deliveredAt: '2026-12-08T12:00:00Z',
          feedback: LONG_FEEDBACK,
          outcome: 'changes_requested',
          producer: governor(),
          resolvedAt: '2026-12-09T12:00:00Z',
          resolvedBy: me(),
          url: 'https://drive.example.com/v1',
          video: video('多版需求单_V1.mp4', 15_000, 40_475_034),
        }),
        mockDelivery({
          deliveredAt: '2026-12-10T12:00:00Z',
          outcome: 'withdrawn',
          producer: governor(),
          resolvedAt: '2026-12-10T13:00:00Z',
          resolvedBy: governor(),
          url: 'https://drive.example.com/v2',
          version: 2,
        }),
        mockDelivery({
          deliveredAt: '2026-12-11T12:00:00Z',
          producer: governor(),
          version: 3,
          video: video('多版需求单_V3.mov', null, 2048),
        }),
      ],
      producer: governor(),
      status: 'delivered',
    })
    const { user } = await openPanel(task)
    expect(within(panel()).getByRole('heading', { name: /^交付时间线/ })).toHaveTextContent(
      '交付时间线3 版',
    )

    const [v1, v2, v3] = versionRows()
    if (v3 === undefined || v2 === undefined || v1 === undefined) throw new Error('缺版本行')
    expect(v3).toHaveTextContent(new RegExp(`第 3 版待验收治理者 · ${MOMENT}$`))
    expect(within(v3).getByRole('button', { name: '下载 多版需求单_V3.mov' })).toBeVisible()

    expect(v2).toHaveTextContent(new RegExp(`^第 2 版已撤回治理者 · ${MOMENT}交付链接`))
    expect(within(v2).getByRole('link', { name: 'https://drive.example.com/v2' })).toBeVisible()
    expect(within(v2).queryByRole('button')).toBeNull()

    // 封面角标上的时长在最前
    expect(v1).toHaveTextContent(new RegExp(`^0:15第 1 版有修改意见治理者 · ${MOMENT}交付链接`))
    expect(within(v1).getByRole('link', { name: 'https://drive.example.com/v1' })).toBeVisible()
    expect(within(v1).getByRole('img', { name: '修改意见' })).toBeInTheDocument()
    // 原文照写，换行保留
    expect(within(v1).getByText(/^片头 3 秒/).textContent).toBe(LONG_FEEDBACK)

    await user.click(within(v3).getByRole('button', { name: '播放 多版需求单_V3.mov' }))
    expect(await screen.findByRole('dialog', { name: '多版需求单_V3.mov' })).toBeVisible()
  })

  it('提修改意见：空着提交就地提示不发请求，取消后焦点回到按钮；提交后回到进行中，这一版显示意见', async () => {
    const task = addMockTask('提意见需求单', {
      creator: me(),
      deliveries: [mockDelivery({ producer: governor(), url: 'https://drive.example.com/v1' })],
      producer: governor(),
      status: 'delivered',
    })
    const writes: string[] = []
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') writes.push(new URL(request.url).pathname)
    })
    const { user } = await openPanel(task)

    await user.click(button('提修改意见'))
    const dialog = await screen.findByRole('dialog', { name: '提修改意见' })
    // 上下文行写明是哪一张单、哪一版
    expect(within(dialog).getByRole('group', { name: '对象' })).toHaveTextContent(
      new RegExp(`提意见需求单#${task.number} · 第 1 版 · 治理者 · ${MOMENT}$`),
    )
    expect(
      within(dialog).getByText('提交后需求单回到进行中，制作人修改后交付下一版。'),
    ).toBeVisible()
    const field = within(dialog).getByRole('textbox', { name: '修改意见' })
    expect(field).toHaveAttribute('placeholder', '写明需要修改的地方')
    expect(field).toHaveAttribute('maxlength', '2000')
    await user.type(field, '   ')
    await user.click(within(dialog).getByRole('button', { name: '提交意见' }))
    expect(within(dialog).getByText('请填写修改意见')).toBeVisible()
    expect(field).toHaveFocus()
    expect(writes).toEqual([])

    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(button('提修改意见')).toHaveFocus())

    await user.click(button('提修改意见'))
    const again = await screen.findByRole('dialog', { name: '提修改意见' })
    await user.type(
      within(again).getByRole('textbox', { name: '修改意见' }),
      '  结尾延长 2 秒。{Enter}字幕换成品牌字体。  ',
    )
    await user.click(within(again).getByRole('button', { name: '提交意见' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(writes).toEqual([`/api/tasks/${task.id}/request-changes`])
    expect(await screen.findByText('已提交修改意见')).toBeVisible()
    await waitFor(() => expect(rowOf(task)).toHaveAccessibleName(/待修改$/))

    const [v1] = versionRows()
    if (v1 === undefined) throw new Error('缺版本行')
    expect(v1).toHaveTextContent(/^第 1 版有修改意见/)
    // 首尾空白去掉，中间的换行保留
    expect(within(v1).getByText(/^结尾延长 2 秒/).textContent).toBe(
      '结尾延长 2 秒。\n字幕换成品牌字体。',
    )
    // 回到进行中后下单人不能再验收或提意见
    expect(within(panel()).queryByRole('button', { name: '验收通过' })).toBeNull()
    expect(within(panel()).queryByRole('button', { name: '提修改意见' })).toBeNull()
  })

  it('验收弹窗按打开时的版本发出：其间制作人撤回并交付了第 2 版，确认后被拒并提示，单不变', async () => {
    const task = addMockTask('换版需求单', {
      creator: me(),
      deliveries: [mockDelivery({ producer: governor(), url: 'https://drive.example.com/v1' })],
      producer: governor(),
      status: 'delivered',
    })
    const bodies: Promise<unknown>[] = []
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST') bodies.push(request.clone().json())
    })
    const { queryClient, user } = await openPanel(task)
    await user.click(button('验收通过'))
    const dialog = await screen.findByRole('dialog', { name: '验收通过？' })
    const context = within(dialog).getByRole('group', { name: '对象' })
    expect(context).toHaveTextContent('第 1 版')

    // 制作人在别处撤回第 1 版、交付第 2 版；弹窗背后的面板刷新到第 2 版
    const [v1] = task.deliveries
    if (v1 === undefined) throw new Error('缺第 1 版')
    task.deliveries = [
      { ...v1, outcome: 'withdrawn', resolvedAt: new Date().toISOString(), resolvedBy: governor() },
      mockDelivery({ producer: governor(), url: 'https://drive.example.com/v2', version: 2 }),
    ]
    await act(() => queryClient.invalidateQueries({ queryKey: tasksQueryKeys.all }))
    const behind = screen.getByRole('region', { hidden: true, name: '需求详情' })
    await waitFor(() => expect(behind).toHaveTextContent('第 2 版待验收'))
    expect(context).toHaveTextContent('第 1 版')
    expect(context).not.toHaveTextContent('第 2 版')

    await user.click(within(dialog).getByRole('button', { name: '确认验收' }))
    expect(
      await screen.findByText('验收失败：交付内容已更新至第 2 版，请查看最新版本后重新确认'),
    ).toBeVisible()
    expect(await Promise.all(bodies)).toEqual([{ expectedVersion: 1 }])
    expect(task.status).toBe('delivered')
    expect(task.deliveries.at(-1)?.outcome).toBeNull()
  })
})
