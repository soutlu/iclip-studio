import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { addMockUser, loginAs, mockGovernor } from '@/testing/mocks/handlers'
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
const mountDialog = async () => {
  loginAs(mockGovernor)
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
