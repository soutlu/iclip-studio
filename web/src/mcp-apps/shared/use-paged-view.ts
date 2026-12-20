import { useRef, useState } from 'react'
import type { ToolOutcome } from './tool-calls'

/** 视图给的分页位置：本页之前的条数、上一页与下一页的游标（需求单列表视图与草稿视图同一套）。 */
type Positioned = { offset: number; previous_cursor: string | null; next_cursor: string | null }

/** 卡片上正在看的一页：查询条件、取本页用的游标（第一页为 null）与这一页的视图。 */
export type ShownPage<Q, V> = { query: Q; cursor: string | null; view: V }

/** 读一页的结果：换上了（那一页）、失败了（那句话）、被后来的读取取代了。 */
type PageLoad<Q, V> =
  | { kind: 'done'; page: ShownPage<Q, V> }
  | { kind: 'failed'; message: string }
  | { kind: 'superseded' }

type PagedViewOptions<Q, V> = {
  initial: ShownPage<Q, V>
  /** 按查询条件与游标取一页。 */
  fetchPage: (query: Q, cursor: string | null) => Promise<ToolOutcome<V>>
  /** 一页里的条数，用来判断本页空了没有。 */
  sizeOf: (view: V) => number
}

/**
 * 卡片上翻页的状态（查询卡与草稿卡共用）：范围与前后页都照视图给的位置，卡片不自己记走过的页。
 *
 * - `load` 用游标取一页；它空了而前面还有（`offset` 大于 0）时退回上一页，直到有内容或回到第一页。成功后查询条件、
 *   游标与视图一起换上；失败时都保持原样；连着读取时只认最后一次，被取代的什么都不换。
 * - `reload` 按卡片上最后一次换上的页重新读取（处理完单子之后用，不按触发时那一刻的旧页）。
 * - `patch` 在本地改正在看的这一页（如按编号补上刚取到的几张），不发请求。
 */
export function usePagedView<Q, V extends Positioned>({
  fetchPage,
  initial,
  sizeOf,
}: PagedViewOptions<Q, V>) {
  const [page, setPage] = useState(initial)
  const pageRef = useRef(initial)
  const [loading, setLoading] = useState(false)
  const latestRef = useRef(0)

  const show = (next: ShownPage<Q, V>) => {
    pageRef.current = next
    setPage(next)
  }

  const load = async (query: Q, cursor: string | null): Promise<PageLoad<Q, V>> => {
    const request = ++latestRef.current
    setLoading(true)
    let used = cursor
    let result = await fetchPage(query, used)
    while (result.ok && sizeOf(result.data) === 0 && result.data.offset > 0) {
      if (request !== latestRef.current) return { kind: 'superseded' }
      used = result.data.previous_cursor
      result = await fetchPage(query, used)
    }
    if (request !== latestRef.current) return { kind: 'superseded' }
    setLoading(false)
    if (!result.ok) return { kind: 'failed', message: result.message }
    const shown = { cursor: used, query, view: result.data }
    show(shown)
    return { kind: 'done', page: shown }
  }

  return {
    page,
    loading,
    load,
    reload: () => load(pageRef.current.query, pageRef.current.cursor),
    patch: (update: (current: ShownPage<Q, V>) => ShownPage<Q, V>) => show(update(pageRef.current)),
  }
}
