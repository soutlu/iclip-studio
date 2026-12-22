import type { Item, Step, ToolCall, Turn } from '@soutlu/cue-sdk'
import type { IconName } from '@/shared/icons'
import { promptText } from '../conversations.api'
import { toolCard, toolOutcome, type ToolOutcome } from './tool-display'
import { openerOf } from './turn-items'

export type RunCall = {
  id: string
  icon: IconName
  label: string
  detail?: string
  outcome: ToolOutcome
}

type RunState = 'running' | 'failed' | 'ended'

export type RunStep = {
  id: string
  icon: IconName
  label: string
  calls: readonly RunCall[]
  state: RunState
  durationMs?: number
}

export type RunTurn = {
  turnId: string
  prompt: string
  state: RunState
  durationMs?: number
  steps: readonly RunStep[]
}

const stateOf = (outcome: Step['outcome']): RunState =>
  outcome === undefined ? 'running' : outcome === 'failed' ? 'failed' : 'ended'

const spanMs = (startedAt: string | undefined, endedAt: string | undefined) => {
  if (startedAt === undefined || endedAt === undefined) return undefined
  const span = Date.parse(endedAt) - Date.parse(startedAt)
  return Number.isNaN(span) || span < 0 ? undefined : span
}

const withDuration = <T extends object>(value: T, durationMs: number | undefined) =>
  durationMs === undefined ? value : { ...value, durationMs }

const runCall = (call: ToolCall): RunCall => {
  const { detail, icon, label } = toolCard(call.display, call.view)
  return {
    icon,
    id: call.tool_call_id,
    label,
    outcome: toolOutcome(call),
    ...(detail === undefined ? {} : { detail }),
  }
}

const runStep = (step: Step, items: readonly Item[]): RunStep | undefined => {
  const calls = items.filter((item) => item.type === 'tool_call').map(runCall)
  const says = (type: 'assistant_message' | 'reasoning') =>
    items.some((item) => item.type === type && item.text.trim() !== '')
  const [first] = calls
  const head =
    first !== undefined
      ? {
          icon: first.icon,
          label: calls.length === 1 ? first.label : `${first.label} 等 ${calls.length} 项`,
        }
      : says('assistant_message')
        ? { icon: 'message' as const, label: '回复' }
        : says('reasoning')
          ? { icon: 'thinking' as const, label: '思考' }
          : undefined
  if (head === undefined) return undefined
  return withDuration(
    { ...head, calls, id: String(step.index), state: stateOf(step.outcome) },
    spanMs(step.started_at, step.ended_at),
  )
}

export const runTurns = (turns: readonly Turn[]): RunTurn[] =>
  turns.map((turn) =>
    withDuration(
      {
        prompt: promptText(openerOf(turn)?.content ?? []),
        state: stateOf(turn.outcome),
        steps: turn.steps.flatMap(
          (step) =>
            runStep(
              step,
              turn.items.filter((item) => item.step_index === step.index),
            ) ?? [],
        ),
        turnId: turn.turn_id,
      },
      spanMs(turn.started_at, turn.ended_at),
    ),
  )
