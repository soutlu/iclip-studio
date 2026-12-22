import type { Task } from './tasks.api'

/** 需求单名称拆成两行：`lead` 是「日期_品牌」，第二行是加粗的 `main`（款号）接 `rest`（平台、编号、国家各一段）。 */
export type TaskNameLines = { lead: string; main: string; rest: readonly string[] }

/**
 * 列表上的需求单名称。标题按 `日期_品牌_款号_平台_编号_国家` 在第一款的款号处断开；草稿还没有标题，按同样的
 * 次序用已填的内容拼出来，没有日期。认不出款号时整个标题放在 `main`，连款号都没填时写 `#编号`。
 */
export const taskNameLinesOf = (
  task: Pick<Task, 'country' | 'number' | 'platform' | 'products' | 'title'>,
): TaskNameLines => {
  const [first] = task.products
  const styleNo = first?.styleNo ?? ''
  if (styleNo === '') return { lead: '', main: task.title ?? `#${task.number}`, rest: [] }
  const parts =
    task.title === null
      ? [first?.brand?.name, styleNo, task.platform, String(task.number), task.country].filter(
          (part): part is string => part != null && part !== '',
        )
      : task.title.split('_')
  const at = parts.indexOf(styleNo)
  if (at < 0) return { lead: '', main: parts.join('_'), rest: [] }
  return { lead: parts.slice(0, at).join('_'), main: styleNo, rest: parts.slice(at + 1) }
}
