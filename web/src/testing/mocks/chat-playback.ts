import type { PromptContent, Turn } from '@soutlu/cue-sdk'
import {
  fileCall,
  say,
  textContent,
  think,
  toolCall,
  turnOf,
  withItems,
  withNewStep,
  withTurnEnded,
} from '../chat-turns'
import {
  childTurn,
  delegateCall,
  MOCK_APPROVAL_TURN_ID,
  MOCK_CHILD_REPLY,
  mockApprovalOf,
  mockChats,
  resetMockChats,
} from './chats'

const BEAT_MS = 500

const DEMO_THINKING = '先看看目录里已经有哪些镜头，再决定补哪几条。'

const DEMO_CHUNKS = [
  '好的，我先看一下这段素材：\n\n',
  '- 拆出 3 个镜头\n- 写进 `shots/storyboard.md`\n\n',
  '生成参数也定好了：\n\n```json\n{\n  "shots": 3,\n  "fps": 5,\n  "ratio": "9:16"\n}\n```\n\n',
  '**镜头表已经更新。**\n\n<details><summary>看设定</summary>\n\n| 镜头 | 时长 |\n| --- | --- |\n| S01 | 2.4s |\n\n</details>',
]

const CAMERA_MATCHES = [
  { file: 'shots/s01.md', line: 4, text: '运镜：缓推' },
  { file: 'shots/s02.md', line: 9, text: '运镜：横移跟随' },
  { file: 'shots/s03.md', line: 2, text: '运镜幅度小于半个画面' },
]

type Prompt = { promptId: string; content: PromptContent }

export type TurnBeat = (turn: Turn) => Turn

type MockScript = (turnId: string) => TurnBeat[]

const scripts = new Map<string, MockScript>()

/** 让这段对话的每一轮都按给定脚本播放，不播默认的演示。 */
export const markMockScript = (conversationId: string, script: MockScript) => {
  scripts.set(conversationId, script)
}

const timers = new Map<string, ReturnType<typeof setTimeout>[]>()

let played = 0

export const resetMockPlayback = () => {
  for (const handles of timers.values()) for (const handle of handles) clearTimeout(handle)
  timers.clear()
  scripts.clear()
  played = 0
  resetMockChats()
}

const activeTurn = (conversationId: string): Turn | undefined => {
  const latest = mockChats.read(conversationId)?.turns.at(-1)
  return latest?.status === 'running' ? latest : undefined
}

const queuedOf = (conversationId: string) =>
  mockChats.read(conversationId)?.prompts.filter(({ status }) => status === 'queued') ?? []

const schedule = (conversationId: string, beats: readonly (() => void)[]) => {
  const handles = beats.map((beat, index) => setTimeout(beat, BEAT_MS * (index + 1)))
  timers.set(conversationId, [...(timers.get(conversationId) ?? []), ...handles])
}

const finish = (conversationId: string, turnId: string, fields: Partial<Turn>) => {
  for (const handle of timers.get(conversationId) ?? []) clearTimeout(handle)
  timers.delete(conversationId)
  mockChats.update(conversationId, ({ prompts, turns }) => ({
    prompts: prompts.filter(({ status }) => status === 'queued'),
    turns: turns.map((turn) => (turn.turn_id === turnId ? withTurnEnded(turn, fields) : turn)),
  }))
  const [next] = queuedOf(conversationId)
  if (next !== undefined)
    playMockTurn(conversationId, { content: next.content, promptId: next.prompt_id })
}

const demoBeats = (conversationId: string, turnId: string): (() => void)[] => {
  const childId = `${turnId}-child`
  const delegateId = `${turnId}-delegate`
  const main = (change: TurnBeat) => () => mockChats.updateTurn(conversationId, turnId, change)
  const child = (text: string, ended: boolean) => () =>
    mockChats.set(
      conversationId,
      {
        turns: [childTurn(text, ended ? { duration_ms: BEAT_MS * 3 } : { status: 'running' })],
      },
      childId,
    )
  const search = (status: 'running' | 'ended') =>
    toolCall(`${turnId}-call`, 'search_files', {
      display: { kind: 'search', query: '运镜' },
      status,
      view: 'search_results',
      ...(status === 'ended'
        ? {
            metadata: { matches: CAMERA_MATCHES, query: '运镜', truncated: false },
            output: CAMERA_MATCHES.map((m) => `${m.file}:${m.line}\t${m.text}`).join('\n'),
          }
        : {}),
    })
  const writing = (status: 'running' | 'ended') =>
    fileCall(`${turnId}-call2`, 'write', 'shots/storyboard.md', {
      status,
      ...(status === 'ended'
        ? { metadata: { chip: '1.2 KB' }, output: '已写入 shots/storyboard.md（1234 字节）' }
        : {}),
    })
  child('', false)()
  return [
    main((turn) =>
      withItems(withNewStep(turn), think(`${turnId}.f2`, DEMO_THINKING), search('running')),
    ),
    main((turn) => withItems(turn, search('ended'), writing('running'))),
    main((turn) => withItems(turn, writing('ended'), delegateCall(delegateId, childId, 'running'))),
    child('', false),
    child('S3-1 特写：鞋头压过水面；', false),
    child(MOCK_CHILD_REPLY, true),
    main((turn) => withItems(turn, delegateCall(delegateId, childId, 'ended'))),
    ...DEMO_CHUNKS.map((_, index) =>
      main((turn) =>
        withItems(turn, say(`${turnId}.f3`, DEMO_CHUNKS.slice(0, index + 1).join(''))),
      ),
    ),
  ]
}

export const playMockTurn = (conversationId: string, prompt: Prompt) => {
  played += 1
  const turnId = `t-played-${played}`
  const startedAt = new Date().toISOString()
  mockChats.update(conversationId, ({ prompts, turns }) => ({
    prompts: [
      ...prompts.filter((known) => known.prompt_id !== prompt.promptId),
      {
        content: prompt.content,
        created_at: startedAt,
        prompt_id: prompt.promptId,
        status: 'running',
      },
    ],
    turns: [
      ...turns,
      turnOf({
        ordinal: (turns.at(-1)?.ordinal ?? 0) + 1,
        prompt: prompt.content,
        promptId: prompt.promptId,
        started_at: startedAt,
        status: 'running',
        steps: [],
        turn_id: turnId,
      }),
    ],
  }))
  const script = scripts.get(conversationId)?.(turnId)
  const beats =
    script?.map((beat) => () => mockChats.updateTurn(conversationId, turnId, beat)) ??
    demoBeats(conversationId, turnId)
  schedule(conversationId, [
    ...beats,
    () =>
      finish(conversationId, turnId, {
        usage: { input_cache_creation: 0, input_cache_read: 3080, input_other: 8230, output: 964 },
      }),
  ])
}

export const submitMockPrompt = (conversationId: string, prompt: Prompt): 'queued' | 'running' => {
  if (activeTurn(conversationId) === undefined) {
    playMockTurn(conversationId, prompt)
    return 'running'
  }
  mockChats.update(conversationId, ({ prompts }) => ({
    prompts: [
      ...prompts,
      {
        content: prompt.content,
        created_at: new Date().toISOString(),
        prompt_id: prompt.promptId,
        status: 'queued',
      },
    ],
  }))
  return 'queued'
}

/** 重新生成最后一轮；不是最后一轮或还在进行时返回 `false`。 */
export const regenerateMockTurn = (
  conversationId: string,
  turnId: string,
  { content, promptId }: Partial<Prompt>,
): boolean => {
  const latest = mockChats.read(conversationId)?.turns.at(-1)
  if (latest?.turn_id !== turnId || latest.status === 'running') return false
  const opener = latest.items.find((item) => item.type === 'user_message')
  mockChats.update(conversationId, ({ turns }) => ({ turns: turns.slice(0, -1) }))
  playMockTurn(conversationId, {
    content: content ?? opener?.content ?? textContent(''),
    promptId: promptId ?? crypto.randomUUID(),
  })
  return true
}

/** 撤回排队的消息，或停止它正在进行的那一轮；早已结束时返回 `false`。 */
export const abortMockPrompt = (conversationId: string, promptId: string): boolean => {
  if (queuedOf(conversationId).some((prompt) => prompt.prompt_id === promptId)) {
    mockChats.update(conversationId, ({ prompts }) => ({
      prompts: prompts.filter((prompt) => prompt.prompt_id !== promptId),
    }))
    return true
  }
  const active = activeTurn(conversationId)
  const running = mockChats
    .read(conversationId)
    ?.prompts.some((prompt) => prompt.prompt_id === promptId)
  if (active === undefined || running !== true) return false
  const childId = `${active.turn_id}-child`
  mockChats.read(conversationId, childId)?.turns.forEach((turn) => {
    if (turn.status === 'running')
      mockChats.updateTurn(
        conversationId,
        turn.turn_id,
        (child) => withTurnEnded(child, { outcome: 'interrupted' }),
        childId,
      )
  })
  finish(conversationId, active.turn_id, { outcome: 'interrupted' })
  return true
}

/** 把排队的消息插进正在进行的这一轮；已经不在排队时返回 `false`。 */
export const steerMockPrompts = (conversationId: string, promptIds: readonly string[]): boolean => {
  const picked = queuedOf(conversationId).filter((prompt) => promptIds.includes(prompt.prompt_id))
  const active = activeTurn(conversationId)
  if (picked.length === 0 || active === undefined) return false
  const turnId = active.turn_id
  mockChats.update(conversationId, ({ prompts, turns }) => ({
    prompts: prompts.filter((prompt) => !promptIds.includes(prompt.prompt_id)),
    turns: turns.map((turn) =>
      turn.turn_id === turnId
        ? withItems(
            turn.steps.length === 0 ? withNewStep(turn) : turn,
            ...picked.map((prompt) => ({
              content: prompt.content,
              item_id: `${turnId}.${prompt.prompt_id}`,
              outcome: 'completed' as const,
              placement: 'steer' as const,
              prompt_ids: [prompt.prompt_id],
              status: 'ended' as const,
              type: 'user_message' as const,
            })),
          )
        : turn,
    ),
  }))
  schedule(conversationId, [
    () =>
      mockChats.updateTurn(conversationId, turnId, (turn) =>
        withItems(turn, say(`${turnId}.f4`, '收到，一起做。')),
      ),
  ])
  return true
}

/** 记下对一次审批的决定；全部决定后这一轮接着跑完。 */
export const decideMockApproval = (
  conversationId: string,
  interactionId: string,
  approved: boolean,
): 'accepted' | 'conflict' | 'missing' => {
  const scenario = mockApprovalOf(conversationId)
  const approvals = () =>
    mockChats
      .read(conversationId)
      ?.turns.find((turn) => turn.turn_id === MOCK_APPROVAL_TURN_ID)
      ?.items.flatMap((item) => (item.type === 'tool_call' ? (item.approval ?? []) : [])) ?? []
  const wanted = approved ? 'approved' : 'rejected'
  const current = approvals().find((approval) => approval.interaction_id === interactionId)
  if (scenario === undefined || current === undefined) return 'missing'
  if (current.state !== 'pending') return current.state === wanted ? 'accepted' : 'conflict'
  mockChats.updateTurn(conversationId, MOCK_APPROVAL_TURN_ID, (turn) => ({
    ...turn,
    items: turn.items.map((item) =>
      item.type === 'tool_call' && item.approval?.interaction_id === interactionId
        ? { ...item, approval: { interaction_id: interactionId, state: wanted } }
        : item,
    ),
  }))
  const decided = approvals()
  if (decided.some(({ state }) => state === 'pending')) return 'accepted'
  mockChats.updateTurn(conversationId, MOCK_APPROVAL_TURN_ID, (turn) =>
    withItems(
      {
        ...turn,
        items: turn.items.map((item) => {
          if (item.type !== 'tool_call' || item.approval === undefined) return item
          const call = scenario.calls.find(
            (candidate) => candidate.interactionId === item.approval?.interaction_id,
          )
          return item.approval.state === 'approved'
            ? { ...item, outcome: 'completed', output: call?.output, status: 'ended' }
            : { ...item, error: '你拒绝了这一步', outcome: 'failed', status: 'ended' }
        }),
      },
      say(
        `${MOCK_APPROVAL_TURN_ID}.reply`,
        decided.some(({ state }) => state === 'approved')
          ? scenario.reply.approved
          : scenario.reply.rejected,
      ),
    ),
  )
  finish(conversationId, MOCK_APPROVAL_TURN_ID, {})
  return 'accepted'
}
