import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION, useUser } from '@/shared/auth'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { setMockTransfer, type MockTask, type MockTransfer } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { TaskCreationStarter } from '../task-creation'
import { DEFAULT_TASK_LIST } from '../tasks.api'
import { TasksRoute } from './tasks-route'

const creation = (): TaskCreationStarter => ({ conversations: () => null, open: () => {} })

function Harness({ taskId }: { taskId: string }) {
  const [list, setList] = useState(DEFAULT_TASK_LIST)
  const [expanded, setExpanded] = useState<string | null>(taskId)
  const [starter] = useState(creation)
  if (useUser().data === undefined) return null
  return (
    <>
      <TasksRoute
        creation={starter}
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

/** 以测试用户（或给定的权限）在列表里展开这张单；测试用户默认是这张进行中单的制作人。 */
const openPanel = async (task: MockTask, permissions?: string[]) => {
  loginAs(mockAuthUser, permissions === undefined ? {} : { permissions, roles: ['viewer'] })
  await renderWithProviders(<Harness taskId={task.id} />)
  await screen.findByRole('region', { name: '需求详情' })
  return userEvent.setup({ delay: null })
}

/** 记下需求单接口的请求（含读）。 */
const recordCalls = () => {
  const calls: string[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (pathname.startsWith('/api/tasks')) calls.push(`${request.method} ${pathname}`)
  })
  return calls
}

const READY = 'https://www.tiktok.com/@a/video/1'
const PENDING = 'https://www.instagram.com/reel/B1/'
const FAILED = 'https://www.tiktok.com/@a/video/2'
const LINK = 'https://drive.example.com/share/ref'

const transfer = (status: 'ready' | 'pending' | 'failed'): MockTransfer => ({
  durationMs: status === 'failed' ? null : 15000,
  error: status === 'failed' ? '链接已失效或不是视频' : null,
  sizeBytes: null,
  status,
  storedUrl: 'https://oss.test/ref.mp4',
})

/** 参考项依次是已转存、正在转存、转存失败、普通链接。 */
const withReferences = (overrides: Partial<MockTask> = {}) => {
  const task = addMockTask('带参考的单', {
    referenceUrls: [READY, PENDING, FAILED, LINK],
    ...overrides,
  })
  setMockTransfer(task, READY, transfer('ready'))
  setMockTransfer(task, PENDING, transfer('pending'))
  setMockTransfer(task, FAILED, transfer('failed'))
  return task
}

const panel = () => screen.getByRole('region', { name: '需求详情' })
const items = () =>
  within(within(panel()).getByRole('group', { name: '参考视频' })).getAllByRole('listitem')
const item = (index: number) => {
  const found = items()[index]
  if (found === undefined) throw new Error(`缺第 ${index + 1} 条参考项`)
  return within(found)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('面板里的参考视频', () => {
  it('四种情况：已转存的能播放、能打开原帖，转存中有标记，转存失败悬停写明原因，普通链接标出网站', async () => {
    const user = await openPanel(withReferences({ producer: null, status: 'submitted' }))
    expect(items()).toHaveLength(4)

    expect(item(0).getByRole('link', { name: '打开参考视频 1的原链接' })).toHaveAttribute(
      'href',
      READY,
    )
    await user.click(item(0).getByRole('button', { name: '播放参考视频 1' }))
    expect(await screen.findByRole('dialog', { name: '参考视频 1' })).toBeVisible()
    await user.keyboard('{Escape}')

    expect(item(1).getByRole('img', { name: '转存中' })).toBeVisible()
    expect(item(1).queryByRole('button', { name: /^播放/ })).toBeNull()
    expect(item(1).getByRole('link')).toHaveAttribute('href', PENDING)
    await user.hover(item(2).getByRole('link'))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('链接已失效或不是视频')
    expect(item(3).getByRole('img', { name: 'drive.example.com' })).toBeVisible()
    expect(item(3).getByRole('link')).toHaveAttribute('href', LINK)
    expect(item(3).getByRole('link')).toHaveAttribute('target', '_blank')
    // 我不是下单人也不是制作人，不能重试
    expect(item(2).queryByRole('button', { name: /^重试/ })).toBeNull()
  })

  it('只有点「重试」才发请求；重试后改为转存中', async () => {
    const calls = recordCalls()
    const task = withReferences()
    const user = await openPanel(task)
    const retries = () => calls.filter((call) => call.endsWith('/retry'))
    expect(retries()).toEqual([])

    await user.click(item(2).getByRole('button', { name: '重试转存参考视频 3' }))
    await waitFor(() => expect(item(2).getByRole('img', { name: '转存中' })).toBeVisible())
    expect(retries()).toEqual([
      `POST /api/tasks/${task.id}/references/${task.id.slice(0, -4)}0002/retry`,
    ])
    expect(item(2).queryByRole('button', { name: /^重试/ })).toBeNull()
  })

  it('重试被拒时提示原因，仍可再试', async () => {
    server.use(
      http.post('*/api/tasks/:taskId/references/:referenceId/retry', () =>
        HttpResponse.json({ detail: '只有转存失败的参考视频可以重试' }, { status: 409 }),
      ),
    )
    const user = await openPanel(withReferences())
    await user.click(item(2).getByRole('button', { name: /^重试/ }))
    expect(await screen.findByText(/只有转存失败的参考视频可以重试/)).toBeVisible()
    expect(item(2).getByRole('button', { name: /^重试/ })).toBeEnabled()
  })

  it('没有写权限的制作人看不到「重试」', async () => {
    await openPanel(withReferences(), [PERMISSION.tasksRead])
    expect(item(2).getByText('链接已失效或不是视频')).toBeVisible()
    expect(item(2).queryByRole('button', { name: /^重试/ })).toBeNull()
  })

  it('有正在转存的参考项时每隔几秒重取，都有结果后不再重取', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const calls = recordCalls()
    const task = addMockTask('转存中的单', { referenceUrls: [PENDING] })
    const pending = transfer('pending')
    setMockTransfer(task, PENDING, pending)
    await openPanel(task)
    expect(item(0).getByRole('img', { name: '转存中' })).toBeVisible()
    const detailReads = () => calls.filter((call) => call === `GET /api/tasks/${task.id}`).length

    pending.status = 'ready'
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(await item(0).findByRole('button', { name: '播放参考视频 1' })).toBeVisible()
    const reads = detailReads()
    await act(() => vi.advanceTimersByTimeAsync(9000))
    expect(detailReads()).toBe(reads)
  })
})
