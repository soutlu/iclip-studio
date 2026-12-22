import { useRef } from 'react'
import { IconButton } from '@/shared/ui/button'
import { Input } from '@/shared/ui/field'
import { TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { ROLE_FILTERS } from '../roles'

type UsersToolbarProps = {
  query: string
  onQueryChange: (query: string) => void
}

/** 成员工具栏：左侧为角色筛选分段控件（受外层 `TabsRoot` 控制），右侧搜索框自适应剩余宽度，空间不足时折行排列。 */
export function UsersToolbar({ onQueryChange, query }: UsersToolbarProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2.5">
      <TabsList aria-label="按角色筛选" variant="segmented">
        {ROLE_FILTERS.map((filter) => (
          <TabsTrigger key={filter.value} value={filter.value}>
            {filter.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <SearchField onChange={onQueryChange} value={query} />
    </div>
  )
}

function SearchField({ onChange, value }: { onChange: (value: string) => void; value: string }) {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <Input
      aria-label="搜索用户"
      // 隐藏浏览器自带的清除按钮，用右侧的
      className="[&::-webkit-search-cancel-button]:appearance-none"
      leadingIcon="search"
      onChange={(event) => onChange(event.currentTarget.value)}
      placeholder="搜索姓名、用户名、邮箱或部门"
      ref={inputRef}
      trailingAction={
        value ? (
          <IconButton
            label="清除搜索"
            name="close"
            onClick={() => {
              onChange('')
              inputRef.current?.focus()
            }}
            size="xs"
          />
        ) : null
      }
      type="search"
      value={value}
      wrapperClassName="min-w-50 flex-1"
    />
  )
}
