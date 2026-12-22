import type { Approval, Item, PromptContent, ToolCall, Turn } from '@soutlu/cue-sdk'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { parsePromptContent } from '@/shared/lib/prompt-clipboard'
import { ArtifactRegistry } from '@/shared/workbench'
import {
  fileCall,
  say,
  textContent,
  think,
  toolCall,
  type TurnInfo,
  turnOf,
} from '@/testing/chat-turns'
import { renderWithProviders, renderWithTooltip } from '@/testing/render'
import { ConversationTurn } from './conversation-turn'
import type { BackgroundTasks } from './turn-items'
import { UserBubble } from './user-bubble'

const stubClipboard = () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  return writeText
}
const btn = (name: string | RegExp) => screen.getByRole('button', { name })
const qBtn = (name: string | RegExp) => screen.queryByRole('button', { name })

const turnWith = (items: readonly Item[], info: TurnInfo = {}) =>
  turnOf({ prompt: '开场', steps: [items], ...info })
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
  backgroundTasks?: BackgroundTasks
  hiddenItemIds?: ReadonlySet<string>
  latest?: boolean
  onContinue?: () => void
  onRegenerate?: () => void
}
const turnEl = (turn: Turn, { backgroundTasks = new Map(), ...opts }: TurnOpts = {}) => (
  <ConversationTurn backgroundTasks={backgroundTasks} turn={turn} {...opts} />
)
const renderTurn = (turn: Turn, opts: TurnOpts = {}) =>
  renderWithProviders(turnEl(turn, opts), { initialPath: '/c/conv-1', registry: registry() })

describe('UserBubble', () => {
  it('超长折叠展开、带附件复制与媒体灯箱', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(240)
    const user = userEvent.setup()
    const writeText = stubClipboard()
    const mixed: PromptContent = [
      ...textContent('长说明\n'.repeat(20)),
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
    const breakdown = (fields: Partial<ToolCall> = {}) =>
      toolCall('call_bd', 'breakdown_video', {
        display: { detail: 'ugg.mp4', kind: 'generic', summary: '拆解视频' },
        output: 'bg (task call_bd).',
        ...fields,
      })
    const task = (outcome: 'completed' | 'interrupted'): BackgroundTasks =>
      new Map([
        [
          'call_bd',
          {
            ended_at: '2026-10-11T08:03:12Z',
            outcome,
            started_at: '2026-10-11T08:00:00Z',
            status: 'ended',
            title: '拆解',
          },
        ],
      ])

    const { rerender } = await renderTurn(
      turnWith([
        say('f0', '旧段'),
        {
          content: textContent('插话'),
          item_id: 'f1',
          outcome: 'completed',
          placement: 'steer',
          prompt_ids: ['p_steer'],
          status: 'ended',
          type: 'user_message',
        },
        breakdown(),
        say('f2', '## 最终回复'),
        {
          item_id: 'f3',
          outcome: 'completed',
          status: 'ended',
          text: '已拆解',
          tool_call_id: 'call_bd',
          type: 'notification',
        },
        say('f4', '补充'),
      ]),
      { backgroundTasks: task('completed') },
    )
    await user.click(btn('复制'))
    expect(writeText).toHaveBeenCalledWith('## 最终回复\n\n补充')

    rerender(
      turnEl(turnWith([breakdown({ error: '中断', outcome: 'interrupted', output: undefined })]), {
        backgroundTasks: task('interrupted'),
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
      turnWith([
        fileCall('fr', 'read', 'shots/storyboard.md', {
          metadata: { lines: 3, path: 'shots/storyboard.md', truncated: true },
          output: '     1\t# 分镜\n     2\t\n     3\tS01 特写\n[还有 6 行没读，接着从第 4 行读]',
          view: 'file_content',
        }),
        toolCall('fm', 'generate_shot_frames', {
          display: { kind: 'generic', summary: '出镜头帧' },
          metadata: { items },
          output: 'ok',
          view: 'media_grid',
        }),
        fileCall('fe', 'edit', 'shots/storyboard.md', {
          display: {
            after: '镜头 2\n中景',
            before: '镜头 2\n近景',
            kind: 'file_io',
            operation: 'edit',
            path: 'shots/storyboard.md',
          },
          metadata: { added: 1, removed: 1 },
        }),
        toolCall('fs', 'search_files', {
          display: { kind: 'search', query: '夜景' },
          metadata: {
            matches: [{ file: 'shots/s01.md', line: 4, text: '开场夜景' }],
            query: '夜景',
            truncated: true,
          },
          view: 'search_results',
        }),
        fileCall('fw', 'write', '/notes//剪辑说明.md', {
          display: {
            content: '节奏',
            kind: 'file_io',
            operation: 'write',
            path: '/notes//剪辑说明.md',
          },
        }),
        fileCall('fa', 'edit', 'video_shot.json'),
        fileCall('fb', 'read', 'shots/../a.md'),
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
      turnWith([
        toolCall('fx', 'extract_images', {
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
    const approval = (id: string, state: Approval['state']) => ({
      approval: { interaction_id: id, state },
    })
    const items = (status: 'running' | 'ended') => [
      think('f0', '思考'),
      fileCall('f_rej', 'write', 'shots/rej.md', {
        ...approval('a_rej', 'rejected'),
        error: '用户拒绝',
        outcome: 'failed',
      }),
      fileCall('f_err', 'write', 'shots/err.md', {
        ...approval('a_err', 'cancelled'),
        error: '运行中断',
        outcome: 'interrupted',
      }),
      fileCall('f_ok', 'write', 'shots/ok.md', approval('a_ok', 'approved')),
      fileCall('f_hide', 'write', 'shots/hide.md', {
        ...approval('a_hide', 'pending'),
        status: 'running',
      }),
      fileCall('f_art', 'edit', 'video_shot.json', { status }),
      fileCall('f_run', 'read', 'shots/run.md', { status }),
      say('ft', '输出中'),
    ]
    const hiddenItemIds = new Set(['f_hide'])
    const { rerender, router } = await renderTurn(
      turnWith(items('running'), { status: 'running' }),
      {
        hiddenItemIds,
      },
    )
    expect(qBtn('复制')).toBeNull()
    expect(btn(/^进行中：/)).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('list', { name: '本轮结果' })).toBeNull()

    rerender(turnEl(turnWith(items('ended')), { hiddenItemIds }))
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
    const failedTurn = turnWith([say('f1', '一半')], { error: err, outcome: 'failed' })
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
})
