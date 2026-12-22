import type { Turn } from '@soutlu/cue-sdk'
import { useState } from 'react'
import type { BackgroundTasks } from './turn-items'

const backgroundTasksOf = (turns: readonly Turn[]): BackgroundTasks =>
  new Map(
    turns.flatMap((turn) =>
      turn.items.flatMap((item) =>
        item.type === 'tool_call' && item.background !== undefined
          ? [[item.tool_call_id, item.background] as const]
          : [],
      ),
    ),
  )

const sameTasks = (a: BackgroundTasks, b: BackgroundTasks): boolean =>
  a.size === b.size && [...a].every(([callId, task]) => b.get(callId) === task)

export function useBackgroundTasks(turns: readonly Turn[]): BackgroundTasks {
  const [cache, setCache] = useState(() => ({ turns, value: backgroundTasksOf(turns) }))
  if (cache.turns === turns) return cache.value
  const next = backgroundTasksOf(turns)
  const value = sameTasks(cache.value, next) ? cache.value : next
  setCache({ turns, value })
  return value
}
