import type { ReactNode } from 'react'
import { errorMessageOf } from '@/shared/api/client'
import { ListError, NextPageFooter } from '@/shared/ui/list-state'
import { LibraryGrid, LibraryGridSkeleton } from './library-grid'

type SingleQuery = {
  error: unknown
  isError: boolean
  isPending: boolean
  refetch: () => Promise<unknown>
}

type PagedQuery = SingleQuery & {
  dataUpdatedAt: number
  hasNextPage: boolean
  isFetching: boolean
  isFetchingNextPage: boolean
  isFetchNextPageError: boolean
  fetchNextPage: (options?: { cancelRefetch: boolean }) => Promise<unknown>
}

/** 列表的数据来源：一次取完的查询，或带下一页的分页查询。 */
export type LibraryListQuery = SingleQuery | PagedQuery

type LibraryListProps<T> = {
  query: LibraryListQuery
  getScrollElement: () => HTMLElement | null
  skeletonLabel: string
  errorMessage: string
  pending?: boolean
  blocker?: ReactNode
  empty: ReactNode
  items: readonly T[]
  keyOf: (item: T) => string
  estimateHeight: (item: T, columnWidth: number) => number
  renderItem: (item: T, columnWidth: number) => ReactNode
  shown: number
  total: number | undefined
}

export function LibraryList<T>({
  query,
  getScrollElement,
  skeletonLabel,
  errorMessage,
  pending = false,
  blocker,
  empty,
  items,
  keyOf,
  estimateHeight,
  renderItem,
  shown,
  total,
}: LibraryListProps<T>) {
  const paged = 'fetchNextPage' in query ? query : null
  const listError = query.isError && paged?.isFetchNextPageError !== true
  return (
    <>
      {query.isPending || (pending && !listError) ? (
        <LibraryGridSkeleton label={skeletonLabel} />
      ) : listError ? (
        <ListError
          message={errorMessageOf(query.error, errorMessage)}
          onRetry={() => void query.refetch()}
        />
      ) : blocker !== undefined ? (
        blocker
      ) : items.length === 0 ? (
        empty
      ) : (
        <LibraryGrid
          estimateHeight={estimateHeight}
          getScrollElement={getScrollElement}
          items={items}
          keyOf={keyOf}
          renderItem={renderItem}
        />
      )}

      {paged?.hasNextPage ? (
        paged.isFetchNextPageError && !paged.isFetchingNextPage ? (
          <ListError
            message={errorMessageOf(paged.error, errorMessage)}
            onRetry={() => void paged.fetchNextPage()}
          />
        ) : (
          <NextPageFooter
            getScrollElement={getScrollElement}
            query={paged}
            shown={shown}
            total={total}
          />
        )
      ) : null}
    </>
  )
}
