import { CardShell } from '../shared/card-frame'
import { numbersIn } from '../shared/tool-args'
import { type CardSource, useCard } from '../shared/use-card'
import { type DraftsView, draftsViewSchema } from '../shared/views'
import { DraftsBoard } from './drafts-board'
import { ENTRY_TITLES, cursorOf, entryOf } from './entry'

// 重新读取时入口不变：新建入口按结果里的编号，核对入口按入参的编号，列表入口按入参的游标（不按结果里的编号）
const SOURCE: CardSource<DraftsView> = {
  name: 'video-tasks-drafts',
  schema: draftsViewSchema,
  viewArgs: (structured, input) => {
    const entry = entryOf(input)
    if (entry === 'list') {
      const cursor = cursorOf(input)
      return cursor === null ? {} : { cursor }
    }
    const numbers = numbersIn(entry === 'create' ? structured : input)
    return numbers === undefined ? {} : { numbers }
  },
  viewTool: 'app_get_video_task_drafts_view',
}

/**
 * 需求草稿卡：新建后待提交、按编号核对、列出我的草稿三种入口；行内展开、原位修改与删除，勾选后整批提交。
 */
export function DraftsCard() {
  const card = useCard(SOURCE)
  const entry = entryOf(card.input)
  return (
    <CardShell card={card} title={ENTRY_TITLES[entry]}>
      {(view) => (
        <DraftsBoard
          entry={entry}
          initial={
            entry === 'list'
              ? { cursor: cursorOf(card.input), query: null, view }
              : { cursor: null, query: view.drafts.map((draft) => draft.number), view }
          }
        />
      )}
    </CardShell>
  )
}
