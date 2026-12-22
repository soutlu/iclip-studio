import type { Item, Step, ToolCall } from '@soutlu/cue-sdk'
import { formatElapsed } from '@/shared/lib/duration'
import { toolCard, toolMedia, toolOutcome } from './tool-display'

export type TurnEntry = {
  item: Item
  step: Step | undefined
}

export type ActivityNode =
  { kind: 'entry'; entry: TurnEntry } | { kind: 'run'; runId: string; items: readonly TurnEntry[] }

export type SummaryClause = {
  text: string
  tone?: 'faint'
  pinned?: boolean
}

const foldable = (item: Item) =>
  item.type === 'reasoning' ||
  (item.type === 'tool_call' && toolMedia(item).length === 0 && item.subagent === undefined)

export const groupTurnEntries = (entries: readonly TurnEntry[]): ActivityNode[] => {
  const out: ActivityNode[] = []
  let buffer: TurnEntry[] = []

  const flush = () => {
    if (buffer.length >= 2 && buffer.some((entry) => entry.item.type === 'tool_call')) {
      out.push({ items: buffer, kind: 'run', runId: `${buffer[0]?.item.item_id}.run` })
    } else {
      for (const entry of buffer) out.push({ entry, kind: 'entry' })
    }
    buffer = []
  }

  for (const entry of entries) {
    if (foldable(entry.item)) {
      buffer.push(entry)
    } else {
      flush()
      out.push({ entry, kind: 'entry' })
    }
  }
  flush()
  return out
}

export type TurnBlock =
  | { kind: 'card'; cardId: string; nodes: readonly ActivityNode[] }
  | { kind: 'entry'; entry: TurnEntry }

export const groupActivityCards = (nodes: readonly ActivityNode[]): TurnBlock[] => {
  const out: TurnBlock[] = []
  let card: ActivityNode[] = []

  const flush = () => {
    const first = card[0]
    if (first !== undefined) {
      const key = first.kind === 'run' ? first.runId : first.entry.item.item_id
      out.push({ cardId: `${key}.card`, kind: 'card', nodes: card })
    }
    card = []
  }

  for (const node of nodes) {
    if (node.kind === 'run' || node.entry.item.type === 'tool_call') {
      card.push(node)
    } else {
      flush()
      out.push({ entry: node.entry, kind: 'entry' })
    }
  }
  flush()
  return out
}

export const failedTools = (items: readonly TurnEntry[]): TurnEntry[] =>
  items.filter(({ item }) => item.type === 'tool_call' && toolOutcome(item) === 'error')

const bucketKey = (call: ToolCall): string => {
  const { label, operation } = toolCard(call.display, call.view)
  if (operation !== undefined) return `op:${operation}`
  return label === FALLBACK_LABEL ? 'other' : `summary:${label}`
}

const FALLBACK_LABEL = toolCard(undefined).label

const doneClause = (key: string, count: number, live: boolean): string => {
  const prefix = live ? '已' : ''
  if (key.startsWith('op:')) {
    const operation = key.slice(3) as keyof typeof OPERATION_LABELS
    return `${prefix}${OPERATION_LABELS[operation](count)}`
  }
  if (key === 'other') return `${prefix}执行 ${count} 次操作`
  return `${prefix}${key.slice(8)} ×${count}`
}

const OPERATION_LABELS = {
  read: (n: number) => `读取 ${n} 个文件`,
  write: (n: number) => `写入 ${n} 个文件`,
  edit: (n: number) => `编辑 ${n} 处`,
  glob: (n: number) => `浏览 ${n} 个目录`,
  grep: (n: number) => `搜索 ${n} 次`,
} as const

const doingClause = (item: Item): string => {
  if (item.type === 'reasoning') return '思考中…'
  if (item.type !== 'tool_call') return ''
  const { detail, label, operation } = toolCard(item.display, item.view)
  const subject = detail === undefined ? '' : ` ${detail}`
  if (operation === undefined) return `正在${label}${subject}`
  return `${DOING_VERB[operation]}${subject}`
}

const DOING_VERB = {
  read: '正在读取',
  write: '正在写入',
  edit: '正在编辑',
  glob: '正在浏览',
  grep: '正在搜索',
} as const

const aggregate = (calls: readonly ToolCall[], live: boolean): SummaryClause[] => {
  const counts = new Map<string, number>()
  for (const call of calls) {
    if (toolOutcome(call) !== 'done') continue
    const key = bucketKey(call)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts].map(([key, count]) => ({ text: doneClause(key, count, live) }))
}

export const summarizeDone = (
  items: readonly TurnEntry[],
  durationMs: number | undefined,
): SummaryClause[] => {
  const calls = items.flatMap(({ item }) => (item.type === 'tool_call' ? [item] : []))
  const clauses = aggregate(calls, false)
  const duration = durationMs === undefined ? null : formatElapsed(durationMs)
  if (duration !== null) clauses.push({ pinned: true, text: duration, tone: 'faint' })
  return clauses
}

export const summarizeRunning = (
  items: readonly TurnEntry[],
  liveItemId: string | undefined,
  elapsedMs: number | undefined,
): SummaryClause[] => {
  const current =
    items.find(({ item }) => item.item_id === liveItemId) ??
    items.find(({ item }) => item.type === 'tool_call' && item.status === 'running') ??
    items.at(-1)
  const done = items.flatMap(({ item }) =>
    item.type === 'tool_call' && item.item_id !== current?.item.item_id && item.status !== 'running'
      ? [item]
      : [],
  )
  const clauses: SummaryClause[] = []
  if (current !== undefined) {
    const text = doingClause(current.item)
    if (text !== '') clauses.push({ text })
  }
  clauses.push(...aggregate(done, true).map((clause) => ({ ...clause, tone: 'faint' as const })))
  const elapsed = elapsedMs === undefined ? null : formatElapsed(elapsedMs)
  if (elapsed !== null) clauses.push({ pinned: true, text: elapsed, tone: 'faint' })
  return clauses
}

export const runHistoryMs = (items: readonly TurnEntry[]): number | undefined => {
  let start: number | undefined
  let end: number | undefined
  for (const { step } of items) {
    if (step?.started_at !== undefined) {
      const at = Date.parse(step.started_at)
      if (!Number.isNaN(at)) start = start === undefined ? at : Math.min(start, at)
    }
    if (step?.ended_at !== undefined) {
      const at = Date.parse(step.ended_at)
      if (!Number.isNaN(at)) end = end === undefined ? at : Math.max(end, at)
    }
  }
  if (start === undefined || end === undefined || end < start) return undefined
  return end - start
}
