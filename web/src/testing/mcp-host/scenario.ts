// 假宿主与端到端测试共用的约定：测试在页面加载前把场景写到 window.cardScenario，
// 可用 window.respondToCard 改写某次工具调用的应答（返回 null 时用样例应答），从 window.hostLog 读宿主收到的一切。

export type CardName = 'drafts' | 'task-list' | 'task-review'

/** 草稿卡的三种出卡调用：新建（`create_video_task_drafts`）、按编号核对、列出全部（`get_video_task_drafts`）。 */
export type DraftsEntry = 'create' | 'check' | 'list'

/** 一次工具调用的结果，形状同 MCP 的 CallToolResult。 */
export type ToolResultJson = {
  content: { type: 'text'; text: string }[]
  structuredContent?: Record<string, unknown>
  isError?: boolean
  _meta?: Record<string, unknown>
}

export type HostScenario = {
  card: CardName
  theme: 'light' | 'dark'
  /** 宿主给卡片的宽度（px）。 */
  width: number
  /** 宿主是否支持全屏显示。 */
  fullscreen: boolean
  openLinks: boolean
  /** 模型上下文：宿主声明并接受、声明但每次都拒绝、不声明。 */
  modelContext: 'accept' | 'reject' | 'absent'
  /** 草稿卡按哪种入口出卡（取对应的样例出卡调用）；直接给了 `toolInput` 与 `toolResult` 时不看它。 */
  entry: DraftsEntry
  /** 出卡的那次工具调用：参数与结果。 */
  toolInput: Record<string, unknown>
  toolResult: ToolResultJson
}

export type HostLog = {
  /** 卡片发起的、通过了入参校验的工具调用。 */
  calls: { name: string; arguments: Record<string, unknown> }[]
  /** 工具名不在卡片可调清单里、入参不合 schema 或成功应答不合输出 schema 的调用。 */
  rejected: { name: string; reason: string }[]
  /** 每次 updateModelContext 的全文。 */
  contexts: string[]
  displayModes: string[]
  links: string[]
}

export type HostControl = {
  setTheme: (theme: HostScenario['theme']) => void
  /** 宿主自己退出全屏（如用户按了宿主的关闭）。 */
  exitFullscreen: () => void
}

declare global {
  interface Window {
    cardScenario?: Partial<HostScenario>
    respondToCard?: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<ToolResultJson | null> | ToolResultJson | null
    hostLog?: HostLog
    hostControl?: HostControl
  }
}
