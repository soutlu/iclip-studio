import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PERMISSION } from '@/shared/auth'
import { toast, Toaster } from '@/shared/ui/toast'
import { TabsRoot } from '@/shared/ui/tabs'
import { loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { mockTagId } from '@/testing/mocks/library-tags'
import { resetMockReferences } from '@/testing/mocks/references'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { stubScrollViewport } from '@/testing/scroll-viewport'
import { DEFAULT_REFERENCE_SCOPE } from '../references.api'
import { ReferencesRoute } from './references-route'

function Harness() {
  const [scope, setScope] = useState(DEFAULT_REFERENCE_SCOPE)
  return (
    <>
      <TabsRoot value="references">
        <ReferencesRoute
          myUserName="tester"
          onReferenceChange={() => {}}
          onScopeChange={setScope}
          referenceId={null}
          scope={scope}
        />
      </TabsRoot>
      <Toaster />
    </>
  )
}

type User = ReturnType<typeof userEvent.setup>
const btn = (name: string | RegExp, s?: HTMLElement) =>
  (s ? within(s) : screen).getByRole('button', { name })
const box = (name: string) => screen.getByRole('textbox', { name })
const submit = async (user: User, el: HTMLElement, value: string) => {
  fireEvent.change(el, { target: { value } })
  await user.type(el, '{Enter}')
}
const openAdmin = async (user: User) => {
  await user.click(await screen.findByRole('button', { name: '管理标签' }))
  return screen.findByRole('region', { name: '管理标签' })
}
const openDimension = (user: User, name: string) => user.click(btn(new RegExp(`^${name}，`)))
const selectAction = async (user: User, tag: string, action: string) => {
  await user.click(btn(`管理${tag}`))
  await user.click(await screen.findByRole('menuitem', { name: action }))
}
const tagsOf = (dimension: string) =>
  within(screen.getByRole('list', { name: `${dimension}的标签` }))
    .getAllByRole('button', { name: /^管理/ })
    .map((b) => b.getAttribute('aria-label')?.replace(/^管理/, ''))

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
})
afterEach(() => toast.dismiss())

describe('管理标签', () => {
  it('没有标签管理权限时不显示入口', async () => {
    loginAs(mockAuthUser, { permissions: [...mockAuthUser.permissions, PERMISSION.usersManage] })
    await renderWithProviders(<Harness />)
    await screen.findByRole('button', { name: '内容结构：内容结构' })
    expect(screen.queryByRole('button', { name: '管理标签' })).toBeNull()
  })

  it('重名时报错并留住输入，连着添加的按先后排在最前；完成后回到灵感库', async () => {
    loginAs(mockAuthUser, {
      permissions: [...mockAuthUser.permissions, PERMISSION.libraryTagsManage],
    })
    resetMockReferences([{ tagIds: [mockTagId('AMZ')] }])
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    await openAdmin(user)

    await openDimension(user, '平台&渠道')
    const add = box('平台&渠道的新标签')
    await submit(user, add, 'AMZ')
    expect(await screen.findByText('添加失败：「平台&渠道」中已有「AMZ」')).toBeVisible()
    expect(add).toHaveValue('AMZ')
    await submit(user, add, '小红书')
    await submit(user, add, '抖音')
    await waitFor(() =>
      expect(tagsOf('平台&渠道')).toEqual(['小红书', '抖音', 'AMZ', 'DTC', 'TikTok', 'INS', 'ADS']),
    )

    await user.click(btn('完成'))
    expect(await screen.findByRole('article')).toBeVisible()
  })

  it('改名没存成时恢复原名，再点开还是刚才输入的字；Esc 放弃', async () => {
    loginAs(mockGovernor)
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    await openAdmin(user)
    await openDimension(user, '平台&渠道')

    await user.click(btn('重命名DTC'))
    await submit(user, box('DTC的新名称'), 'AMZ')
    expect(await screen.findByText('保存失败：「平台&渠道」中已有「AMZ」')).toBeVisible()
    await user.click(btn('重命名DTC'))
    expect(box('DTC的新名称')).toHaveValue('AMZ')
    await user.keyboard('{Escape}')
    expect(btn('重命名DTC')).toHaveFocus()

    await user.click(btn('重命名DTC'))
    await submit(user, box('DTC的新名称'), '独立站')
    expect(await screen.findByRole('button', { name: '重命名独立站' })).toHaveFocus()
  })

  it('新建维度先填名字；开关和说明改完就存；删除失败可以在原处重试', async () => {
    loginAs(mockGovernor)
    resetMockReferences([
      { tagIds: [mockTagId('AMZ')] },
      { tagIds: [mockTagId('AMZ'), mockTagId('短靴')] },
    ])
    const patched: unknown[] = []
    server.events.on('request:start', ({ request: req }) => {
      if (req.method !== 'PATCH') return
      void req
        .clone()
        .json()
        .then((body) => patched.push(body))
    })
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    await openAdmin(user)

    await user.click(btn('添加维度'))
    await submit(user, box('维度名称'), '品牌')
    expect(await screen.findByText('添加失败：已有名为「品牌」的维度')).toBeVisible()
    await submit(user, box('维度名称'), '服装系列')
    expect(await screen.findByRole('textbox', { name: '服装系列的新标签' })).toHaveFocus()

    await openDimension(user, '场景')
    await user.click(screen.getByRole('switch', { name: 'AI 自动打标' }))
    await screen.findByRole('button', { name: '场景，3 个标签' })
    await user.click(btn('给场景添加判断说明'))
    await submit(user, box('场景的判断说明'), '按场景判断')
    expect(await screen.findByRole('button', { name: '编辑说明：按场景判断' })).toBeVisible()
    await waitFor(() => expect(patched).toEqual([{ autoFill: null }, { guide: '按场景判断' }]))

    server.use(
      http.delete(
        '/api/library-tags/:id',
        () => HttpResponse.json({ detail: '无法删除' }, { status: 409 }),
        { once: true },
      ),
    )
    await openDimension(user, '平台&渠道')
    await selectAction(user, 'AMZ', '删除')
    const confirm = await screen.findByRole('dialog', { name: '删除「AMZ」' })
    expect(confirm).toHaveTextContent('灵感库 2 条视频将去掉该标签')
    await user.click(btn('删除', confirm))
    expect(await screen.findByText('删除失败：无法删除')).toBeVisible()
    await user.click(btn('删除', confirm))
    await waitFor(() => expect(tagsOf('平台&渠道')).not.toContain('AMZ'))
  })
})
