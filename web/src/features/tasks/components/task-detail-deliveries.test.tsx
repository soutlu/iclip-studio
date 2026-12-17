import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useUser } from '@/shared/auth'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockDelivery, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { TaskDetailTab } from '../task-labels'
import { TaskDetail } from './task-detail'

const me = () => mockTaskUser(mockAuthUser)
const governor = () => mockTaskUser(mockGovernor)

function Harness({ taskId }: { taskId: string }) {
  const [tab, setTab] = useState<TaskDetailTab>('progress')
  if (useUser().data === undefined) return null
  return (
    <>
      <TaskDetail
        creation={{
          agents: { error: null, items: [], pending: false, retry: () => {} },
          start: vi.fn(() => Promise.resolve()),
        }}
        listed={undefined}
        nextId={null}
        onClose={() => {}}
        onStep={() => {}}
        onTabChange={setTab}
        previousId={null}
        relatedContent={() => null}
        tab={tab}
        taskId={taskId}
      />
      <Toaster />
    </>
  )
}

/** 以测试用户打开这张单的「处理进度」。 */
const openProgress = async (task: MockTask) => {
  loginAs(mockAuthUser)
  await renderWithProviders(<Harness taskId={task.id} />)
  await screen.findByRole('heading', { level: 1 })
  return userEvent.setup({ delay: null })
}

const button = (name: string) => screen.getByRole('button', { name })
const statusLine = (task: MockTask) => screen.getByText(`#${task.number}`).parentElement
const versionRows = () =>
  within(screen.getByRole('region', { name: '交付物' })).getAllByRole('listitem')

const video = (fileName: string, durationMs: number | null, sizeBytes: number) => ({
  durationMs,
  fileName,
  sizeBytes,
  url: `https://cdn.example.com/${fileName}`,
})

const LONG_FEEDBACK =
  '片头 3 秒节奏偏慢，鞋的特写再靠前一点。\n字幕换成品牌字体，参考：https://drive.example.com/brand/fonts/guideline-2026-final-version-with-a-very-long-path'

describe('需求详情的交付物', () => {
  it('各版新的在上：版本号与状态、时长大小与交付人日期、交付链接、修改意见原文；只有链接的版本没有下载', async () => {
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
    const user = await openProgress(task)
    const region = screen.getByRole('region', { name: '交付物' })
    expect(within(region).getByRole('heading')).toHaveTextContent('交付物3')

    const [v3, v2, v1] = versionRows()
    if (v3 === undefined || v2 === undefined || v1 === undefined) throw new Error('缺版本行')
    expect(v3).toHaveTextContent(/^V3待验收多版需求单_V3\.mov2 KB · 治理者 · 12 月 11 日$/)
    expect(within(v3).getByRole('button', { name: '下载 多版需求单_V3.mov' })).toBeVisible()

    expect(v2).toHaveTextContent(/^V2已撤回交付链接治理者 · 12 月 10 日/)
    expect(within(v2).getByRole('link', { name: 'https://drive.example.com/v2' })).toBeVisible()
    expect(within(v2).queryByRole('button')).toBeNull()

    expect(v1).toHaveTextContent(
      // 封面角标上的时长在最前
      /^0:15V1有修改意见多版需求单_V1\.mp40:15 · 38\.6 MB · 治理者 · 12 月 8 日/,
    )
    expect(within(v1).getByRole('link', { name: 'https://drive.example.com/v1' })).toBeVisible()
    expect(within(v1).getByText('修改意见 · 测试用户 · 12 月 9 日')).toBeVisible()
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
    const user = await openProgress(task)

    await user.click(button('提修改意见'))
    const dialog = await screen.findByRole('dialog', { name: '提修改意见' })
    expect(dialog).toHaveTextContent(`#${task.number} · V1`)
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
    await waitFor(() => expect(statusLine(task)).toHaveTextContent(/进行中$/))

    const [v1] = versionRows()
    if (v1 === undefined) throw new Error('缺版本行')
    expect(v1).toHaveTextContent(/^V1有修改意见/)
    // 首尾空白去掉，中间的换行保留
    expect(within(v1).getByText(/^结尾延长 2 秒/).textContent).toBe(
      '结尾延长 2 秒。\n字幕换成品牌字体。',
    )
    // 回到进行中后下单人不能再验收或提意见
    expect(screen.queryByRole('button', { name: '验收通过' })).toBeNull()
    expect(screen.queryByRole('button', { name: '提修改意见' })).toBeNull()
  })
})
