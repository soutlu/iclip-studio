import type { App } from '@modelcontextprotocol/ext-apps'
import type { z } from 'zod'

/** 卡片能调用的工具；出卡工具只给模型调用，卡片刷新走对应的视图工具。 */
type CardTool =
  | 'app_get_video_task_drafts_view'
  | 'app_list_video_tasks_view'
  | 'app_get_video_task_view'
  | 'lookup_video_task_style'
  | 'update_video_task_draft'
  | 'delete_video_task_draft'
  | 'submit_video_task_drafts'
  | 'accept_video_task'
  | 'request_video_task_changes'

type CallResult = Awaited<ReturnType<App['callServerTool']>>

export type ToolOutcome<T> =
  { ok: true; data: T; meta: Record<string, unknown> | undefined } | { ok: false; message: string }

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

/**
 * 调用一个卡片可调的工具，成功时按 `schema` 校验 `structuredContent`。失败只看 `isError` 与文字：业务报错给出结果里
 * 的那句话，调用本身抛错（宿主断开等）给一句通用的话。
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
    return { ok: false, message: UNREACHABLE }
  }
  if (result.isError === true) return { ok: false, message: failureText(result) }
  const parsed = parseWith(schema, result.structuredContent)
  return parsed.ok ? { ...parsed, meta: result._meta } : parsed
}
