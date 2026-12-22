import { useSyncExternalStore } from 'react'
import { z } from 'zod'
import { THUMB_SIZE } from './library-layout'

const STORAGE_KEY = 'cue.library.thumb-size'
const sizeSchema = z.coerce.number().int().min(THUMB_SIZE.min).max(THUMB_SIZE.max)

const read = (): number => {
  try {
    const stored = sizeSchema.safeParse(window.localStorage.getItem(STORAGE_KEY) ?? undefined)
    return stored.success ? stored.data : THUMB_SIZE.default
  } catch {
    return THUMB_SIZE.default
  }
}

let size: number | null = null
const listeners = new Set<() => void>()

const current = (): number => (size ??= read())

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const setThumbSize = (next: number): void => {
  size = next
  try {
    window.localStorage.setItem(STORAGE_KEY, String(next))
  } catch {
    // 忽略浏览器禁用或写满 Web Storage 时抛出的异常。
  }
  for (const listener of listeners) listener()
}

/** 资料库各页共用的缩略图大小，跨页签、跨刷新保留。 */
export const useThumbSize = () => [useSyncExternalStore(subscribe, current), setThumbSize] as const
