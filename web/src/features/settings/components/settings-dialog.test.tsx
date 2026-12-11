import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { PERMISSION } from '@/shared/auth'
import { Toaster, toast } from '@/shared/ui/toast'
import { addMockUser, loginAs, mockGovernor, type MockUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { SettingsDialog } from './settings-dialog'

const dept = {
  id: 1,
  leaderUserId: null,
  leaderUserUid: '',
  name: '内容中心',
  order: null,
  parentId: null,
  parentUid: '',
  source: 'feishu',
  type: 'department',
  uid: 'od-content',
}
const mountDialog = async (overrides: Partial<MockUser> = {}) => {
  loginAs(mockGovernor, overrides)
  const view = await renderWithProviders(
    <>
      <Toaster />
      <SettingsDialog onOpenChange={() => {}} open />
    </>,
  )
  await screen.findByRole('list', { name: '用户列表' })
  return view
}
const rowOf = (name: string) => {
  const row = screen
    .getAllByRole('listitem')
    .find((i) => within(i).queryByText(name, { exact: true }))
  if (!row) throw new Error(name)
  return within(row)
}
const listedNames = () =>
  screen
    .getAllByRole('button', { name: /的角色：/ })
    .map((b) => b.getAttribute('aria-label')?.replace(/的角色：.*$/, ''))
const pick = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
  label: string,
  opt: string,
) => {
  await user.click(rowOf(name).getByRole('button', { name: label }))
  await user.click(await screen.findByRole('menuitemradio', { name: opt }))
}

afterEach(() => toast.dismiss())

describe('SettingsDialog 用户', () => {
  it('成员展示、改组改角色与自身锁定；搜索、角色筛选及一键清除', async () => {
    const user = userEvent.setup()
    const chen = addMockUser('陈晓')
    const wang = addMockUser('小王', undefined, {
      departments: [dept],
      modelGroup: 'mkt',
      roles: ['viewer', 'admin'],
    })
    const sent: { body: unknown; method: string; path: string }[] = []
    server.events.on('request:start', ({ request: req }) => {
      const { pathname } = new URL(req.url)
      if (req.method !== 'GET' && pathname.startsWith('/api/users/')) {
        void req
          .clone()
          .json()
          .then((body: unknown) => sent.push({ body, method: req.method, path: pathname }))
      }
    })
    await mountDialog()

    expect(rowOf('小王').getByText(`内容中心 · ${wang.email}`)).toBeVisible()
    expect(rowOf('治理者').getByText('我')).toBeVisible()
    await pick(user, '陈晓', '陈晓的配置组：默认组', 'ecom')
    await pick(user, '小王', '小王的配置组：mkt', '默认组')
    await pick(user, '小王', '小王的角色：管理员', 'root')
    await waitFor(() => expect(sent).toHaveLength(3))
    expect(sent).toEqual([
      { body: { modelGroup: 'ecom' }, method: 'PUT', path: `/api/users/${chen.id}/model-group` },
      { body: { modelGroup: null }, method: 'PUT', path: `/api/users/${wang.id}/model-group` },
      { body: { roles: ['root'] }, method: 'PATCH', path: `/api/users/${wang.id}` },
    ])
    const own = rowOf('治理者').getByRole('button', { name: '治理者的角色：root' })
    expect(own).toHaveAttribute('aria-disabled', 'true')
    await user.hover(own)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('无法修改自己的角色')

    const search = screen.getByRole('searchbox', { name: '搜索用户' })
    const filters = within(screen.getByRole('tablist', { name: '按角色筛选' }))
    fireEvent.change(search, { target: { value: '内容中心' } })
    expect(listedNames()).toEqual(['小王'])
    fireEvent.change(search, { target: { value: '' } })
    await user.click(filters.getByRole('tab', { name: '编辑' }))
    fireEvent.change(search, { target: { value: 'TESTER@' } })
    expect(listedNames()).toEqual(['测试用户'])
    await user.click(filters.getByRole('tab', { name: '只读' }))
    await user.click(screen.getByRole('button', { name: '清除筛选条件' }))
    expect(listedNames()).toHaveLength(4)
  })

  it('失效配置组迁移、保存失败回滚报错及无配置组时禁用切换', async () => {
    const user = userEvent.setup()
    addMockUser('陈晓')
    addMockUser('周明远', undefined, { modelGroup: 'legacy-vip' })
    const { unmount } = await mountDialog()

    await user.click(
      rowOf('周明远').getByRole('button', { name: '周明远的配置组：legacy-vip（已失效）' }),
    )
    const menu = within(await screen.findByRole('menu'))
    expect(menu.getByText('原配置组「legacy-vip」已失效；请切换')).toBeVisible()
    await user.click(menu.getByRole('menuitemradio', { name: '默认组' }))
    expect(
      await rowOf('周明远').findByRole('button', { name: '周明远的配置组：默认组' }),
    ).toBeVisible()

    server.use(
      http.put('*/api/users/:id/model-group', () =>
        HttpResponse.json({ detail: '不存在' }, { status: 422 }),
      ),
    )
    await pick(user, '陈晓', '陈晓的配置组：默认组', 'ecom')
    expect(await screen.findByText('配置组保存失败：不存在')).toBeVisible()
    await waitFor(() =>
      expect(rowOf('陈晓').getByRole('button', { name: '陈晓的配置组：默认组' })).toBeEnabled(),
    )
    unmount()

    server.use(http.get('*/api/model-providers/groups', () => HttpResponse.json({ groups: [] })))
    await mountDialog()
    const group = rowOf('陈晓').getByRole('button', { name: '陈晓的配置组：默认组' })
    expect(group).toHaveAttribute('aria-disabled', 'true')
    await user.hover(group)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('当前未配置其他配置组')
  })
})

describe('SettingsDialog 视频模型', () => {
  const FLASH = 'vendor-a-seedance-2-5-flash'
  const SEEDANCE = 'vendor-a-seedance-2-5'
  const HAPPY = 'happywan'

  it('开关模型、默认模型必选后才能保存，逐组提交，失败的组保留改动', async () => {
    const user = userEvent.setup()
    addMockUser('陈晓', undefined, { modelGroup: 'ecom' })
    const puts: string[] = []
    const sent: Record<string, unknown> = {}
    server.events.on('request:start', ({ request: req }) => {
      const { pathname } = new URL(req.url)
      if (req.method !== 'PUT' || !pathname.startsWith('/api/generations/video-model-groups/'))
        return
      const group = pathname.split('/').pop() ?? ''
      puts.push(group)
      void req
        .clone()
        .json()
        .then((body: unknown) => (sent[group] = body))
    })
    await mountDialog()
    await user.click(await screen.findByRole('tab', { name: '视频模型' }))
    expect(
      screen.getByText('为每个组分配出片模型、默认模型和视频超分模型，保存后立即生效'),
    ).toBeVisible()

    const groups = within(await screen.findByRole('tablist', { name: '配置组' }))
    const tab = (name: string) => groups.getByRole('tab', { name: new RegExp(`^${name}`) })
    expect(tab('默认组')).toHaveAttribute('aria-selected', 'true')
    expect(tab('默认组')).toHaveTextContent('2 位成员')
    expect(tab('ecom')).toHaveTextContent('1 位成员 · 未分配')
    expect(screen.getByText('3 个组 · 4 个出片模型 · 1 个视频超分模型')).toBeVisible()
    expect(screen.queryByRole('button', { name: '保存' })).toBeNull()

    act(() => tab('默认组').focus())
    await user.keyboard('{ArrowDown}')
    expect(tab('mkt')).toHaveAttribute('aria-selected', 'true')
    expect(tab('mkt')).toHaveFocus()
    await user.click(screen.getByRole('switch', { name: SEEDANCE }))
    expect(screen.getByRole('switch', { name: SEEDANCE })).not.toBeChecked()
    const save = screen.getByRole('button', { name: '保存' })
    expect(save).toHaveAttribute('aria-disabled', 'true')
    expect(save).toHaveAccessibleDescription('mkt 还没选默认模型')
    expect(screen.getByRole('alert')).toHaveTextContent('mkt 还没选默认模型')
    await user.click(save)
    expect(puts).toEqual([])

    await user.click(screen.getByRole('button', { name: 'mkt的默认模型：请选择' }))
    const options = await screen.findAllByRole('menuitemradio')
    expect(options.map((option) => option.textContent)).toEqual([FLASH])
    await user.click(options[0] as HTMLElement)
    await user.click(screen.getByRole('button', { name: 'mkt的视频超分模型：mock-enhance' }))
    await user.click(await screen.findByRole('menuitemradio', { name: '不分配' }))
    expect(save).not.toHaveAttribute('aria-disabled')

    await user.click(tab('ecom'))
    expect(screen.getByRole('button', { name: 'ecom的默认模型：无' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    await user.click(screen.getByRole('switch', { name: HAPPY }))
    await user.click(screen.getByRole('button', { name: 'ecom的默认模型：请选择' }))
    await user.click(await screen.findByRole('menuitemradio', { name: HAPPY }))

    server.use(
      http.put('*/api/generations/video-model-groups/ecom', () =>
        HttpResponse.json({ detail: '模型暂不可用' }, { status: 422 }),
      ),
    )
    await user.click(save)
    expect(await screen.findByText('ecom的视频模型保存失败：模型暂不可用')).toBeVisible()
    expect(sent).toEqual({
      ecom: { defaultModel: HAPPY, enhanceModel: null, models: [HAPPY] },
      mkt: { defaultModel: FLASH, enhanceModel: null, models: [FLASH] },
    })
    expect(screen.getByRole('switch', { name: HAPPY })).toBeChecked()
    expect(tab('ecom')).not.toHaveTextContent('未分配')

    await user.click(tab('mkt'))
    expect(screen.getByRole('button', { name: `mkt的默认模型：${FLASH}` })).toBeVisible()
    await user.click(tab('ecom'))
    await user.click(screen.getByRole('switch', { name: HAPPY }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '保存' })).toBeNull())
    expect(puts.toSorted()).toEqual(['ecom', 'mkt'])
  })

  it('没有 model:manage 时不显示分区页签，只有「用户」分区', async () => {
    await mountDialog({
      permissions: mockGovernor.permissions.filter((item) => item !== PERMISSION.modelManage),
    })
    expect(await screen.findByText('我')).toBeVisible()
    expect(screen.queryByRole('tablist', { name: '设置分区' })).toBeNull()
    expect(screen.queryByRole('tab', { name: '视频模型' })).toBeNull()
    expect(screen.getByText('为成员设置角色和配置组，修改后立即生效')).toBeVisible()
  })
})
