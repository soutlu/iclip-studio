import { useRef, useState } from 'react'

type SerialSaveOptions<K, V> = {
  /** 把 `key` 这一项整份存到服务器。 */
  save: (key: K, value: V) => Promise<unknown>
  onError: (cause: unknown) => void
}

/**
 * 改了就存：同一项同时只有一次请求在路上，期间又改过的等它回来后只存最新的一份。`pending` 是还没存完、界面上
 * 先显示的内容；存失败时丢掉它，界面回到服务器上的内容。
 */
export function useSerialSave<K, V>({ onError, save }: SerialSaveOptions<K, V>) {
  const [pending, setPending] = useState<ReadonlyMap<K, V>>(() => new Map())
  const latestRef = useRef(new Map<K, V>())
  const runningRef = useRef(new Set<K>())

  const settle = (key: K) => {
    latestRef.current.delete(key)
    setPending((prev) => {
      const next = new Map(prev)
      next.delete(key)
      return next
    })
  }
  const run = async (key: K) => {
    runningRef.current.add(key)
    try {
      for (;;) {
        const value = latestRef.current.get(key)
        if (value === undefined) return
        await save(key, value)
        if (latestRef.current.get(key) === value) settle(key)
      }
    } catch (cause) {
      settle(key)
      onError(cause)
    } finally {
      runningRef.current.delete(key)
    }
  }

  return {
    pending,
    /** 还没存完的最新一份，事件里用；没有为 undefined。 */
    latest: (key: K): V | undefined => latestRef.current.get(key),
    change: (key: K, value: V) => {
      latestRef.current.set(key, value)
      setPending((prev) => new Map(prev).set(key, value))
      if (!runningRef.current.has(key)) void run(key)
    },
  }
}
