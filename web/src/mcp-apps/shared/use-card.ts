import type { AppEventMap, McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import { useApp } from '@modelcontextprotocol/ext-apps/react'
import { useEffect, useRef, useState } from 'react'
import type { z } from 'zod'
import { callCardTool, failureText, parseWith } from './tool-calls'
import { isFresh } from './views'

type ToolResult = AppEventMap['toolresult']

export type ToolArgs = Record<string, unknown>

/** 卡片的数据：等宿主给结果、正在取、取到了、出错（那句话）、调用被取消。 */
export type CardState<V> =
  | { kind: 'waiting' }
  | { kind: 'loading' }
  | { kind: 'ready'; view: V }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' }

type ViewTool =
  'app_get_video_task_drafts_view' | 'app_list_video_tasks_view' | 'app_get_video_task_view'

export type CardSource<V> = {
  /** 卡片自报的名字。 */
  name: string
  schema: z.ZodType<V>
  /** 刷新这张卡片用的视图工具。 */
  viewTool: ViewTool
  /** 刷新的参数：先取出卡结果的 `structuredContent`（编号），再取调用参数，都没有就用默认值。 */
  viewArgs: (structured: unknown, input: ToolArgs | undefined) => ToolArgs
}

const generatedAtOf = (view: unknown): string | undefined =>
  typeof view === 'object' &&
  view !== null &&
  'generated_at' in view &&
  typeof view.generated_at === 'string'
    ? view.generated_at
    : undefined

/** 宿主带来的视图：存在、通过校验且是 5 分钟内生成的才直接用。 */
const freshViewOf = <V>(schema: z.ZodType<V>, result: ToolResult): V | null => {
  const view = result._meta?.['view']
  if (view === undefined) return null
  const generatedAt = generatedAtOf(view)
  if (generatedAt === undefined || !isFresh(generatedAt, Date.now())) return null
  const parsed = parseWith(schema, view)
  return parsed.ok ? parsed.data : null
}

// 配色方案也跟着切：iframe 与宿主页的配色方案不一致时，浏览器会给 iframe 垫一层不透明底，圆角外露出白边
const applyTheme = (theme: McpUiHostContext['theme']) => {
  const dark = theme === 'dark'
  document.documentElement.classList.toggle('dark', dark)
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

/**
 * 连接宿主并取到卡片要呈现的视图。连接前登记好工具入参、结果、取消与宿主环境变化的处理；结果出错时显示那句话，
 * 带了新鲜的 `_meta.view` 时直接用，否则用视图工具重新取（这样也刷新了状态与限时的图片地址）。
 * 主题只跟随宿主的浅色 / 深色。
 */
export function useCard<V>(source: CardSource<V>) {
  const [state, setState] = useState<CardState<V>>({ kind: 'waiting' })
  // 宿主环境变化后的最新值；变化前用连接时宿主给的
  const [changedHost, setChangedHost] = useState<McpUiHostContext | null>(null)
  const [input, setInput] = useState<ToolArgs | undefined>(undefined)
  const inputRef = useRef<ToolArgs | undefined>(undefined)

  const { app, error } = useApp({
    appInfo: { name: source.name, version: '1.0.0' },
    capabilities: {},
    onAppCreated: (created) => {
      created.addEventListener('toolinput', ({ arguments: args }) => {
        inputRef.current = args
        setInput(args)
      })
      created.addEventListener('toolresult', (result: ToolResult) => {
        if (result.isError === true) {
          setState({ kind: 'failed', message: failureText(result) })
          return
        }
        const view = freshViewOf(source.schema, result)
        if (view !== null) {
          setState({ kind: 'ready', view })
          return
        }
        setState({ kind: 'loading' })
        const args = source.viewArgs(result.structuredContent, inputRef.current)
        void callCardTool(created, source.viewTool, args, source.schema).then((loaded) =>
          setState(
            loaded.ok
              ? { kind: 'ready', view: loaded.data }
              : { kind: 'failed', message: loaded.message },
          ),
        )
      })
      created.addEventListener('toolcancelled', () => setState({ kind: 'cancelled' }))
      created.addEventListener('hostcontextchanged', () => {
        setChangedHost(created.getHostContext() ?? {})
      })
    },
  })

  const host = changedHost ?? app?.getHostContext() ?? {}
  useEffect(() => applyTheme(host.theme), [host.theme])

  return { app, connectError: error, host, input, setState, state }
}
