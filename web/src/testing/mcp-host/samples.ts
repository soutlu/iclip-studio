import drafts from '../../../../contract/mcp-views/drafts.json'
import style from '../../../../contract/mcp-views/style.json'
import taskDetail from '../../../../contract/mcp-views/task-detail.json'
import taskList from '../../../../contract/mcp-views/task-list.json'
import type { CardName, HostScenario, ToolResultJson } from './scenario'

// 假宿主的样例应答，全部取自 contract/mcp-views（后端真实构建函数产出的样例）。视图的生成时间换成此刻，
// 让卡片当作新鲜视图直接用。

const now = () => new Date().toISOString()

const json = (data: Record<string, unknown>, meta?: Record<string, unknown>): ToolResultJson => ({
  content: [{ text: JSON.stringify(data), type: 'text' }],
  structuredContent: data,
  ...(meta === undefined ? {} : { _meta: meta }),
})

const given = (cursor: unknown) => cursor !== undefined && cursor !== null

const FIRST_DRAFTS = drafts.drafts.filter((draft) => draft.status === 'draft')

// 按编号查询不分页；带游标续查的是第二页，也是最后一页，之前是第一页的那几张。两种情况都没有下一页游标
const draftsView = (numbers?: unknown, cursor?: unknown) => ({
  ...drafts,
  drafts: Array.isArray(numbers)
    ? drafts.drafts.filter((draft) => numbers.includes(draft.number))
    : FIRST_DRAFTS,
  generated_at: now(),
  next_cursor: Array.isArray(numbers) || given(cursor) ? null : drafts.next_cursor,
  offset: !Array.isArray(numbers) && given(cursor) ? FIRST_DRAFTS.length : 0,
  previous_cursor: null,
})

const STATUS_GROUPS: Record<string, string[]> = {
  accepted: ['accepted'],
  delivered: ['delivered'],
  producing: ['producing'],
  submitted: ['submitted'],
  withdrawn: ['withdrawn'],
}

// 带游标续查的是第二页，也是最后一页，之前是第一页的那几张
const listView = (status: unknown, cursor: unknown) => {
  const group = typeof status === 'string' ? STATUS_GROUPS[status] : undefined
  const tasks = taskList.tasks.filter((task) => group === undefined || group.includes(task.status))
  return {
    ...taskList,
    generated_at: now(),
    next_cursor: given(cursor) ? null : taskList.next_cursor,
    offset: given(cursor) ? tasks.length : 0,
    previous_cursor: null,
    tasks,
  }
}

const head = (number: unknown, stage: string, label: string, status = stage) => ({
  number,
  stage,
  stage_label: label,
  status,
})

/** 卡片可调的九个工具的样例应答。 */
export const sampleResponse = (name: string, args: Record<string, unknown>): ToolResultJson => {
  switch (name) {
    case 'app_get_video_task_drafts_view': {
      const view = draftsView(args['numbers'], args['cursor'])
      return json(view)
    }
    case 'app_list_video_tasks_view':
      return json(listView(args['status'], args['cursor']))
    case 'app_get_video_task_view':
      return json({ ...taskDetail, generated_at: now(), number: args['number'] })
    case 'lookup_video_task_style': {
      const styleNo = String(args['style_no']).trim().toUpperCase()
      const view = { ...style, style_no: styleNo }
      return json({ ...view, colors: view.colors.map((color) => color.color) }, { view: view })
    }
    case 'update_video_task_draft':
      return json(head(args['number'], 'draft', '草稿'))
    case 'delete_video_task_draft':
      return json({ deleted: true, number: args['number'] })
    case 'submit_video_task_drafts': {
      const numbers = Array.isArray(args['numbers']) ? args['numbers'] : []
      return json({
        tasks: numbers.map((number) => ({
          ...head(number, 'submitted', '待认领'),
          title: `20261215_DREAM PAIRS_A1001_TikTok_${String(number)}_US`,
        })),
      })
    }
    case 'accept_video_task':
      return json({
        ...head(args['number'], 'accepted', '已验收'),
        outcome: 'accepted',
        version: args['expected_version'],
      })
    case 'request_video_task_changes':
      return json({
        ...head(args['number'], 'changes_requested', '待修改', 'producing'),
        outcome: 'changes_requested',
        version: args['expected_version'],
      })
    default:
      throw new Error(`没有 ${name} 的样例应答`)
  }
}

type CardOpening = Pick<HostScenario, 'toolInput' | 'toolResult'>

/** 各卡片默认的出卡调用：参数与带 `_meta.view` 的结果。 */
export const sampleOpening = (card: CardName): CardOpening => {
  switch (card) {
    case 'drafts': {
      // 按编号查看：样例里两张草稿和一张已提交的单
      const numbers = drafts.drafts.map((draft) => draft.number)
      const view = draftsView(numbers)
      const shown = view.drafts.map(({ number, products, stage, stage_label, status }) => ({
        number,
        products,
        stage,
        stage_label,
        status,
      }))
      return {
        toolInput: { numbers },
        toolResult: json({ drafts: shown, next_cursor: view.next_cursor }, { view }),
      }
    }
    case 'task-list': {
      const view = listView('all', undefined)
      const { account, next_cursor, tasks } = view
      return {
        toolInput: { status: 'all' },
        toolResult: json({ account, next_cursor, tasks }, { view }),
      }
    }
    case 'task-review': {
      const view = { ...taskDetail, generated_at: now() }
      return {
        toolInput: { number: view.number },
        toolResult: json({ number: view.number }, { view }),
      }
    }
  }
}
