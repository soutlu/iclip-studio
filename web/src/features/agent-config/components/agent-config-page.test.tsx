import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { AgentPreviewConversation } from '@/routes/-agent-preview-conversation'
import { mockSkillId } from '@/testing/mocks/agent-config'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { mockModelOptions } from '@/testing/mocks/model-providers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { AgentConfigPage } from './agent-config-page'

type Body = Record<string, unknown>

const renderPage = async (initial?: string) => {
  loginAs(mockGovernor)
  const user = userEvent.setup({ delay: null })
  function Harness() {
    const [agentId, setAgentId] = useState(initial)
    return (
      <AgentConfigPage
        agentId={agentId}
        onAgentChange={setAgentId}
        PreviewConversation={AgentPreviewConversation}
      />
    )
  }
  const view = await renderWithProviders(<Harness />)
  await screen.findByRole('button', { name: /^切换 Agent，当前：/ })
  return { ...view, user }
}

const fill = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } })
const ed = () => screen.getByRole('region', { name: 'Agent 配置编辑器' })
const sec = (name: string) => within(ed()).getByRole('region', { name })
const side = () => screen.getByRole('region', { name: '配置调整' })
const st = () => within(ed()).getByRole('status')
const btn = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('button', { name })
const sw = (el: HTMLElement, name: string) => within(el).getByRole('switch', { name })
const rad = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('radio', { name })
const box = (el: HTMLElement, name: string) => within(el).getByRole('textbox', { name })
const mrad = (name: RegExp) => screen.findByRole('menuitemradio', { name })

const recordBodies = (method: 'PUT' | 'POST' | 'PATCH', path: RegExp) => {
  const bodies: Body[] = []
  server.events.on('request:start', async ({ request }) => {
    if (request.method === method && path.test(new URL(request.url).pathname))
      bodies.push((await request.clone().json()) as Body)
  })
  return bodies
}

describe('AgentConfigPage 草稿、发布与历史版本', () => {
  it('整份保存草稿并同步底栏状态：保留未改项；409 冲突丢弃修改并重载', async () => {
    const { user } = await renderPage()
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)
    const save = btn(ed(), '保存草稿')
    expect(save).toBeDisabled()
    expect(st()).toHaveTextContent('已保存，未发布')

    await user.click(btn(ed(), '管理插件'))
    await user.click(sw(side(), '镜头组表'))
    expect(st()).toHaveTextContent('有未保存的修改')
    await user.click(save)
    await waitFor(() => expect(puts).toHaveLength(1))
    const body = puts[0] as { lockVersion: number; config: { tools: Body[] }; skillIds: string[] }
    expect(body.lockVersion).toBe(3)
    expect(body.skillIds).toEqual(
      ['director', 'storyboard-workflow', 'viral-script-remix'].map(mockSkillId),
    )
    expect(body.config.tools).toEqual(
      expect.arrayContaining([
        { approval_tools: [], server: 'feishu-docs', tools: ['search', 'read'], type: 'mcp' },
        { enabled: true, parameters: {}, toolset: 'video_shots', type: 'cap' },
      ]),
    )

    server.use(
      http.put(
        '*/api/agents/director/draft',
        () => HttpResponse.json({ detail: '过期' }, { status: 409 }),
        { once: true },
      ),
    )
    await user.click(sw(side(), '工作区文件'))
    await user.click(save)
    expect(await within(ed()).findByRole('alert')).toBeVisible()
    await waitFor(() => expect(within(sec('插件')).getByText('工作区文件')).toBeVisible())
    expect(save).toBeDisabled()
  })

  it('发布检查（缺依赖插件与缺模型）与历史版本（只读、预览标注与恢复草稿）', async () => {
    const { user, unmount } = await renderPage()
    const posts = recordBodies('POST', /\/agents\/director\/versions$/)
    const restores = recordBodies('POST', /\/versions\/[^/]+\/restore$/)
    const preview = screen.getByRole('region', { name: 'Agent 预览' })
    expect(within(preview).getByRole('img', { name: '测试对象：草稿' })).toBeVisible()

    await user.click(btn(ed(), '管理插件'))
    await user.click(sw(side(), '工作区文件'))
    expect(within(side()).getAllByRole('img', { name: '需要同时启用「工作区文件」' })).toHaveLength(
      4,
    )
    await user.click(btn(ed(), '发布'))
    expect(await within(sec('插件')).findByRole('alert')).toHaveTextContent(
      '需要同时启用「工作区文件」',
    )
    expect(within(sec('指令')).queryByRole('alert')).toBeNull()
    expect(posts).toEqual([{ lockVersion: 4 }])

    await user.click(btn(ed(), '查看版本，当前：草稿'))
    await user.click(await mrad(/^v5，/))
    expect(await within(preview).findByRole('img', { name: '测试对象：v5' })).toBeVisible()
    expect(within(ed()).queryByRole('button', { name: '管理插件' })).toBeNull()
    expect(within(ed()).queryByRole('status')).toBeNull()

    await user.click(await within(ed()).findByRole('button', { name: '恢复到草稿' }))
    expect(await within(ed()).findByRole('button', { name: '查看版本，当前：草稿' })).toBeVisible()
    expect(restores).toEqual([{ lockVersion: 4 }])
    expect(within(sec('插件')).queryByText('取帧与出图')).toBeNull()
    unmount()

    const { user: u2 } = await renderPage('cross-border-multilingual')
    expect(st()).toHaveTextContent('尚未发布')
    await u2.click(btn(ed(), '发布'))
    expect(await within(sec('指令')).findByRole('alert')).toHaveTextContent('请选择模型')
  })
})

describe('AgentConfigPage 新建、模型与子 Agent', () => {
  it('新建 Agent：键盘菜单取消还焦点保草稿，校验必填/格式/保留词并创建', async () => {
    const { user } = await renderPage()
    const creates = recordBodies('POST', /\/api\/agents$/)
    await user.click(btn(ed(), '管理插件'))
    await user.click(sw(side(), '镜头组表'))
    await user.click(btn(side(), '完成'))

    screen.getByRole('button', { name: '切换 Agent，当前：AI 导演' }).focus()
    await user.keyboard('{ArrowDown}')
    await screen.findByRole('menuitem', { name: '新建 Agent' })
    await user.keyboard('{End}')
    await user.keyboard('{Enter}')
    const page = await screen.findByRole('region', { name: '新建 Agent' })
    await waitFor(() => expect(box(page, '名称')).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换 Agent，当前：AI 导演' })).toHaveFocus(),
    )
    expect(within(sec('插件')).getByText('镜头组表')).toBeVisible()

    await user.click(screen.getByRole('button', { name: /^切换 Agent，当前：/ }))
    await user.click(await screen.findByRole('menuitem', { name: '新建 Agent' }))
    const form = screen.getByRole('region', { name: '新建 Agent' })
    await user.click(btn(form, '创建并配置'))
    expect(box(form, '名称')).toHaveAccessibleDescription('请填写名称')
    fill(box(form, '名称'), '海外选品助手')
    fill(box(form, '标识'), 'Overseas_Helper')
    await user.click(btn(form, '创建并配置'))
    expect(box(form, '标识')).toHaveAccessibleDescription(/标识以小写字母开头/)
    fill(box(form, '标识'), 'plugins')
    await user.click(btn(form, '创建并配置'))
    await waitFor(() => expect(box(form, '标识')).toHaveAccessibleDescription(/不可用/))

    fill(box(form, '标识'), 'overseas-helper')
    await user.click(sw(form, '首页可见'))
    await user.click(btn(form, '创建并配置'))
    expect(
      await screen.findByRole('button', { name: '切换 Agent，当前：海外选品助手' }),
    ).toBeVisible()
    expect(creates.at(-1)).toEqual({
      category: null,
      description: '',
      id: 'overseas-helper',
      listed: false,
      name: '海外选品助手',
    })
  })

  it('Agent 定义的分类：格式不对时提示且不发请求，保存带分类，清空后保存为 null', async () => {
    const { user } = await renderPage()
    const patches = recordBodies('PATCH', /\/api\/agents\/director$/)
    const openCategory = async () => {
      await user.click(screen.getByRole('button', { name: '编辑 Agent 定义' }))
      return box(side(), '分类')
    }
    const save = () => user.click(btn(side(), '保存'))

    let category = await openCategory()
    expect(category).toHaveValue('')
    fill(category, 'CRM')
    await save()
    expect(category).toHaveAccessibleDescription(
      '分类以小写字母开头，只能用小写字母、数字、下划线和连字符，最多 64 个字符',
    )
    await waitFor(() => expect(category).toHaveFocus())
    expect(patches).toHaveLength(0)

    fill(category, 'crm')
    await save()
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toMatchObject({ category: 'crm', name: 'AI 导演' })

    await waitFor(() => expect(screen.queryByRole('textbox', { name: '分类' })).toBeNull())
    category = await openCategory()
    expect(category).toHaveValue('crm')
    fill(category, '')
    await save()
    await waitFor(() => expect(patches).toHaveLength(2))
    expect(patches[1]).toMatchObject({ category: null })
  })

  it('模型设置与原生工具：依赖联动、动态名录、恢复默认思考、换供应商重置密钥与发布 422', async () => {
    const extra = { label: '文搜图', name: 'web_search_image', requires: [] }
    const opts = mockModelOptions()
    const flash = opts.providers.flatMap((p) => p.models).find((m) => m.name === 'qwen3.8-flash')
    if (flash) flash.nativeTools = [...flash.nativeTools, extra.name]
    const err422 = {
      detail: '不支持原生工具',
      problems: [{ message: '不支持原生工具', path: 'model.settings.native_tools' }],
    }
    server.use(
      http.get('*/api/agents/model-options', () =>
        HttpResponse.json({ nativeTools: [...opts.nativeTools, extra], providers: opts.providers }),
      ),
      http.post('*/api/agents/director/versions', () => HttpResponse.json(err422, { status: 422 })),
    )
    const { user } = await renderPage()
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)
    const openModel = async () => {
      await user.click(btn(sec('指令'), /^模型设置：/))
      return screen.getByRole('region', { name: '模型设置' })
    }

    let p = await openModel()
    const tool = (name: string) => sw(within(p).getByRole('group', { name: '原生工具' }), name)
    expect(tool('读取网页')).toBeDisabled()
    await user.click(tool('联网搜索'))
    await user.click(tool('读取网页'))
    await user.click(tool('联网搜索'))
    expect(tool('读取网页')).not.toBeChecked()
    await user.click(tool('文搜图'))
    await user.click(btn(p, '恢复默认思考档位'))
    await user.click(btn(p, '完成'))
    await user.click(btn(ed(), '保存草稿'))
    await waitFor(() =>
      expect((puts[0] as { config: Body }).config['model']).toEqual({
        name: 'qwen3.8-flash',
        provider: 'bailian',
        settings: { native_tools: ['web_search_image'] },
      }),
    )
    await user.click(btn(ed(), '发布'))
    expect(await within(sec('指令')).findByRole('alert')).toHaveTextContent('不支持原生工具')

    p = await openModel()
    await user.click(btn(p, '密钥：默认'))
    await user.click(await mrad(/创作团队/))
    await user.click(rad(p, /^studio-chat\s?128K$/))
    expect(within(p).queryByRole('slider', { name: '思考档位' })).toBeNull()
    expect(btn(p, '密钥：默认')).toBeVisible()
    await user.click(rad(p, /^studio-chat-long/))
    await user.click(btn(p, '很高'))
    await user.click(btn(p, '完成'))
    await user.click(btn(ed(), '保存草稿'))
    await waitFor(() =>
      expect((puts[1] as { config: Body }).config['model']).toEqual({
        credential_id: null,
        name: 'studio-chat-long',
        provider: 'team-models',
        settings: { thinking: 'xhigh' },
      }),
    )
  })

  it('子 Agent：过滤归档与未发布，键盘启用并校验超时；已被用作子 Agent 时禁止添加', async () => {
    const { user } = await renderPage()
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)
    await user.click(btn(sec('子 Agent'), '配置子 Agent：拆解助手'))
    expect(within(side()).queryByRole('switch', { name: '旧版文案助手' })).toBeNull()
    expect(sw(side(), '跨境电商多语种短视频批量生成助手')).toHaveAttribute('aria-disabled', 'true')

    const sb = sw(side(), '分镜助手')
    sb.focus()
    await user.keyboard(' ')
    const timeout = box(side(), '分镜助手的调用时限（秒）')
    fill(timeout, '0')
    expect(timeout).toHaveAccessibleDescription()
    fill(timeout, '120')
    await user.click(btn(side(), '完成'))
    await user.click(btn(ed(), '保存草稿'))
    await waitFor(() =>
      expect((puts[0] as { config: { subagents: Body[] } }).config.subagents).toEqual([
        { agent: 'breakdown-helper', max_calls: 3, timeout_seconds: 300 },
        { agent: 'storyboard-helper', timeout_seconds: 120 },
      ]),
    )

    await user.click(screen.getByRole('button', { name: /^切换 Agent，当前：/ }))
    await user.click(await mrad(/^拆解助手/))
    await screen.findByRole('button', { name: '切换 Agent，当前：拆解助手' })
    const adds = within(sec('子 Agent')).getAllByRole('button', { name: '添加子 Agent' })
    for (const add of adds) expect(add).toHaveAttribute('aria-disabled', 'true')
    await user.hover(adds[0] as HTMLElement)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('正被用作子 Agent')
  })
})
