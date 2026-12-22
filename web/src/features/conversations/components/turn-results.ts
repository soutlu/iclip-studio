import type { Item } from '@soutlu/cue-sdk'
import { toolCard } from './tool-display'

export type TurnResult = {
  path: string
  operation: 'write' | 'edit'
}

export const turnResults = (items: readonly Item[]): TurnResult[] => {
  const results = new Map<string, TurnResult>()
  for (const item of items) {
    if (item.type !== 'tool_call' || item.outcome !== 'completed') continue
    const { file, operation } = toolCard(item.display, item.view)
    if (file === undefined || (operation !== 'write' && operation !== 'edit')) continue
    const existing = results.get(file)
    if (existing === undefined) results.set(file, { operation, path: file })
    else existing.operation = operation
  }
  return [...results.values()]
}
