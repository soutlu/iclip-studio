import { useEffect, useState } from 'react'
import { copyText } from '@/shared/lib/clipboard'

const SHOWN_MS = 1400

/** 复制文字。卡片里没有提示条，成功和失败都由 `state` 写在按钮上，过一会儿回到 null。 */
export function useCopyState() {
  const [result, setResult] = useState<{ state: 'copied' | 'failed' } | null>(null)

  useEffect(() => {
    if (result === null) return
    const timer = setTimeout(() => setResult(null), SHOWN_MS)
    return () => clearTimeout(timer)
  }, [result])

  const copy = async (text: string) => {
    try {
      await copyText(text)
      setResult({ state: 'copied' })
    } catch {
      setResult({ state: 'failed' })
    }
  }

  return { copy, state: result?.state ?? null }
}
