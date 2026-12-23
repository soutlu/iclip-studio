import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { useUser } from '@/shared/auth'
import { Toaster } from '@/shared/ui/toast'
import {
  addMockTask,
  addMockUser,
  loginAs,
  mockAuthUser,
  mockGovernor,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockDelivery, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { momentShortLabel } from '../task-dates'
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
const version = (name: string) => within(panel()).getByRole('radio', { name })
const history = () =>
  within(within(panel()).getByRole('list', { name: '各版交付' })).getAllByRole('listitem')

const LONG_FEEDBACK =
  '片头 3 秒节奏偏慢，鞋的特写再靠前一点。\n字幕换成品牌字体，参考：https://drive.example.com/brand/fonts/guideline-2026-final-version-with-a-very-long-path'

describe('面板里的各版交付', () => {
  it('先看最新一版，能播放和下载；可以换看旧版；意见按原文换行', async () => {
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
        }),
        mockDelivery({
          deliveredAt: '2026-12-11T12:00:00Z',
          producer: governor(),
          version: 2,
          video: {
            durationMs: null,
            fileName: '多版需求单_V2.mov',
            sizeBytes: 2048,
            url: 'https://cdn.example.com/v2.mov',
          },
        }),
      ],
      producer: governor(),
      status: 'delivered',
    })
    const { user } = await openPanel(task)
    expect(within(panel()).getByRole('note', { name: '第 1 版的修改意见' }).textContent).toBe(
      LONG_FEEDBACK,
    )
    expect(version('第 2 版')).toBeChecked()
    expect(button('下载 多版需求单_V2.mov')).toBeVisible()
    await user.click(button('播放 多版需求单_V2.mov'))
    expect(await screen.findByRole('dialog', { name: '多版需求单_V2.mov' })).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await user.click(version('第 1 版'))
    expect(within(panel()).getByRole('link', { name: '打开交付链接' })).toHaveAttribute(
      'href',
      'https://drive.example.com/v1',
    )
  })

  it('返工过的单从最新一版连着列到第 1 版，撤回的写明是谁；换过制作人时写出各版的交付人', async () => {
    const task = addMockTask('返工需求单', {
      creator: me(),
      deliveries: [
        mockDelivery({
          deliveredAt: '2026-12-08T03:00:00Z',
          feedback: '片头节奏偏慢',
          outcome: 'changes_requested',
          producer: mockTaskUser(addMockUser('小王')),
          resolvedAt: '2026-12-10T03:30:00Z',
          resolvedBy: me(),
        }),
        mockDelivery({
          deliveredAt: '2026-12-11T03:00:00Z',
          outcome: 'withdrawn',
          producer: governor(),
          resolvedAt: '2026-12-11T03:30:00Z',
          resolvedBy: governor(),
          version: 2,
        }),
        mockDelivery({ deliveredAt: '2026-12-12T03:00:00Z', producer: governor(), version: 3 }),
      ],
      producer: governor(),
      status: 'delivered',
    })
    await openPanel(task)
    const at = momentShortLabel
    const { name } = governor()
    // 同一天撤回的只写时刻
    const [, withdrawnClock] = at('2026-12-11T03:30:00Z').split(' ')
    expect(history().map((each) => each.textContent)).toEqual([
      `第 3 版待验收${at('2026-12-12T03:00:00Z')} ${name} 交付`,
      `第 2 版${name}撤回了这次交付${at('2026-12-11T03:00:00Z')} 交付${withdrawnClock} 撤回`,
      `第 1 版片头节奏偏慢${at('2026-12-08T03:00:00Z')} 小王 交付${at('2026-12-10T03:30:00Z')} 提出意见`,
    ])
  })

  it('没返工过的单不列各版', async () => {
    const task = addMockTask('一次通过', {
      creator: me(),
      deliveries: [
        mockDelivery({
          outcome: 'accepted',
          producer: governor(),
          resolvedAt: '2026-12-11T12:00:00Z',
          resolvedBy: me(),
        }),
      ],
      producer: governor(),
      status: 'accepted',
    })
    await openPanel(task)
    expect(within(panel()).queryByRole('list', { name: '各版交付' })).toBeNull()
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
    await waitFor(() => expect(behind).toHaveTextContent('第 2 版'))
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
