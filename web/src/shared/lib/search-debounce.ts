import { useEffect, useEffectEvent, useState } from 'react'

const SEARCH_DEBOUNCE_MS = 300

/** 搜索框里的字去掉首尾空格、停止输入片刻后的值，拿它去查。 */
export const useDebouncedSearch = (text: string): string => {
  const [settled, setSettled] = useState(text.trim())
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [text])
  return settled
}

/**
 * 搜索词存在外面（如地址栏）的搜索框：返回框里的字和改字的函数。停止输入片刻后以去掉首尾空格的字调
 * `onSearch`；外部改 `value` 时框里跟着变。
 */
export const useSearchDraft = (
  value: string,
  onSearch: (q: string) => void,
): [string, (draft: string) => void] => {
  const [draft, setDraft] = useState(value)
  const [applied, setApplied] = useState(value)
  if (value !== applied) {
    setApplied(value)
    setDraft(value)
  }

  const search = useEffectEvent((q: string) => onSearch(q))
  useEffect(() => {
    if (draft.trim() === applied.trim()) return
    const timer = setTimeout(() => search(draft.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [draft, applied])

  return [draft, setDraft]
}
