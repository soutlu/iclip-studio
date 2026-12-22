import type { App } from '@modelcontextprotocol/ext-apps'
import { z } from 'zod'

/** 卡片能调用的工具；出卡工具只给模型调用，卡片刷新走对应的视图工具。 */
type CardTool =
  | 'app_get_video_task_drafts_view'
  | 'app_list_video_tasks_view'
  | 'app_get_video_task_view'
  | 'lookup_video_task_style'
  | 'update_video_task_draft'
  | 'withdraw_video_tasks'
  | 'delete_video_tasks'
  | 'submit_video_task_drafts'
  | 'accept_video_task'
  | 'request_video_task_changes'

type CallResult = Awaited<ReturnType<App['callServerTool']>>

// 整批被拒时后端在 `_meta.error.problems` 里逐张列出问题（见 calls.py 的 _failure）；卡片只调按编号的整批工具
const problemsSchema = z.array(z.object({ number: z.int(), code: z.string(), message: z.string() }))

/** 整批被拒时其中一张的问题：编号、错误码与后端给的那句话。 */
export type BatchProblem = z.infer<typeof problemsSchema>[number]

/**
 * 调用的结果。失败时 `refused` 为真表示服务给了报错结果（业务报错、校验失败），写操作没有生效；为假表示调用本身
 * 出错或成功结果无法识别，写操作是否生效不明。`problems` 是整批被拒时逐张的问题，没有时为 null。
 */
export type ToolOutcome<T> =
  | { ok: true; data: T; meta: Record<string, unknown> | undefined }
  | { ok: false; message: string; refused: boolean; problems: readonly BatchProblem[] | null }

const UNREACHABLE = '暂时无法连接服务，请稍后重试'
const UNREADABLE = '返回的数据无法识别，请稍后重试'

// 入参形状不对时库给的是英文报错，不把原文给用户
const LIBRARY_ERROR = /^(?:Error|Input validation error|Unknown tool|Invalid)/i
const HAS_CHINESE = /\p{Script=Han}/u

/** 失败结果里给用户看的那句话；不是业务报错（英文的库报错、没有文字）时换成通用说法。 */
export const failureText = (result: Pick<CallResult, 'content'>): string => {
  const first = result.content[0]
  const text = first?.type === 'text' ? first.text.trim() : ''
  return HAS_CHINESE.test(text) && !LIBRARY_ERROR.test(text) ? text : '操作没有完成，请稍后重试'
}

/** 校验一份数据；对不上时记下原因，给用户一句通用的话。 */
export const parseWith = <T>(
  schema: z.ZodType<T>,
  value: unknown,
): { ok: true; data: T } | { ok: false; message: string } => {
  const parsed = schema.safeParse(value)
  if (parsed.success) return { ok: true, data: parsed.data }
  console.error('卡片数据与约定的格式不符', parsed.error.issues)
  return { ok: false, message: UNREADABLE }
}

/** 失败结果里逐张的问题；宿主没带或形状不对时为 null，卡片照整段文字显示。 */
const problemsOf = (result: Pick<CallResult, '_meta'>): readonly BatchProblem[] | null => {
  const error: unknown = result._meta?.['error']
  if (typeof error !== 'object' || error === null || !('problems' in error)) return null
  const parsed = problemsSchema.safeParse(error.problems)
  if (parsed.success) return parsed.data
  console.error('报错里的逐项问题与约定的格式不符', parsed.error.issues)
  return null
}

/**
 * 调用一个卡片可调的工具，成功时按 `schema` 校验 `structuredContent`。失败看 `isError`、文字与逐项问题：业务报错
 * 给出结果里的那句话，调用本身抛错（宿主断开等）给一句通用的话。
 */
export async function callCardTool<T>(
  app: App,
  name: CardTool,
  args: Record<string, unknown>,
  schema: z.ZodType<T>,
): Promise<ToolOutcome<T>> {
  let result: CallResult
  try {
    result = await app.callServerTool({ arguments: args, name })
  } catch (error) {
    console.error(`调用 ${name} 失败`, error)
    return { ok: false, message: UNREACHABLE, problems: null, refused: false }
  }
  if (result.isError === true) {
    return { ok: false, message: failureText(result), problems: problemsOf(result), refused: true }
  }
  const parsed = parseWith(schema, result.structuredContent)
  return parsed.ok
    ? { ...parsed, meta: result._meta }
    : { ...parsed, problems: null, refused: false }
}
