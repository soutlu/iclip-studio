import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { McpConnectionsScope } from '@/shared/mcp-connections'
import type {
  InteractionState,
  ToolCallFrame,
  TranscriptInteraction,
  TranscriptTurn,
} from '@/shared/transcript/vendor'
import { stubIntersectionObserver } from '@/testing/intersection-observer'
import { setMockMcpConnections } from '@/testing/mocks/mcp-connections'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { approvalBatch, type ApprovalItem } from './approval-batch'
import { ApprovalCard } from './approval-card'

const recordDecisions = () => {
  const list: { interactionId: string; approved: boolean }[] = []
  server.use(
    http.post('*/api/conversations/c1/interactions/:id', async ({ params, request }) => {
      const { approved } = (await request.json()) as { approved: boolean }
      list.push({ approved, interactionId: String(params['id']) })
      return new HttpResponse(null, { status: 204 })
    }),
  )
  return list
}
const callFrame = (id: string, extra: Partial<ToolCallFrame> = {}): ToolCallFrame => ({
  frameId: `f_${id}`,
  kind: 'tool',
  name: 'mcp_user-insights_publish_report',
  state: 'running',
  toolCallId: `c_${id}`,
  ...extra,
})
const mcp = (
  id: string,
  title: string,
  input: unknown,
  state: InteractionState = 'pending',
): ApprovalItem => ({
  frame: callFrame(id, {
    approvalId: id,
    display: { detail: 'rpt_7f3c', kind: 'generic', summary: `用户洞察 · ${title}` },
    input,
  }),
  interactionId: id,
  state,
})
const file = (id: string, display: Record<string, unknown>): ApprovalItem => ({
  frame: callFrame(id, {
    approvalId: id,
    display: { kind: 'file_io', ...display },
    input: { path: 'a.md' },
    name: 'write_file',
  }),
  interactionId: id,
  state: 'pending',
})
const card = (
  items: readonly ApprovalItem[],
  connections?: McpConnectionsScope,
  readOnly = false,
) => (
  <ApprovalCard
    connections={connections}
    conversationId="c1"
    items={items}
    onRefresh={() => {}}
    readOnly={readOnly}
  />
)
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const qBtn = (name: string | RegExp) => screen.queryByRole('button', { name })

let viewport: ReturnType<typeof stubIntersectionObserver>
beforeEach(() => {
  viewport = stubIntersectionObserver({ inRange: true })
})
afterEach(() => {
  vi.unstubAllGlobals()
  Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight')
})

describe('approvalBatch & ApprovalCard', () => {
  it('approvalBatch 取最新待审步骤内所有审批调用并补孤立项，忽略非审批', () => {
    const mk = (
      id: string,
      state: InteractionState,
      interactionKind: 'approval' | 'question' = 'approval',
    ): TranscriptInteraction => ({
      interactionId: id,
      interactionKind,
      state,
    })
    const [a0, a1, a2, ghost, q] = [
      mk('a0', 'approved'),
      mk('a1', 'approved'),
      mk('a2', 'pending'),
      mk('ghost', 'pending'),
      mk('q1', 'pending', 'question'),
    ]
    const known = new Map([a0, a1, a2, ghost, q].map((i) => [i.interactionId, i]))
    const st = (ordinal: number, frames: ToolCallFrame[]) => ({
      frames,
      kind: 'step' as const,
      ordinal,
      state: 'running' as const,
      stepId: `s${ordinal}`,
      turnId: 't1',
    })
    const turns: TranscriptTurn[] = [
      {
        content: [],
        kind: 'turn',
        ordinal: 1,
        origin: { kind: 'user' },
        state: 'running',
        steps: [
          st(1, [callFrame('old', { approvalId: 'a0' })]),
          st(2, [
            callFrame('1', { approvalId: 'a1' }),
            callFrame('p'),
            callFrame('2', { approvalId: 'a2' }),
          ]),
        ],
        turnId: 't1',
      },
    ]
    expect(approvalBatch([], known, [q])).toEqual([])
    expect(
      approvalBatch(turns, known, [a2, ghost]).map(
        (i) => `${i.interactionId}:${i.frame?.frameId ?? '-'}:${i.state}`,
      ),
    ).toEqual(['a1:f_1:approved', 'a2:f_2:pending', 'ghost:-:pending'])
  })

  it('快捷键受可见性门控，参数展平/缩略图、非法参数隐藏按钮、多页签与 MCP 账号/只读/文件预览', async () => {
    setMockMcpConnections({
      agents: { insights: ['user-insights'] },
      users: { tester: { 'user-insights': { account: 'chen@example.com', state: 'connected' } } },
    })
    const insights: McpConnectionsScope = { agentId: 'insights' }
    const decisions = recordDecisions()
    const user = userEvent.setup()
    const input = { reportId: 'rpt_7f3c', filters: { region: '华东', tags: ['透气'] } }
    const imgJson = JSON.stringify({ options: [{ imageUrl: 'https://cdn.example.com/a.png' }] })
    const v1 = await renderWithProviders(
      card(
        [
          mcp('a0', '样本', { n: 1 }, 'approved'),
          mcp('a1', '发布', input),
          mcp('a2', '检索', 'not json'),
          mcp('a3', '投票', imgJson),
          mcp('a4', '报告', { n: 3 }, 'rejected'),
        ],
        insights,
      ),
    )
    expect(await screen.findByText('chen@example.com')).toBeInTheDocument()
    const [t0, t1, , , t4] = screen.getAllByRole('tab')
    expect(within(t0 as HTMLElement).getByRole('img', { name: '已同意' })).toBeInTheDocument()
    expect(within(t4 as HTMLElement).getByRole('img', { name: '已拒绝' })).toBeInTheDocument()
    expect(t1).toHaveAttribute('aria-selected', 'true')

    await viewport.scroll(false)
    await user.keyboard('12')
    expect(decisions).toEqual([])
    await viewport.scroll(true)
    await user.click(btn('参数'))
    expect(
      screen
        .getAllByRole('term')
        .map((t) => `${t.textContent}=${t.nextElementSibling?.textContent}`),
    ).toEqual(['reportId=rpt_7f3c', 'filters.region=华东', 'filters.tags=透气'])
    await user.click(t0 as HTMLElement)
    expect(btn('参数')).toHaveAttribute('aria-expanded', 'false')
    expect(qBtn('同意')).toBeNull()
    await user.click(t1 as HTMLElement)
    await user.keyboard('1')

    await user.click(screen.getByRole('tab', { name: /投票/ }))
    await user.click(btn('参数图片 1'))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(btn('参数'))
    expect(screen.getByText('options.imageUrl')).toBeVisible()
    await user.click(screen.getByRole('tab', { name: /检索/ }))
    expect(qBtn('参数')).toBeNull()
    await user.keyboard('2')
    expect(decisions).toEqual([
      { approved: true, interactionId: 'a1' },
      { approved: false, interactionId: 'a2' },
    ])
    v1.unmount()

    const v2 = await renderWithProviders(card([mcp('c1', '报告', { n: 1 })], insights, true))
    expect(screen.getByText('等待任务属主决定')).toBeVisible()
    expect(screen.queryByText('chen@example.com')).toBeNull()
    v2.unmount()

    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 840,
    })
    await renderWithProviders(
      card(
        [
          file('w1', { content: '长', operation: 'write', path: 'a.md' }),
          file('e1', {
            after: '镜头 2\n中景\n4 秒',
            before: '镜头 2\n近景\n4 秒',
            operation: 'edit',
            path: 'shots/分镜.md',
          }),
        ],
        insights,
      ),
    )
    expect(screen.queryByText('chen@example.com')).toBeNull()
    await user.click(btn('展开全部'))
    await user.click(btn('收起'))
    await user.click(screen.getByRole('tab', { name: /编辑文件/ }))
    expect(screen.getByRole('region', { name: '改动预览' })).toHaveTextContent(
      /^镜头 2−删去：近景\+新写：中景4 秒$/,
    )
  })
})
