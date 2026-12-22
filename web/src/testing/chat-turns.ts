import type {
  AssistantMessage,
  Item,
  PromptContent,
  Reasoning,
  ToolCall,
  Turn,
} from '@soutlu/cue-sdk'

const DEFAULT_TIME = '2026-08-31T02:00:00Z'

export const textContent = (text: string): PromptContent => [{ text, type: 'text' }]

export const say = (id: string, text: string): AssistantMessage => ({
  item_id: id,
  outcome: 'completed',
  status: 'ended',
  text,
  type: 'assistant_message',
})

export const think = (id: string, text: string, fields: Partial<Reasoning> = {}): Reasoning => ({
  item_id: id,
  status: 'ended',
  text,
  type: 'reasoning',
  ...(fields.status === 'running' ? {} : { outcome: 'completed' as const }),
  ...fields,
})

export const toolCall = (id: string, name: string, fields: Partial<ToolCall> = {}): ToolCall => ({
  item_id: id,
  name,
  status: 'ended',
  tool_call_id: id,
  type: 'tool_call',
  ...(fields.status === 'running' ? {} : { outcome: 'completed' as const }),
  ...fields,
})

export const fileCall = (
  id: string,
  operation: 'read' | 'write' | 'edit',
  path: string,
  fields: Partial<ToolCall> = {},
): ToolCall =>
  toolCall(id, `${operation}_file`, { display: { kind: 'file_io', operation, path }, ...fields })

export type TurnInfo = Partial<Omit<Turn, 'items' | 'steps'>>

type TurnFields = TurnInfo & {
  prompt: string | PromptContent
  promptId?: string
  /** 每一步里的条目，不含开场消息；轮次进行中时最后一步也在进行。 */
  steps: readonly (readonly Item[])[]
}

/** 拼一轮：默认已完成，给 `status: 'running'` 就是进行中。 */
export const turnOf = ({ prompt, promptId, steps, ...fields }: TurnFields): Turn => {
  const ordinal = fields.ordinal ?? 1
  const turnId = fields.turn_id ?? `t${ordinal}`
  const startedAt = fields.started_at ?? DEFAULT_TIME
  const running = fields.status === 'running'
  const endedAt = fields.ended_at ?? startedAt
  return {
    ordinal,
    started_at: startedAt,
    status: 'ended',
    turn_id: turnId,
    ...(running ? {} : { ended_at: endedAt, outcome: 'completed' as const }),
    ...fields,
    items: [
      {
        content: typeof prompt === 'string' ? textContent(prompt) : prompt,
        item_id: `${turnId}.user`,
        outcome: 'completed',
        placement: 'opener',
        prompt_ids: [promptId ?? `p_${turnId}`],
        status: 'ended',
        type: 'user_message',
      },
      ...steps.flatMap((items, index) => items.map((item) => ({ ...item, step_index: index + 1 }))),
    ],
    steps: steps.map((_, index) =>
      running && index === steps.length - 1
        ? { index: index + 1, started_at: startedAt }
        : { ended_at: endedAt, index: index + 1, outcome: 'completed', started_at: startedAt },
    ),
  }
}

/** 按编号替换这一轮里的条目，没有就加在末尾、归到最后一步。 */
export const withItems = (turn: Turn, ...items: readonly Item[]): Turn => {
  const lastStep = turn.steps.at(-1)?.index
  return items.reduce((current, item) => {
    const placed = lastStep === undefined ? item : { step_index: lastStep, ...item }
    const known = current.items.some(({ item_id }) => item_id === item.item_id)
    return {
      ...current,
      items: known
        ? current.items.map((old) => (old.item_id === item.item_id ? placed : old))
        : [...current.items, placed],
    }
  }, turn)
}

export const withNewStep = (turn: Turn, startedAt = new Date().toISOString()): Turn => ({
  ...turn,
  steps: [...turn.steps, { index: turn.steps.length + 1, started_at: startedAt }],
})

export const withStepEnded = (turn: Turn, endedAt = new Date().toISOString()): Turn => ({
  ...turn,
  steps: turn.steps.map((step) =>
    step.ended_at === undefined ? { ...step, ended_at: endedAt, outcome: 'completed' } : step,
  ),
})

export const withTurnEnded = (turn: Turn, fields: Partial<Turn> = {}): Turn => {
  const endedAt = new Date().toISOString()
  return {
    ...withStepEnded(turn, endedAt),
    ended_at: endedAt,
    outcome: 'completed',
    status: 'ended',
    ...fields,
  }
}
