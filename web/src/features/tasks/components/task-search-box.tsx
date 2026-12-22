import { useRef } from 'react'
import { useSearchDraft } from '@/shared/lib/search-debounce'
import { IconButton } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'

/** 搜编号、款号或 CT：停止输入片刻后才生效，外部改值（换页签清空）时跟着变。 */
export function TaskSearchBox({
  value,
  onSearch,
}: {
  value: string
  onSearch: (q: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useSearchDraft(value, onSearch)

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
