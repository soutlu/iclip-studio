import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { IconButton } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'

const SEARCH_DEBOUNCE_MS = 300

/** 搜编号、款号或 CT：停止输入片刻后才生效，外部改值（换页签清空）时跟着变。 */
export function TaskSearchBox({
  value,
  onSearch,
}: {
  value: string
  onSearch: (q: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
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

  return (
    <Input
      aria-label="搜索需求单"
      leadingIcon="search"
      onChange={(event) => setDraft(event.target.value)}
      placeholder="搜索编号、款号、CT"
      ref={inputRef}
      trailingAction={
        draft === '' ? undefined : (
          <IconButton
            label="清空搜索"
            name="close"
            onClick={() => {
              setDraft('')
              onSearch('')
              inputRef.current?.focus()
            }}
            size="xs"
          />
        )
      }
      value={draft}
      // 和旁边的筛选、排序同高
      wrapperClassName="h-(--control-height-sm) w-full rounded-sm"
    />
  )
}
