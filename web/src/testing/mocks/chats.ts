import type { ToolCall, Turn } from '@soutlu/cue-sdk'
import { ChatServer, type AgentChat } from '../chat-server'
import { fileCall, say, think, toolCall, type TurnInfo, turnOf } from '../chat-turns'

export const MOCK_LONG_CONVERSATION_ID = '0199aaaa-0000-7000-8000-0000000000aa'
const LONG_HISTORY_TURNS = 24

const HISTORY_TURNS = 2

const CONTEXT = { context_tokens: 32768, max_context_tokens: 1048576 }

const DEMO_IMAGE_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='%23d1e8d6'/%3E%3Ccircle cx='160' cy='90' r='48' fill='%23006d42'/%3E%3C/svg%3E"

const DEMO_FRAME_URLS = [
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='%23e8dfd1'/%3E%3Crect x='96' y='54' width='128' height='72' fill='%23a8742a'/%3E%3C/svg%3E",
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='180'%3E%3Crect width='320' height='180' fill='%23d1dfe8'/%3E%3Cpolygon points='160,40 240,140 80,140' fill='%232a5f8a'/%3E%3C/svg%3E",
]

export const MOCK_CHILD_REPLY = 'S3-1 特写：鞋头压过水面；S3-2 中景：起跑；S3-3 全景：冲线。'
const CHILD_AGENT = 'shot-writer'
const CHILD_TASK = '写第 3 组的三个镜头'
const HISTORY_CHILD = 't2-child'

export const delegateCall = (id: string, childId: string, status: 'running' | 'ended'): ToolCall =>
  toolCall(id, 'delegate_task', {
    display: { agent_name: CHILD_AGENT, kind: 'agent_call', prompt: CHILD_TASK },
    status,
    subagent: { agent_id: childId, name: CHILD_AGENT, started_at: '2026-08-31T02:00:00Z' },
    ...(status === 'ended' ? { output: MOCK_CHILD_REPLY } : {}),
  })

export const childTurn = (text: string, fields: TurnInfo = {}): Turn =>
  turnOf({
    prompt: CHILD_TASK,
    steps: [
      [think('t1.1.f1', '先定每一镜的景别。'), ...(text === '' ? [] : [say('t1.1.f2', text)])],
    ],
    ...fields,
  })

const longTurn = (ordinal: number): Turn =>
  turnOf({
    duration_ms: 1200,
    ordinal,
    prompt: `长对话第 ${ordinal} 问`,
    started_at: '2026-08-30T01:00:00Z',
    steps: [[say(`t${ordinal}.1.f1`, `长对话第 ${ordinal} 轮的回复。`)]],
  })

const historyTurn = (ordinal: number): Turn =>
  turnOf({
    duration_ms: 4200,
    ended_at: `2026-08-31T02:00:0${ordinal}Z`,
    ordinal,
    prompt:
      ordinal === 1
        ? [
            { text: '参考这张图：', type: 'text' },
            { source: { kind: 'url', url: DEMO_IMAGE_URL }, type: 'image' },
            { text: '\n第 1 个问题', type: 'text' },
          ]
        : `第 ${ordinal} 个问题`,
    started_at: `2026-08-31T01:59:5${ordinal}Z`,
    steps: [
      [
        ...(ordinal === HISTORY_TURNS
          ? [
              fileCall(`call_${ordinal}`, 'read', 'shots/storyboard.md', {
                metadata: { lines: 3, path: 'shots/storyboard.md', truncated: false },
                output: '     1\t# 分镜\n     2\t\n     3\t## 镜头 1 · 产品特写 · 2.4s',
                view: 'file_content',
              }),
              delegateCall('call_t2_delegate', HISTORY_CHILD, 'ended'),
            ]
          : []),
        say(`t${ordinal}.1.f3`, `这是第 ${ordinal} 轮的回复。`),
      ],
    ],
    usage: { input_cache_creation: 0, input_cache_read: 4910, input_other: 12340, output: 1214 },
  })

const turnsUpTo = (count: number, turn: (ordinal: number) => Turn) =>
  Array.from({ length: count }, (_, index) => turn(index + 1))

const loadChat = (conversationId: string, agentId: string): AgentChat | undefined => {
  if (agentId === HISTORY_CHILD)
    return { prompts: [], turns: [childTurn(MOCK_CHILD_REPLY, { duration_ms: 6400 })] }
  if (agentId !== 'main') return undefined
  const turns =
    conversationId === MOCK_LONG_CONVERSATION_ID
      ? turnsUpTo(LONG_HISTORY_TURNS, longTurn)
      : turnsUpTo(HISTORY_TURNS, historyTurn)
  return { context: CONTEXT, prompts: [], turns }
}

export const mockChats = new ChatServer({ load: loadChat })

const still = new Set<string>([MOCK_LONG_CONVERSATION_ID])

/** 内容固定的演示对话，打开时不自动播放一轮。 */
export const isMockChatStill = (conversationId: string) => still.has(conversationId)

export type MockShowcase = { title: string; turns: () => Turn[] }

export const markMockShowcase = (conversationId: string, showcase: MockShowcase) => {
  still.add(conversationId)
  mockChats.set(conversationId, { context: CONTEXT, turns: showcase.turns() })
}

export type MockApprovalCall = {
  interactionId: string
  call: { id: string; name: string; display: unknown; input: unknown }
  output: string
}

/** 一轮停在审批上的对话：`lead` 是同一步里排在待审调用之前的条目；全部决定后按有没有同意的回复。 */
export type MockApprovalScenario = {
  prompt: string
  lead: Turn['items']
  calls: readonly MockApprovalCall[]
  reply: { approved: string; rejected: string }
}

const APPROVAL_DOCUMENT = [
  '# 封面',
  '',
  '两张镜头帧拼版，主图在左。',
  '',
  '## 画面',
  '',
  '- 左：镜头 1 的亚麻衬衫袖口特写，占画面三分之二',
  '- 右：镜头 2 的户外全景，压暗两档做衬底',
  '- 品牌字样放在右下角，不压住衬衫',
  '',
  '## 文字',
  '',
  '标题「夏季亚麻」用粗体，副标题写「轻、透、松弛」。',
  '',
  '## 尺寸',
  '',
  '竖版 9:16，导出 1080 × 1920，另存一张 1:1 给商品页。',
].join('\n')

export const COVER_APPROVAL: MockApprovalScenario = {
  calls: [
    {
      call: {
        display: {
          content: APPROVAL_DOCUMENT,
          kind: 'file_io',
          operation: 'write',
          path: 'shots/cover.md',
        },
        id: 'call_cover',
        input: { path: 'shots/cover.md', text: APPROVAL_DOCUMENT },
        name: 'write_file',
      },
      interactionId: 'appr_1',
      output: '已写入 17 行',
    },
  ],
  lead: [
    toolCall('call_skill', 'read_skill_file', {
      display: { args: 'references/镜头节奏.md', kind: 'skill_call', skill_name: '分镜脚本' },
      output: '一条镜头一个动作；封面取全片最亮的那一帧。',
    }),
    say('ta.1.f2', '两张镜头帧出好了：'),
    toolCall('call_frames', 'generate_shot_frames', {
      display: { detail: '镜头 1、2', kind: 'generic', summary: '生成画面' },
      metadata: {
        items: [
          { caption: 'S1-1', url: DEMO_FRAME_URLS[0] },
          { caption: 'S2-1', url: DEMO_FRAME_URLS[1] },
        ],
        note: '2 张 · dev 渠道',
      },
      output: '生成完成 2 帧（dev 渠道），版记录见 frames/grids/job-1.json。',
      view: 'media_grid',
    }),
  ],
  prompt: '把这两张镜头帧拼成封面',
  reply: { approved: '封面写好了。', rejected: '好，这一步跳过。' },
}

export const MOCK_APPROVAL_TURN_ID = 'ta'

const approvals = new Map<string, MockApprovalScenario>()

export const mockApprovalOf = (conversationId: string) => approvals.get(conversationId)

export const markMockAwaitingApproval = (
  conversationId: string,
  scenario: MockApprovalScenario = COVER_APPROVAL,
) => {
  approvals.set(conversationId, scenario)
  still.add(conversationId)
  const startedAt = '2026-08-31T02:10:00Z'
  const turn = turnOf({
    ordinal: 3,
    prompt: scenario.prompt,
    started_at: startedAt,
    status: 'running',
    steps: [
      [
        ...scenario.lead,
        ...scenario.calls.map(({ call: { id, name, ...call }, interactionId }) =>
          toolCall(id, name, {
            ...call,
            approval: { interaction_id: interactionId, state: 'pending' },
            status: 'running',
          }),
        ),
      ],
    ],
    turn_id: MOCK_APPROVAL_TURN_ID,
  })
  mockChats.update(conversationId, ({ turns }) => ({
    prompts: [
      {
        content: [{ text: scenario.prompt, type: 'text' }],
        created_at: startedAt,
        prompt_id: `p_${MOCK_APPROVAL_TURN_ID}`,
        status: 'running',
      },
    ],
    turns: [...turns, turn],
  }))
}

export const resetMockChats = () => {
  mockChats.reset()
  approvals.clear()
  still.clear()
  still.add(MOCK_LONG_CONVERSATION_ID)
}
