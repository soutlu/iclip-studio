import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentPreviewConversation } from '@/routes/-agent-preview-conversation'
import { mockSkillId } from '@/testing/mocks/agent-config'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { mockModelOptions } from '@/testing/mocks/model-providers'
import { server } from '@/testing/mocks/server'
import { Toaster, toast } from '@/shared/ui/toast'
import { renderWithProviders } from '@/testing/render'
import { AgentConfigPage } from './agent-config-page'

type Body = Record<string, unknown>
type User = ReturnType<typeof userEvent.setup>

const renderPage = async (initial?: string) => {
  loginAs(mockGovernor)
  const user = userEvent.setup({ delay: null })
  function Harness() {
    const [agentId, setAgentId] = useState(initial)
    return (
      <>
        <AgentConfigPage
          agentId={agentId}
          onAgentChange={setAgentId}
          PreviewConversation={AgentPreviewConversation}
        />
        <Toaster />
      </>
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
const switcher = () => screen.getByRole('button', { name: /^切换 Agent，当前：/ })
const categories = (el: HTMLElement) => within(el).getByRole('radiogroup', { name: '分类' })
const CATEGORY_ERROR = '分类以小写字母开头，只能用小写字母、数字、下划线和连字符，最多 64 个字符'

const openSwitcher = async (user: User) => {
  await user.click(switcher())
  return screen.findByRole('dialog', { name: '切换 Agent' })
}
const typeCategory = async (user: User, el: HTMLElement, value: string) => {
  await user.click(btn(el, '新分类'))
  await user.type(box(el, '新分类'), value)
}
const togglePlugin = async (user: User, name: string) => {
  await user.click(btn(ed(), '管理插件'))
  await user.click(sw(side(), name))
  await user.click(btn(side(), '完成'))
}

afterEach(() => toast.dismiss())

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
    expect(btn(ed(), '编辑名称与说明')).toHaveAttribute('aria-disabled', 'true')
    expect(sw(ed(), '上架')).toBeDisabled()
    expect(rad(categories(ed()), '默认（iClip）')).toBeDisabled()
    expect(btn(ed(), '新分类')).toHaveAttribute('aria-disabled', 'true')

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

describe('AgentConfigPage Agent 自身属性', () => {
  it('分类与上架立刻保存且只带该字段，未保存的草稿修改原样保留；格式不对不发请求；失败回到原值', async () => {
    const { user } = await renderPage()
    const patches = recordBodies('PATCH', /\/api\/agents\/director$/)
    const puts = recordBodies('PUT', /\/agents\/director\/draft$/)
    await togglePlugin(user, '镜头组表')
    expect(st()).toHaveTextContent('有未保存的修改')

    await user.click(sw(ed(), '上架'))
    expect(await screen.findByText('已下架')).toBeVisible()
    expect(patches).toEqual([{ listed: false }])
    expect(sw(ed(), '上架')).not.toBeChecked()
    expect(within(ed()).getByText('仅子 Agent')).toBeVisible()

    await user.click(rad(categories(ed()), '默认（iClip）'))
    expect(patches).toHaveLength(1)

    await typeCategory(user, ed(), 'CRM{Enter}')
    expect(box(ed(), '新分类')).toHaveAccessibleDescription(CATEGORY_ERROR)
    expect(patches).toHaveLength(1)
    await user.clear(box(ed(), '新分类'))
    await user.type(box(ed(), '新分类'), 'crm{Enter}')
    expect(await screen.findByText('分类已更新')).toBeVisible()
    expect(patches[1]).toEqual({ category: 'crm' })
    expect(rad(categories(ed()), 'crm')).toBeChecked()
    expect(switcher()).toHaveTextContent('crm')

    expect(st()).toHaveTextContent('有未保存的修改')
    await user.click(btn(ed(), '保存草稿'))
    await waitFor(() => expect(puts).toHaveLength(1))
    expect((puts[0] as { config: { tools: Body[] } }).config.tools).toEqual(
      expect.arrayContaining([
        { enabled: true, parameters: {}, toolset: 'video_shots', type: 'cap' },
      ]),
    )

    server.use(
      http.patch(
        '*/api/agents/director',
        () => HttpResponse.json({ detail: '分类暂不可用' }, { status: 422 }),
        { once: true },
      ),
    )
    await user.click(rad(categories(ed()), '默认（iClip）'))
    expect(await screen.findByText(/分类暂不可用/)).toBeVisible()
    expect(patches[2]).toEqual({ category: null })
    await waitFor(() => expect(rad(categories(ed()), 'crm')).toBeChecked())
    expect(rad(categories(ed()), '默认（iClip）')).not.toBeChecked()
  })

  it('行内改名称与说明：Esc 收起回到铅笔，必填校验，失败在表单里报错，只提交名称和说明', async () => {
    const { user } = await renderPage()
    const patches = recordBodies('PATCH', /\/api\/agents\/director$/)
    const pencil = btn(ed(), '编辑名称与说明')
    const meta = () => within(ed()).getByRole('form', { name: '名称与说明' })

    await user.click(pencil)
    expect(pencil).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(box(meta(), '名称')).toHaveFocus())
    expect(within(meta()).getByText('director')).toBeVisible()
    await user.keyboard('{Escape}')
    expect(within(ed()).queryByRole('form', { name: '名称与说明' })).toBeNull()
    await waitFor(() => expect(pencil).toHaveFocus())

    await user.click(pencil)
    fill(box(meta(), '名称'), '  ')
    await user.click(btn(meta(), '保存'))
    expect(box(meta(), '名称')).toHaveAccessibleDescription('请填写名称')
    expect(patches).toHaveLength(0)

    server.use(
      http.patch(
        '*/api/agents/director',
        () => HttpResponse.json({ detail: '名称暂不可用' }, { status: 422 }),
        { once: true },
      ),
    )
    fill(box(meta(), '名称'), '导演助手')
    fill(box(meta(), '说明'), '负责整片方案')
    await user.click(btn(meta(), '保存'))
    expect(await within(meta()).findByRole('alert')).toHaveTextContent('名称暂不可用')

    await user.click(btn(meta(), '保存'))
    expect(await screen.findByText('已保存')).toBeVisible()
    expect(patches).toEqual([
      { description: '负责整片方案', name: '导演助手' },
      { description: '负责整片方案', name: '导演助手' },
    ])
    expect(within(ed()).queryByRole('form', { name: '名称与说明' })).toBeNull()
    expect(switcher()).toHaveAccessibleName('切换 Agent，当前：导演助手')
  })

  it('切换列表：默认类在前按分类分组并计数，标出未上架与当前项，可搜索', async () => {
    const { user } = await renderPage()
    await typeCategory(user, ed(), 'crm{Enter}')
    await screen.findByText('分类已更新')

    const list = await openSwitcher(user)
    const groups = within(list).getAllByRole('group')
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual([
      '默认（iClip）',
      'crm',
    ])
    const [fallback, crm] = groups as [HTMLElement, HTMLElement]
    expect(fallback).toHaveTextContent(/^默认（iClip）3/)
    expect(
      within(fallback)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['分镜助手未上架', '拆解助手未上架', '跨境电商多语种短视频批量生成助手未上架'])
    expect(crm).toHaveTextContent(/^crm1/)
    expect(within(crm).getByRole('option', { name: 'AI 导演' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(within(list).queryByRole('option', { name: /旧版文案助手/ })).toBeNull()

    const search = within(list).getByRole('combobox', { name: '搜索 Agent' })
    await user.type(search, '拆解')
    expect(within(list).getAllByRole('option')).toHaveLength(1)
    expect(within(list).queryByRole('group', { name: 'crm' })).toBeNull()
    await user.clear(search)
    await user.type(search, '不存在')
    expect(within(list).getByText('无匹配结果')).toBeVisible()
    await user.clear(search)
    await user.type(search, '拆解')
    await user.keyboard('{ArrowDown}{Enter}')
    expect(await screen.findByRole('button', { name: '切换 Agent，当前：拆解助手' })).toBeVisible()
  })
})

describe('AgentConfigPage 原地新建', () => {
  it('Esc 取消还焦点并保留未保存修改；新分类输入里 Esc / Enter 不影响新建；校验后带分类与指令创建', async () => {
    const { user } = await renderPage()
    const creates = recordBodies('POST', /\/api\/agents$/)
    const puts = recordBodies('PUT', /\/draft$/)
    await typeCategory(user, ed(), 'crm{Enter}')
    await screen.findByText('分类已更新')
    await togglePlugin(user, '镜头组表')

    await user.click(btn(ed(), '新建 Agent'))
    const page = await screen.findByRole('region', { name: '新建 Agent' })
    expect(screen.queryByRole('region', { name: 'Agent 配置编辑器' })).toBeNull()
    expect(screen.getByText('创建后可在此测试预览')).toBeVisible()
    await waitFor(() => expect(box(page, '名称')).toHaveFocus())
    expect(rad(categories(page), '默认（iClip）')).toBeChecked()
    expect(sw(page, '上架')).toBeChecked()

    await typeCategory(user, page, 'tmp{Escape}')
    expect(within(page).queryByRole('textbox', { name: '新分类' })).toBeNull()
    expect(screen.getByRole('region', { name: '新建 Agent' })).toBe(page)
    await typeCategory(user, page, 'crm-ops{Enter}')
    expect(rad(categories(page), 'crm-ops')).toBeChecked()
    expect(creates).toHaveLength(0)

    box(page, '名称').focus()
    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '切换 Agent，当前：AI 导演' })).toHaveFocus(),
    )
    expect(within(sec('插件')).getByText('镜头组表')).toBeVisible()
    expect(st()).toHaveTextContent('有未保存的修改')

    const list = await openSwitcher(user)
    await user.click(within(list).getByRole('button', { name: '新建 Agent' }))
    const form = await screen.findByRole('region', { name: '新建 Agent' })
    expect(within(form).queryByRole('radio', { name: 'crm-ops' })).toBeNull()
    await user.click(btn(form, '创建'))
    expect(box(form, '名称')).toHaveAccessibleDescription('请填写名称')
    expect(box(form, '标识')).toHaveAccessibleDescription('请填写标识')
    fill(box(form, '名称'), '海外选品助手')
    fill(box(form, '标识'), 'Overseas_Helper')
    await user.click(btn(form, '创建'))
    expect(box(form, '标识')).toHaveAccessibleDescription(/标识以小写字母开头/)
    fill(box(form, '标识'), 'plugins')
    await user.click(btn(form, '创建'))
    await waitFor(() => expect(box(form, '标识')).toHaveAccessibleDescription(/不可用/))

    fill(box(form, '标识'), 'overseas-helper')
    await user.click(rad(categories(form), 'crm'))
    await user.click(sw(form, '上架'))
    fill(box(form, '指令'), '先给结论，再说理由')
    await user.click(btn(form, '创建'))
    expect(
      await screen.findByRole('button', { name: '切换 Agent，当前：海外选品助手' }),
    ).toBeVisible()
    expect(await screen.findByText('已创建「海外选品助手」')).toBeVisible()
    expect(creates.at(-1)).toEqual({
      category: 'crm',
      description: '',
      id: 'overseas-helper',
      listed: false,
      name: '海外选品助手',
    })
    expect(puts.at(-1)).toMatchObject({
      config: { instructions: '先给结论，再说理由' },
      lockVersion: 0,
    })
    expect(within(sec('指令')).getByText('先给结论，再说理由')).toBeVisible()
    expect(st()).not.toHaveTextContent('有未保存的修改')
  })

  it('指令没写进草稿：仍切到新 Agent，指令留作未保存的修改并报错', async () => {
    server.use(
      http.put(
        '*/api/agents/:agentId/draft',
        () => HttpResponse.json({ detail: '服务暂不可用' }, { status: 500 }),
        { once: true },
      ),
    )
    const { user } = await renderPage()
    const creates = recordBodies('POST', /\/api\/agents$/)
    const puts = recordBodies('PUT', /\/agents\/crm-helper\/draft$/)
    await user.click(btn(ed(), '新建 Agent'))
    const form = await screen.findByRole('region', { name: '新建 Agent' })
    fill(box(form, '名称'), '客服助手')
    fill(box(form, '标识'), 'crm-helper')
    await typeCategory(user, form, 'crm')
    await user.click(btn(form, '确认'))
    fill(box(form, '指令'), '回复先给结论')
    await user.click(btn(form, '创建'))

    expect(await screen.findByRole('button', { name: '切换 Agent，当前：客服助手' })).toBeVisible()
    expect(await screen.findByText('Agent 已创建，指令保存失败，请重试保存')).toBeVisible()
    expect(creates).toEqual([
      { category: 'crm', description: '', id: 'crm-helper', listed: true, name: '客服助手' },
    ])
    expect(st()).toHaveTextContent('有未保存的修改')
    expect(within(sec('指令')).getByText('回复先给结论')).toBeVisible()

    await user.click(btn(ed(), '保存草稿'))
    await waitFor(() => expect(puts).toHaveLength(2))
    expect(puts[1]).toMatchObject({ config: { instructions: '回复先给结论' } })
    await waitFor(() => expect(st()).not.toHaveTextContent('有未保存的修改'))
  })
})

describe('AgentConfigPage 模型与子 Agent', () => {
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

    await user.click(within(await openSwitcher(user)).getByRole('option', { name: /^拆解助手/ }))
    await screen.findByRole('button', { name: '切换 Agent，当前：拆解助手' })
    const adds = within(sec('子 Agent')).getAllByRole('button', { name: '添加子 Agent' })
    for (const add of adds) expect(add).toHaveAttribute('aria-disabled', 'true')
    await user.hover(adds[0] as HTMLElement)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('正被用作子 Agent')
  })
})
