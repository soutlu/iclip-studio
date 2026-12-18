import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parsePromptContent } from '@/shared/lib/prompt-clipboard'
import type {
  PromptContentPart,
  ToolCallFrame,
  TranscriptInteraction,
  TranscriptTask,
  TranscriptTurn,
} from '@/shared/transcript/vendor'
import { ArtifactRegistry } from '@/shared/workbench'
import { renderWithProviders, renderWithTooltip } from '@/testing/render'
import { ConversationTurn } from './conversation-turn'
import { UserBubble } from './user-bubble'

const stubClipboard = () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}
const txt = (v: string): PromptContentPart => ({ text: v, type: 'text' })
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const qBtn = (name: string | RegExp) => screen.queryByRole('button', { name })

const turnOf = (
  frames: TranscriptTurn['steps'][number]['frames'],
  extra: Partial<TranscriptTurn> = {},
): TranscriptTurn => ({
  content: [txt('开场')],
  kind: 'turn',
  ordinal: 1,
  origin: { kind: 'user' },
  state: 'completed',
  steps: [
    {
      frames: [...frames],
      kind: 'step',
      ordinal: 1,
      state: 'completed',
      stepId: 't1.1',
      turnId: 't1',
    },
  ],
  turnId: 't1',
  ...extra,
})
const tool = (id: string, name: string, fields: Partial<ToolCallFrame> = {}): ToolCallFrame => ({
  frameId: id,
  kind: 'tool',
  name,
  state: 'done',
  toolCallId: id,
  ...fields,
})
const fileTool = (
  id: string,
  op: 'read' | 'write' | 'edit',
  path: string,
  fields: Partial<ToolCallFrame> = {},
) => tool(id, `${op}_file`, { display: { kind: 'file_io', operation: op, path }, ...fields })
const registry = () => {
  const r = new ArtifactRegistry()
  r.register({
    autoOpen: true,
    component: () => null,
    icon: 'grid',
    label: '分镜',
    match: { path: 'video_shot.json' },
    title: () => '分镜',
    type: 'storyboard',
  })
  return r
}
type TurnOpts = {
  hiddenFrameIds?: ReadonlySet<string>
  interactions?: ReadonlyMap<string, TranscriptInteraction>
  latest?: boolean
  onContinue?: () => void
  onFeedback?: (promptId: string, body: unknown) => Promise<void>
  onRegenerate?: () => void
  toolTasks?: ReadonlyMap<string, TranscriptTask>
}
const turnEl = (turn: TranscriptTurn, opts: TurnOpts = {}) => (
  <ConversationTurn
    hiddenFrameIds={opts.hiddenFrameIds}
    interactions={opts.interactions ?? new Map()}
    latest={opts.latest}
    onContinue={opts.onContinue}
    onFeedback={opts.onFeedback}
    onRegenerate={opts.onRegenerate}
    toolTasks={opts.toolTasks ?? new Map()}
    turn={turn}
  />
)
const renderTurn = (turn: TranscriptTurn, opts: TurnOpts = {}) =>
  renderWithProviders(turnEl(turn, opts), { initialPath: '/c/conv-1', registry: registry() })

afterEach(() => vi.restoreAllMocks())

describe('UserBubble', () => {
  it('超长折叠展开、带附件复制与媒体灯箱', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
    const user = userEvent.setup()
    const writeText = stubClipboard()
    const mixed: PromptContentPart[] = [
      txt('长说明\n'.repeat(20)),
      { source: { kind: 'url', url: 'https://example.com/v.mp4' }, type: 'video' },
    ]
    renderWithTooltip(<UserBubble content={mixed} />)
    await user.click(await screen.findByRole('button', { name: '展开' }))
    expect(btn('收起')).toBeInTheDocument()
    expect(qBtn('修改')).toBeNull()
    await user.click(btn('复制消息'))
    expect(parsePromptContent(writeText.mock.calls[0]?.[0] as string)).toEqual(mixed)
    await user.click(btn('v.mp4'))
    expect(
      within(screen.getByRole('dialog', { name: 'v.mp4' })).getByLabelText('v.mp4'),
    ).toHaveAttribute('src', 'https://example.com/v.mp4')
  })
})

describe('ConversationTurn', () => {
  it('助手复制跳过后台完成通知、被中断后台调用标失败', async () => {
    const user = userEvent.setup()
    const writeText = stubClipboard()
    const bd = (f: Partial<ToolCallFrame> = {}) =>
      tool('f1', 'breakdown_video', {
        display: { detail: 'ugg.mp4', kind: 'generic', summary: '拆解视频' },
        output: 'bg (task call_bd).',
        toolCallId: 'call_bd',
        ...f,
      })
    const task = (
      state: TranscriptTask['state'] = 'completed',
    ): ReadonlyMap<string, TranscriptTask> =>
      new Map([
        [
          'call_bd',
          {
            description: '拆解',
            detached: true,
            endedAt: '2026-10-11T08:03:12Z',
            kind: 'tool',
            outputTail: '',
            startedAt: '2026-10-11T08:00:00Z',
            state,
            taskId: 'call_bd',
          },
        ],
      ])

    const { rerender } = await renderTurn(
      turnOf([
        { frameId: 'f0', kind: 'text', role: 'assistant', text: '旧段' },
        { content: [txt('插话')], frameId: 'f1', kind: 'text', role: 'user', text: '插话' },
        bd(),
        { frameId: 'f2', kind: 'text', role: 'assistant', text: '## 最终回复' },
        {
          content: [txt('已拆解')],
          frameId: 'f3',
          kind: 'text',
          role: 'user',
          taskId: 'call_bd',
          text: '已拆解',
        },
        { frameId: 'f4', kind: 'text', role: 'assistant', text: '补充' },
      ]),
      { toolTasks: task() },
    )
    await user.click(btn('复制'))
    expect(writeText).toHaveBeenCalledWith('## 最终回复\n\n补充')

    rerender(
      turnEl(turnOf([bd({ error: '中断', output: undefined, state: 'error' })]), {
        toolTasks: task('killed'),
      }),
    )
    expect(screen.getByRole('img', { name: '失败' })).toBeInTheDocument()
    expect(screen.queryByText('已转入后台')).toBeNull()
  })

  it('按 view 渲染 media_grid/file_content/edit/search_results，文件名打开工作台或产物面板', async () => {
    const user = userEvent.setup()
    const items = [
      { caption: 'S01 · 特写', url: 'https://example.com/a.png' },
      { caption: 'S02 · 全景', url: 'https://example.com/b.png' },
    ]
    const { router } = await renderTurn(
      turnOf([
        fileTool('fr', 'read', 'shots/storyboard.md', {
          metadata: { lines: 3, path: 'shots/storyboard.md', truncated: true },
          output: '     1\t# 分镜\n     2\t\n     3\tS01 特写\n[还有 6 行没读，接着从第 4 行读]',
          view: 'file_content',
        }),
        tool('fm', 'generate_shot_frames', {
          display: { kind: 'generic', summary: '出镜头帧' },
          metadata: { items },
          output: 'ok',
          view: 'media_grid',
        }),
        fileTool('fe', 'edit', 'shots/storyboard.md', {
          display: {
            after: '镜头 2\n中景',
            before: '镜头 2\n近景',
            kind: 'file_io',
            operation: 'edit',
            path: 'shots/storyboard.md',
          },
          metadata: { added: 1, removed: 1 },
        }),
        tool('fs', 'search_files', {
          display: { kind: 'search', query: '夜景' },
          metadata: {
            matches: [{ file: 'shots/s01.md', line: 4, text: '开场夜景' }],
            query: '夜景',
            truncated: true,
          },
          view: 'search_results',
        }),
        fileTool('fw', 'write', '/notes//剪辑说明.md', {
          display: {
            content: '节奏',
            kind: 'file_io',
            operation: 'write',
            path: '/notes//剪辑说明.md',
          },
        }),
        fileTool('fa', 'edit', 'video_shot.json'),
        fileTool('fb', 'read', 'shots/../a.md'),
      ]),
    )
    expect(screen.getAllByRole('figure')).toHaveLength(2)
    await user.click(btn('展开「读取文件 storyboard.md」的详情'))
    expect(screen.getByRole('heading', { name: '分镜' })).toBeInTheDocument()
    expect(screen.queryByText(/还有 6 行没读/)).toBeNull()

    await user.click(btn(/^已完成：/))
    await user.click(btn('展开「编辑文件 storyboard.md」的详情'))
    expect(screen.getByRole('region', { name: '改动' })).toHaveTextContent(
      '镜头 2−删去：近景+新写：中景',
    )
    expect(screen.getByText('1 处命中')).toBeInTheDocument()
    await user.click(btn('展开「搜索工作区 夜景」的详情'))
    expect(screen.getByText('命中较多，仅列出部分结果')).toBeInTheDocument()
    await user.click(btn('剪辑说明.md'))
    expect(router.state.location.search).toMatchObject({
      artifact: 'workspace',
      file: 'notes/剪辑说明.md',
    })
    await user.click(btn('video_shot.json'))
    expect(router.state.location.search).toMatchObject({ artifact: 'file:video_shot.json' })
    expect(qBtn('a.md')).toBeNull()
  })

  it('图片墙条目只有 media_id 时从取图接口显示图片', async () => {
    const mediaId = 'ab'.repeat(32)
    await renderTurn(
      turnOf([
        tool('fx', 'extract_images', {
          metadata: { items: [{ media_id: mediaId }] },
          output: '抽出一张图',
          view: 'media_grid',
        }),
      ]),
    )
    expect(screen.getByRole('img', { name: '图片' })).toHaveAttribute(
      'src',
      `/api/media/${mediaId}`,
    )
  })

  it('运行隐藏复制、审批态/隐藏待审/活动组自动收起与结果入口、失败轮复制与重试', async () => {
    const user = userEvent.setup()
    const writeText = stubClipboard()
    const mk = (
      id: string,
      state: 'rejected' | 'approved',
      toolCallId: string,
    ): [string, TranscriptInteraction] => [
      id,
      { interactionId: id, interactionKind: 'approval', state, toolCallId },
    ]
    const interactions = new Map([mk('a_rej', 'rejected', 'f_rej'), mk('a_ok', 'approved', 'f_ok')])
    const frames = (state: 'running' | 'done') => [
      { frameId: 'f0', kind: 'thinking' as const, text: '思考' },
      fileTool('f_rej', 'write', 'shots/rej.md', {
        approvalId: 'a_rej',
        error: '用户拒绝',
        state: 'error',
      }),
      fileTool('f_err', 'write', 'shots/err.md', {
        approvalId: 'a_err',
        error: '运行中断',
        state: 'error',
      }),
      fileTool('f_ok', 'write', 'shots/ok.md', { approvalId: 'a_ok' }),
      fileTool('f_hide', 'write', 'shots/hide.md', { approvalId: 'a_hide', state: 'running' }),
      fileTool('f_art', 'edit', 'video_shot.json', { state }),
      fileTool('f_run', 'read', 'shots/run.md', { state }),
      { frameId: 'ft', kind: 'text' as const, role: 'assistant' as const, text: '输出中' },
    ]
    const hidden = new Set(['f_hide'])
    const { rerender, router } = await renderTurn(turnOf(frames('running'), { state: 'running' }), {
      hiddenFrameIds: hidden,
      interactions,
    })
    expect(qBtn('复制')).toBeNull()
    expect(btn(/^进行中：/)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('list', { name: '本轮结果' })).toBeNull()

    rerender(turnEl(turnOf(frames('done')), { hiddenFrameIds: hidden, interactions }))
    const header = btn('有失败：写入 1 个文件 · 编辑 1 处 · 读取 1 个文件')
    expect(header).toHaveAttribute('aria-expanded', 'false')
    expect(header).not.toHaveTextContent('失败')
    await user.click(header)
    expect(screen.getByText('已拒绝')).toBeInTheDocument()
    expect(qBtn('rej.md')).toBeNull()
    expect(screen.getByText('已同意')).toBeInTheDocument()
    expect(screen.queryByText('hide.md')).toBeNull()
    await user.click(btn('展开「写入文件 err.md」的详情'))
    expect(screen.getByText('运行中断')).toBeInTheDocument()

    const results = within(screen.getByRole('list', { name: '本轮结果' })).getAllByRole('button')
    expect(results.map((b) => b.textContent)).toEqual(['ok.md已写入', 'video_shot.json已编辑'])
    await user.click(results[1] as HTMLElement)
    expect(router.state.location.search).toMatchObject({ artifact: 'file:video_shot.json' })

    const onContinue = vi.fn()
    const onRegen = vi.fn()
    const err = 'UnexpectedModelBehavior("max retries")'
    const failedTurn = turnOf([{ frameId: 'f1', kind: 'text', role: 'assistant', text: '一半' }], {
      error: err,
      state: 'failed',
    })
    rerender(turnEl(failedTurn, { latest: true }))
    expect(screen.getByText('该轮未完成')).toBeInTheDocument()
    expect(btn('复制错误信息')).toBeInTheDocument()
    expect(qBtn('继续')).toBeNull()

    rerender(turnEl(failedTurn, { latest: true, onContinue, onRegenerate: onRegen }))
    expect(screen.getByText('该轮未完成')).toBeInTheDocument()
    expect(screen.queryByText(/UnexpectedModelBehavior/)).toBeNull()
    await user.click(btn('复制错误信息'))
    expect(writeText).toHaveBeenCalledWith(err)
    await user.click(btn('继续'))
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(onRegen).not.toHaveBeenCalled()

    rerender(turnEl(failedTurn, { onContinue, onRegenerate: onRegen }))
    expect(screen.getByText('一半')).toBeInTheDocument()
    expect(screen.queryByText('该轮未完成')).toBeNull()
    expect(qBtn('继续')).toBeNull()
    expect(qBtn('复制错误信息')).toBeNull()
  })

  it('反馈入口要有 triggerPromptId，刚展开按 Esc 收起；换了 triggerPromptId 后「已反馈」回到「反馈」', async () => {
    const user = userEvent.setup()
    const onFeedback = vi.fn<(promptId: string, body: unknown) => Promise<void>>()
    onFeedback.mockResolvedValue(undefined)
    const reply = turnOf([{ frameId: 'f1', kind: 'text', role: 'assistant', text: '好了' }])
    const done = { ...reply, triggerPromptId: 'p1' }
    const { rerender } = await renderTurn(reply, { latest: true, onFeedback })
    expect(btn('复制')).toBeInTheDocument()
    expect(qBtn('反馈')).toBeNull()

    rerender(turnEl(done, { latest: true, onFeedback }))
    await user.click(btn('反馈'))
    expect(screen.getByRole('group', { name: '反馈' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('group', { name: '反馈' })).toBeNull()
    await user.click(btn('反馈'))
    await user.click(btn('效果很好'))
    expect(await screen.findByRole('button', { name: '已反馈' })).toBeInTheDocument()
    expect(onFeedback).toHaveBeenCalledWith('p1', { tags: ['good'], turn: 1 })

    rerender(turnEl({ ...done, triggerPromptId: 'p2' }, { latest: true, onFeedback }))
    expect(btn('反馈')).toHaveAttribute('aria-expanded', 'false')
    expect(qBtn('已反馈')).toBeNull()
  })
})
