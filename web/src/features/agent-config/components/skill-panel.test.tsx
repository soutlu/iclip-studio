import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { AgentPreviewConversation } from '@/routes/-agent-preview-conversation'
import { loginAs, mockGovernor } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockSkillFile, mockSkillId } from '@/testing/mocks/skills'
import { renderWithProviders } from '@/testing/render'
import { readDescription, skillBody } from '../skill-files'
import { AgentConfigPage } from './agent-config-page'

type Body = Record<string, unknown>
type Sent = { method: string; path: string; search: URLSearchParams; body: Body | null }
type User = ReturnType<typeof userEvent.setup>

const renderPage = async () => {
  loginAs(mockGovernor)
  const user = userEvent.setup({ delay: null })
  function Harness() {
    const [agentId, setAgentId] = useState<string | undefined>('director')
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
const skillSec = () => within(ed()).getByRole('region', { name: '技能' })
const side = () => screen.getByRole('region', { name: '配置调整' })
const btn = (el: HTMLElement, name: string | RegExp) => within(el).getByRole('button', { name })
const box = (el: HTMLElement, name: string) => within(el).getByRole('textbox', { name })
const tab = (el: HTMLElement, name: string) => within(el).getByRole('tab', { name })
const sw = (el: HTMLElement, name: string) => within(el).getByRole('switch', { name })
const mitem = (name: string) => screen.findByRole('menuitem', { name })
const filePath = (skill: string, path: string) =>
  `/api/skills/${mockSkillId(skill)}/draft/files/${path}`

const recordWrites = () => {
  const sent: Sent[] = []
  server.events.on('request:start', async ({ request }) => {
    if (request.method === 'GET') return
    const url = new URL(request.url)
    const t = await request.clone().text()
    sent.push({
      body: t === '' ? null : (JSON.parse(t) as Body),
      method: request.method,
      path: url.pathname,
      search: url.searchParams,
    })
  })
  return sent
}

const openDirectorSkill = async (user: User) => {
  await user.click(btn(skillSec(), '编辑技能：照参考片做新视频'))
  await within(side()).findByRole('heading', { name: '编辑技能' })
  await waitFor(() => expect(box(side(), '简短说明')).toBeEnabled())
  return side()
}

describe('技能库与 Agent 绑定', () => {
  it('技能库搜索/草稿标记与新建校验；Agent 绑定增删与保存 skillIds', async () => {
    const { user } = await renderPage()
    const sent = recordWrites()

    await user.click(screen.getByRole('tab', { name: '技能库' }))
    expect(
      await within(side()).findByRole('button', { name: '编辑技能：多平台尺寸适配' }),
    ).toHaveTextContent('草稿')
    fill(within(side()).getByRole('searchbox', { name: '搜索技能' }), '卖点')
    expect(within(side()).getAllByRole('button', { name: /^编辑技能：/ })).toHaveLength(1)

    await user.click(btn(side(), '新建技能'))
    const form = side()
    await user.click(btn(form, '创建技能'))
    expect(within(form).getByLabelText('名称')).toHaveAccessibleDescription('请填写名称')
    fill(within(form).getByLabelText('名称'), '新品视频策划')
    fill(within(form).getByLabelText('标识'), 'Bad Name')
    fill(within(form).getByLabelText('简短说明'), '从卖点到分镜。')
    await user.click(btn(form, '创建技能'))
    expect(within(form).getByLabelText('标识')).toHaveAttribute('aria-invalid', 'true')
    fill(within(form).getByLabelText('标识'), 'product-video-planning')
    await user.click(btn(form, '创建技能'))
    await within(side()).findByRole('heading', { name: '编辑技能' })
    expect(sent.find((i) => i.path === '/api/skills')?.body).toEqual({
      description: '从卖点到分镜。',
      displayName: '新品视频策划',
      name: 'product-video-planning',
    })

    await user.click(btn(skillSec(), '添加技能'))
    await user.click(await within(side()).findByRole('switch', { name: '参考视频复刻' }))
    await user.click(sw(side(), '分镜创作'))
    await user.click(btn(side(), '编辑技能：多平台尺寸适配'))
    expect(within(side()).queryByRole('button', { name: '从当前 Agent 移除' })).toBeNull()
    await user.click(btn(ed(), '保存草稿'))
    await waitFor(() =>
      expect(sent.find((i) => i.path === '/api/agents/director/draft')?.body).toMatchObject({
        skillIds: [
          mockSkillId('director'),
          mockSkillId('viral-script-remix'),
          mockSkillId('exact-replica-workflow'),
        ],
      }),
    )
  })
})

describe('编辑与发布技能', () => {
  it('多文件/新文件带 baseHash、空行撤销保真、元信息 PATCH/frontmatter 与校验', async () => {
    const { user } = await renderPage()
    const sent = recordWrites()
    const p = await openDirectorSkill(user)
    const original = mockSkillFile('director', 'SKILL.md')
    const save = btn(p, '保存草稿')

    await user.click(box(p, '文件内容'))
    await user.keyboard('{Control>}{Home}{/Control}{Enter}')
    expect(save).toBeEnabled()
    await user.keyboard('{Control>}z{/Control}')
    expect(save).toBeDisabled()
    await user.keyboard('{Enter}')

    await user.click(tab(p, 'brief-guide.md'))
    const brief = await within(p).findByRole('textbox', { name: '文件内容' })
    await waitFor(() => expect(brief).toHaveTextContent('创作 Brief'))
    await user.click(brief)
    await user.keyboard('{Control>}{End}{/Control}附上参考链接。')

    await user.click(btn(p, '添加参考文件'))
    fill(box(p, '参考文件名'), 'notes.md')
    await user.keyboard('{Enter}')
    fill(box(p, '技能名称'), '照参考片做新片')
    const briefHash = mockSkillFile('director', 'references/brief-guide.md').hash
    await user.click(save)
    await waitFor(() => expect(save).toBeDisabled())

    const puts = sent.filter((i) => i.method === 'PUT')
    expect(puts.map((i) => i.path)).toEqual([
      filePath('director', 'SKILL.md'),
      filePath('director', 'references/brief-guide.md'),
      filePath('director', 'references/notes.md'),
    ])
    expect(skillBody(String(puts[0]?.body?.['content']))).toBe(`\n${skillBody(original.content)}`)
    expect(puts[1]?.body).toMatchObject({ baseHash: briefHash })
    expect(puts[2]?.body).toEqual({ baseHash: null, content: '' })
    expect(sent.find((i) => i.method === 'PATCH')?.body).toEqual({ displayName: '照参考片做新片' })

    const slug = box(p, '技能标识')
    const desc = box(p, '简短说明')
    fill(desc, '')
    await user.click(save)
    expect(within(p).getByRole('alert')).toHaveTextContent('请填写简短说明')

    fill(desc, '照参考片做新片： 从拆解到工程')
    fill(slug, 'storyboard-workflow')
    await user.click(save)
    expect(await within(p).findByRole('alert')).toHaveTextContent('已被技能「分镜创作」占用')
    expect(
      readDescription(String(sent.filter((i) => i.method === 'PUT').at(-1)?.body?.['content'])),
    ).toBe('照参考片做新片： 从拆解到工程')

    fill(slug, 'film-director')
    await user.click(save)
    await waitFor(() => expect(save).toBeDisabled())
    expect(sent.at(-1)).toMatchObject({ body: { name: 'film-director' }, method: 'PATCH' })
  })

  it('参考文件重命名/删除带 hash、保存 409/413 与发布先存再发及 422', async () => {
    const { user } = await renderPage()
    const sent = recordWrites()
    const p = await openDirectorSkill(user)
    const hash = mockSkillFile('director', 'references/brief-guide.md').hash

    await user.click(tab(p, 'brief-guide.md'))
    await user.click(btn(p, 'brief-guide.md 的操作'))
    await user.click(await mitem('重命名'))
    fill(box(p, '新文件名'), 'shot-schema.json')
    await user.keyboard('{Enter}')
    expect(within(p).getByRole('alert')).toBeVisible()
    fill(box(p, '新文件名'), 'guides/brief.md')
    await user.keyboard('{Enter}')
    expect(await within(p).findByRole('tab', { name: 'guides/brief.md' })).toHaveFocus()
    await waitFor(() =>
      expect(sent.find((i) => i.path.endsWith('/rename'))?.body).toEqual({
        baseHash: hash,
        from: 'references/brief-guide.md',
        to: 'references/guides/brief.md',
      }),
    )

    await user.click(btn(p, 'guides/brief.md 的操作'))
    await user.click(await mitem('删除'))
    await user.click(btn(p, '删除'))
    await waitFor(() =>
      expect(within(p).queryByRole('tab', { name: 'guides/brief.md' })).toBeNull(),
    )
    expect(sent.at(-1)?.search.get('baseHash')).toBe(hash)

    server.use(
      http.put('*/api/skills/:id/draft/files/references/reference-video-guide.md', () =>
        HttpResponse.json({ detail: '已修改' }, { status: 409 }),
      ),
      http.put(
        '*/api/skills/:id/draft/files/references/shot-schema.json',
        () => new HttpResponse(null, { status: 413 }),
      ),
    )
    await user.click(tab(p, 'reference-video-guide.md'))
    const refEd = await within(p).findByRole('textbox', { name: '文件内容' })
    await waitFor(() => expect(refEd).toHaveTextContent('参考片拆解'))
    await user.click(refEd)
    await user.keyboard('{Control>}{End}{/Control}这句会丢。')
    await user.click(btn(p, '保存草稿'))
    expect(await within(p).findByRole('alert')).toHaveTextContent('reference-video-guide.md')
    await waitFor(() => expect(refEd).not.toHaveTextContent('这句会丢。'))

    await user.click(tab(p, 'shot-schema.json'))
    await user.type(await within(p).findByRole('textbox', { name: '文件内容' }), ' ')
    await user.click(btn(p, '保存草稿'))
    expect(await within(p).findByRole('alert')).toHaveTextContent('超过大小上限')

    await user.click(screen.getByRole('tab', { name: '技能库' }))
    await user.click(
      await within(side()).findByRole('button', { name: '编辑技能：多平台尺寸适配' }),
    )
    const desc = box(side(), '简短说明')
    await waitFor(() => expect(desc).toBeEnabled())
    fill(desc, '各平台画幅和时长，含抖音与小红书')
    await user.click(btn(side(), '发布技能'))
    expect(await within(side()).findByRole('img', { name: '已发布 v1' })).toHaveTextContent('v1')

    server.use(
      http.post('*/api/skills/:id/versions', () =>
        HttpResponse.json({ detail: '缺少 description' }, { status: 422 }),
      ),
    )
    fill(desc, '再改一次')
    await user.click(btn(side(), '发布技能'))
    expect(await within(side()).findByRole('alert')).toHaveTextContent('发布失败：缺少 description')
  })
})
