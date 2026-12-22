import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { routeTree } from '@/routeTree.gen'
import { queryClient } from '@/shared/api/query-client'
import { TranscriptProvider } from '@/shared/transcript/transcript-provider'
import {
  ArtifactRegistry,
  WorkbenchOpenRequestProvider,
  WorkbenchRegistryProvider,
} from '@/shared/workbench'
import { COMPUTER_ZONES, simulateComputerZone } from '@/testing/computer-zone'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { addMockTask, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithTooltip } from '@/testing/render'
import { FakeSocket } from '@/testing/ws'

// UTC+8 已是 12 月 18 日 01:00，洛杉矶还是 17 日 09:00
const NOW = new Date('2026-12-17T17:00:00Z')

const renderTasks = async () => {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ['/tasks'] }),
    routeTree,
  })
  await router.load()
  renderWithTooltip(
    <QueryClientProvider client={queryClient}>
      <TranscriptProvider createSocket={() => new FakeSocket() as unknown as WebSocket}>
        <WorkbenchRegistryProvider registry={new ArtifactRegistry()}>
          <WorkbenchOpenRequestProvider>
            <RouterProvider router={router} />
          </WorkbenchOpenRequestProvider>
        </WorkbenchRegistryProvider>
      </TranscriptProvider>
    </QueryClientProvider>,
  )
}

// 每次都渲染整页，CI 上超过默认的 1 秒
const rowOf = (task: MockTask) =>
  screen.findByRole('button', { name: new RegExp(`^#${task.number} `) }, { timeout: 5000 })

describe.each(COMPUTER_ZONES)('电脑时区 $zone 看需求单', ({ offsetMinutes, zone }) => {
  simulateComputerZone(zone, offsetMinutes)
  beforeEach(() => {
    stubIntersectionObserver()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    queryClient.clear()
  })

  it('期望交付日早于 UTC+8 的今天才算逾期', async () => {
    loginAs(mockAuthUser)
    const creator = mockTaskUser(mockAuthUser)
    const late = addMockTask('昨天到期', { creator, deadline: '2026-12-17', status: 'submitted' })
    const due = addMockTask('今天到期', { creator, deadline: '2026-12-18', status: 'producing' })
    await renderTasks()

    const lateRow = within(await rowOf(late))
    const dueRow = within(await rowOf(due))
    expect(lateRow.getByText('12/17')).toBeVisible()
    expect(lateRow.getByText('逾期')).toBeVisible()
    expect(dueRow.getByText('12/18')).toBeVisible()
    expect(dueRow.queryByText('逾期')).toBeNull()
  })

  it('页面开着走过 UTC+8 零点，昨天到期的单变成逾期', async () => {
    vi.setSystemTime(new Date('2026-12-17T15:59:59Z'))
    loginAs(mockAuthUser)
    const creator = mockTaskUser(mockAuthUser)
    const due = addMockTask('今天到期', { creator, deadline: '2026-12-17', status: 'submitted' })
    await renderTasks()
    expect(within(await rowOf(due)).queryByText('逾期')).toBeNull()

    // 只假 Date：组件里真实的定时器按假时钟排到零点，改时间后下一次触发就翻到新的一天
    vi.setSystemTime(new Date('2026-12-17T16:00:01Z'))
    expect(
      await within(await rowOf(due)).findByText('逾期', undefined, { timeout: 3000 }),
    ).toBeVisible()
  })
})
