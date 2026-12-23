import type { ReactNode } from 'react'
import { TabsList, TabsTrigger } from '@/shared/ui/tabs'
import { LIBRARY_TABS } from '../library-tabs'
import { LibrarySearch, type LibrarySearchProps } from './library-search'

type LibraryPageHeaderProps = {
  search: LibrarySearchProps
  action?: ReactNode
  /** 当前页的条数，写在选中的库名旁边；还没取到时不给。 */
  total?: number | undefined
  /** 条数是不是筛选后的。 */
  filtered?: boolean
}

/** 资料库页头：库名就是标题，也是切换；必须放在 `TabsRoot` 里。 */
export function LibraryPageHeader({
  search,
  action,
  total,
  filtered = false,
}: LibraryPageHeaderProps) {
  return (
    <header className="library-head-row">
      <h1 className="sr-only">资料库</h1>
      <TabsList aria-label="资料库内容" className="library-tabs" variant="heading">
        {LIBRARY_TABS.map((tab) => (
          <TabsTrigger
            key={tab.value}
            trailing={
              total === undefined ? null : (
                <span aria-hidden className="library-tab-count">
                  {total}
                </span>
              )
            }
            value={tab.value}
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {total === undefined ? null : (
        <p className="sr-only" role="status">
          {filtered ? '找到' : '共'} {total} 条
        </p>
      )}
      <div className="library-head-tools">
        {/* 换了搜索对象就重来，框里没提交的字不带过去 */}
        <LibrarySearch key={search.label} {...search} />
        {action}
      </div>
    </header>
  )
}
