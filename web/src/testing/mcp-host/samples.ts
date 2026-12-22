import drafts from '../../../../contract/mcp-views/drafts.json'
import style from '../../../../contract/mcp-views/style.json'
import taskDetail from '../../../../contract/mcp-views/task-detail.json'
import taskList from '../../../../contract/mcp-views/task-list.json'
import type { CardName, DraftsEntry, HostScenario, ToolResultJson } from './scenario'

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
}

// 搜索取后端规则里行上看得到的两项：编号完全一致，或任一款的款号包含该词，不分大小写；全是空白等于不搜索
const matches = (task: (typeof taskList.tasks)[number], query: unknown) => {
  const term = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (term === '') return true
  if (/^\d{1,18}$/.test(term) && Number(term) === task.number) return true
  return task.style_nos.some((styleNo) => styleNo.toLowerCase().includes(term))
}

// 带游标续查的是第二页，也是最后一页，之前是第一页的那几张
const listView = (status: unknown, cursor: unknown, query?: unknown) => {
  const group = typeof status === 'string' ? STATUS_GROUPS[status] : undefined
  const tasks = taskList.tasks.filter(
    (task) => (group === undefined || group.includes(task.status)) && matches(task, query),
  )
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

/** 卡片可调的各个工具的样例应答。 */
export const sampleResponse = (name: string, args: Record<string, unknown>): ToolResultJson => {
  switch (name) {
    case 'app_get_video_task_drafts_view': {
      const view = draftsView(args['numbers'], args['cursor'])
      return json(view)
    }
    case 'app_list_video_tasks_view':
      return json(listView(args['status'], args['cursor'], args['query']))
    case 'app_get_video_task_view':
      return json({ ...taskDetail, generated_at: now(), number: args['number'] })
    case 'lookup_video_task_style': {
      const styleNo = String(args['style_no']).trim().toUpperCase()
      const view = { ...style, style_no: styleNo }
      return json({ ...view, colors: view.colors.map((color) => color.color) }, { view: view })
    }
    case 'update_video_task_draft':
      return json(head(args['number'], 'draft', '草稿'))
    case 'withdraw_video_tasks': {
      const numbers = Array.isArray(args['numbers']) ? args['numbers'] : []
      return json({ drafts: numbers.map((number) => head(number, 'draft', '草稿')) })
    }
    case 'delete_video_tasks':
      return json({ deleted: true, numbers: args['numbers'] })
    case 'submit_video_task_drafts': {
      const numbers = Array.isArray(args['numbers']) ? args['numbers'] : []
      return json({
        tasks: numbers.map((number) => ({
          ...head(number, 'submitted', '待认领'),
          style_nos: ['A1001'],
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

type SampleDraft = (typeof drafts.drafts)[number]

// 出卡工具给模型的结果里，每张草稿的编号、状态与各款商品（不带图）
const createdOf = ({ number, products, stage, stage_label, status }: SampleDraft) => ({
  number,
  products: products.map(({ brand, color, ct, style_no }) => ({ brand, color, ct, style_no })),
  stage,
  stage_label,
  status,
})

const referenceUrlsOf = (draft: SampleDraft) =>
  draft.references.map((reference) => reference.source_url ?? reference.url)

/** `create_video_task_drafts` 入参里的一张草稿。 */
const draftInputOf = (draft: SampleDraft) => ({
  business_line: draft.business_line,
  country: draft.country,
  deadline: draft.deadline,
  delivery_type: draft.delivery_type,
  description: draft.description,
  duration_seconds: draft.duration_seconds,
  platform: draft.platform,
  production_method: draft.production_method,
  products: draft.products.map(({ color, style_no }) => ({ color, style_no })),
  reference_urls: referenceUrlsOf(draft),
})

/** `get_video_task_drafts` 结果里的一张。 */
const draftOutOf = (draft: SampleDraft) => ({
  ...createdOf(draft),
  business_line: draft.business_line,
  country: draft.country,
  created_at: draft.created_at,
  deadline: draft.deadline,
  delivery_type: draft.delivery_type,
  description: draft.description,
  duration_seconds: draft.duration_seconds,
  platform: draft.platform,
  production_method: draft.production_method,
  reference_urls: referenceUrlsOf(draft),
  title: draft.title,
})

/**
 * 草稿卡三种入口的出卡调用：新建样例里的两张草稿；按编号核对两张草稿和一张已提交的单；不带参数列出第一页
 * （有下一页）。
 */
const draftsOpening = (entry: DraftsEntry): CardOpening => {
  switch (entry) {
    case 'create': {
      const view = draftsView(FIRST_DRAFTS.map((draft) => draft.number))
      return {
        toolInput: { drafts: view.drafts.map(draftInputOf) },
        toolResult: json({ drafts: view.drafts.map(createdOf) }, { view }),
      }
    }
    case 'check': {
      const numbers = drafts.drafts.map((draft) => draft.number)
      const view = draftsView(numbers)
      return {
        toolInput: { numbers },
        toolResult: json(
          { drafts: view.drafts.map(draftOutOf), next_cursor: view.next_cursor },
          { view },
        ),
      }
    }
    case 'list': {
      const view = draftsView()
      return {
        toolInput: {},
        toolResult: json(
          { drafts: view.drafts.map(draftOutOf), next_cursor: view.next_cursor },
          { view },
        ),
      }
    }
  }
}

/** 各卡片默认的出卡调用：参数与带 `_meta.view` 的结果；草稿卡按入口取。 */
export const sampleOpening = (card: CardName, entry: DraftsEntry): CardOpening => {
  switch (card) {
    case 'drafts':
      return draftsOpening(entry)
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
