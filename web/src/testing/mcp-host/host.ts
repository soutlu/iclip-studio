import {
  AppBridge,
  type McpUiHostCapabilities,
  type McpUiHostContext,
  PostMessageTransport,
} from '@modelcontextprotocol/ext-apps/app-bridge'
import { z } from 'zod'
import tools from '../../../../contract/mcp-views/tools.json'
import { sampleOpening, sampleResponse } from './samples'
import type { CardName, DraftsEntry, HostLog, HostScenario, ToolResultJson } from './scenario'

// 卡片的假宿主：用 SDK 的 AppBridge 把 /cards/<名称>.html（构建好的单文件，按后端同样的 CSP 提供）嵌进 iframe，
// 按 contract/mcp-views/tools.json 校验卡片的每次工具调用与给卡片的成功应答，应答取自同目录的样例。
// 打开方式见 vite.mcp-apps.config.ts。

const CARDS: readonly CardName[] = ['drafts', 'task-list', 'task-review']

// 宿主的 CSP 同样不放行 eval，校验时不让 zod 试探 new Function
z.config({ jitless: true })

// tools.json 是后端导出的 JSON Schema，导入后的字面类型比 zod 要的 JSONSchema 窄不进去，按原样交给它
const toolSchemas = new Map(
  tools.map((tool) => [
    tool.name,
    {
      input: z.fromJSONSchema(tool.inputSchema as z.core.JSONSchema.JSONSchema),
      output: z.fromJSONSchema(tool.outputSchema as z.core.JSONSchema.JSONSchema),
    },
  ]),
)

const ENTRIES: readonly DraftsEntry[] = ['create', 'check', 'list']

const scenarioOf = (): HostScenario => {
  const query = new URLSearchParams(location.search)
  const given = window.cardScenario ?? {}
  const card = given.card ?? CARDS.find((name) => name === query.get('card')) ?? 'drafts'
  const entry = given.entry ?? ENTRIES.find((name) => name === query.get('entry')) ?? 'create'
  return {
    fullscreen: query.get('fullscreen') !== '0',
    modelContext: 'accept',
    openLinks: true,
    theme: query.get('theme') === 'dark' ? 'dark' : 'light',
    width: Number(query.get('width') ?? 720),
    ...sampleOpening(card, entry),
    ...given,
    card,
    entry,
  }
}

const failed = (text: string): ToolResultJson => ({
  content: [{ text, type: 'text' }],
  isError: true,
})

const scenario = scenarioOf()
const log: HostLog = { calls: [], contexts: [], displayModes: [], links: [], rejected: [] }
window.hostLog = log

// 宿主页不引设计 Token，底色用浏览器按配色方案给的系统色
const paintPage = (theme: HostScenario['theme']) => {
  document.documentElement.style.colorScheme = theme
  document.body.style.background = 'Canvas'
}
document.body.style.margin = '0'
document.body.style.padding = '24px 16px'
paintPage(scenario.theme)

const frame = document.createElement('iframe')
frame.title = `卡片 ${scenario.card}`
frame.sandbox.add('allow-scripts')
// 后端给卡片页面声明了写剪贴板的权限
frame.allow = 'clipboard-write'
frame.style.cssText = `display:block;width:${scenario.width}px;max-width:100%;height:0;border:0;margin:0 auto;background:transparent`
frame.src = `/cards/${scenario.card}.html`
document.body.append(frame)

const capabilities: McpUiHostCapabilities = {
  logging: {},
  serverTools: {},
  ...(scenario.openLinks ? { openLinks: {} } : {}),
  ...(scenario.modelContext === 'absent' ? {} : { updateModelContext: { text: {} } }),
}
let context: McpUiHostContext = {
  availableDisplayModes: scenario.fullscreen ? ['inline', 'fullscreen'] : ['inline'],
  containerDimensions: { maxWidth: scenario.width },
  displayMode: 'inline',
  platform: 'web',
  theme: scenario.theme,
}
const bridge = new AppBridge(null, { name: 'cue-fake-host', version: '1.0.0' }, capabilities, {
  hostContext: context,
})

const updateContext = (patch: McpUiHostContext) => {
  context = { ...context, ...patch }
  bridge.setHostContext(context)
}

const showDisplayMode = (mode: string) => {
  const full = mode === 'fullscreen'
  frame.style.position = full ? 'fixed' : ''
  frame.style.inset = full ? '0' : ''
  frame.style.width = full ? '100vw' : `${scenario.width}px`
  frame.style.maxWidth = full ? 'none' : '100%'
  frame.style.height = full ? '100vh' : (frame.dataset['inlineHeight'] ?? '0')
}

bridge.oncalltool = async ({ arguments: args = {}, name }) => {
  const schemas = toolSchemas.get(name)
  if (schemas === undefined) {
    log.rejected.push({ name, reason: '不在卡片可调的工具清单里' })
    return failed(`Input validation error: unknown tool ${name}`)
  }
  const parsed = schemas.input.safeParse(args)
  if (!parsed.success) {
    const reason = z.prettifyError(parsed.error)
    log.rejected.push({ name, reason })
    return failed(`Input validation error: ${reason}`)
  }
  log.calls.push({ arguments: args, name })
  const result = (await window.respondToCard?.(name, args)) ?? sampleResponse(name, args)
  // 同后端：只校验成功的结果，不合输出 schema 时卡片收到的是报错
  if (result.isError === true) return result
  const output = schemas.output.safeParse(result.structuredContent)
  if (!output.success) {
    const reason = z.prettifyError(output.error)
    log.rejected.push({ name, reason: `应答不合输出 schema：${reason}` })
    return failed(`Output validation error: ${reason}`)
  }
  return result
}

bridge.onupdatemodelcontext = async ({ content = [] }) => {
  log.contexts.push(content.map((block) => (block.type === 'text' ? block.text : '')).join(''))
  if (scenario.modelContext === 'reject') throw new Error('宿主拒绝了这次上下文更新')
  return {}
}

bridge.onopenlink = async ({ url }) => {
  log.links.push(url)
  return {}
}

bridge.onrequestdisplaymode = async ({ mode }) => {
  log.displayModes.push(mode)
  const granted = context.availableDisplayModes?.includes(mode) === true ? mode : 'inline'
  showDisplayMode(granted)
  updateContext({ displayMode: granted })
  return { mode: granted }
}

bridge.onsizechange = ({ height }) => {
  if (height === undefined) return
  frame.dataset['inlineHeight'] = `${height}px`
  if (context.displayMode !== 'fullscreen') frame.style.height = `${height}px`
}

bridge.oninitialized = () => {
  void bridge
    .sendToolInput({ arguments: scenario.toolInput })
    .then(() => bridge.sendToolResult(scenario.toolResult))
}

window.hostControl = {
  exitFullscreen: () => {
    showDisplayMode('inline')
    updateContext({ displayMode: 'inline' })
  },
  setTheme: (theme) => {
    paintPage(theme)
    updateContext({ theme })
  },
}

const target = frame.contentWindow
if (target === null) throw new Error('卡片 iframe 没有窗口')
void bridge.connect(new PostMessageTransport(target, target))
