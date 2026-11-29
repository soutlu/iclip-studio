import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PERMISSION } from '@/shared/auth'
import { toast, Toaster } from '@/shared/ui/toast'
import { loginAs, mockAuthUser, mockGovernor } from '@/testing/mocks/handlers'
import { resetMockHitCases } from '@/testing/mocks/hit-cases'
import { mockLibraryVideos } from '@/testing/mocks/library'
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
      <ReferencesRoute
        myUserName="tester"
        onReferenceChange={() => {}}
        onScopeChange={setScope}
        referenceId={null}
        scope={scope}
        tabs={null}
      />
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
const selectAction = async (user: User, tag: string, action: string) => {
  await user.click(btn(`管理${tag}`))
  await user.click(await screen.findByRole('menuitem', { name: action }))
}
const dimNames = () =>
  within(screen.getByRole('region', { name: '管理标签' }))
    .getAllByRole('heading', { level: 3 })
    .map((h) => h.textContent)
const valNames = (dim: string) =>
  within(screen.getByRole('list', { name: `${dim}的标签` }))
    .getAllByRole('button', { name: /^管理/ })
    .map((b) => b.getAttribute('aria-label')?.replace(/^管理/, ''))

beforeEach(() => {
  stubScrollViewport({ role: 'main', name: '资料库' }, { width: 1200, height: 900 })
  resetMockReferences([])
  resetMockHitCases([])
})
afterEach(() => toast.dismiss())

describe('管理标签', () => {
  it('按 libraryTagsManage 权限显隐入口；连续录入下级保焦点并阻断祖先折叠，重名报错保输入', async () => {
    loginAs(mockAuthUser, { permissions: [...mockAuthUser.permissions, PERMISSION.usersManage] })
    const noPerm = await renderWithProviders(<Harness />)
    await screen.findByRole('button', { name: '内容结构：内容结构' })
    expect(screen.queryByRole('button', { name: '管理标签' })).toBeNull()
    noPerm.unmount()

    loginAs(mockAuthUser, {
      permissions: [...mockAuthUser.permissions, PERMISSION.libraryTagsManage],
    })
    resetMockReferences([{ tagIds: [mockTagId('AMZ')] }])
    const posts: unknown[] = []
    server.events.on('request:start', ({ request: req }) => {
      if (req.method === 'POST' && new URL(req.url).pathname === '/api/library-tags') {
        void req
          .clone()
          .json()
          .then((b) => posts.push(b))
      }
    })
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    const panel = await openAdmin(user)

    await user.click(btn('给场景添加标签'))
    const sceneIn = box('场景的标签名称')
    await submit(user, sceneIn, '海边度假')
    await waitFor(() => expect(valNames('场景')).toContain('海边度假'))
    expect(sceneIn).toHaveFocus()
    await user.click(btn('给海边度假添加下级'))
    const subIn = box('海边度假的小类名称')
    await submit(user, subIn, '沙滩')
    await waitFor(() => expect(subIn).toHaveValue(''))
    await submit(user, subIn, '步道')
    await waitFor(() => expect(screen.getByText('步道')).toBeVisible())
    await user.keyboard('{Escape}')
    expect(posts).toEqual([
      { name: '海边度假', parentId: mockTagId('场景'), position: 0 },
      { name: '沙滩', parentId: mockTagId('海边度假'), position: 0 },
      { name: '步道', parentId: mockTagId('海边度假'), position: 1 },
    ])

    const parent = btn('产品展示型')
    await user.click(btn('给360°全景展示添加下级'))
    fireEvent.change(box('360°全景展示的小类名称'), { target: { value: '特写' } })
    await user.click(parent)
    expect(parent).toHaveAttribute('aria-expanded', 'true')
    await user.keyboard('{Escape}')

    await user.click(btn('给平台&渠道添加标签'))
    const dup = box('平台&渠道的标签名称')
    await submit(user, dup, 'AMZ')
    expect(await screen.findByText('添加失败：「平台&渠道」中已有「AMZ」')).toBeVisible()
    expect(dup).toHaveValue('AMZ')
    await user.click(btn('完成', panel))
    expect(await screen.findByRole('article')).toBeVisible()
  })

  it('排序、重命名、新建维度（含失败 Esc），以及维度设置与两库影响删除/409 重试', async () => {
    loginAs(mockGovernor)
    resetMockReferences([
      { tagIds: [mockTagId('AMZ')] },
      { tagIds: [mockTagId('AMZ'), mockTagId('短靴')] },
    ])
    const [video] = mockLibraryVideos()
    if (!video) throw new Error('成片素材为空')
    resetMockHitCases([{ jobId: video.face.jobId, tagIds: [mockTagId('AMZ')] }])
    let patched: unknown = null
    server.events.on('request:start', ({ request: req }) => {
      if (req.method === 'PATCH' && new URL(req.url).pathname.includes('/api/library-tags')) {
        void req
          .clone()
          .json()
          .then((b) => {
            patched = b
          })
      }
    })
    const user = userEvent.setup()
    await renderWithProviders(<Harness />)
    const panel = await openAdmin(user)

    await selectAction(user, 'DTC', '同级上移')
    await waitFor(() => expect(valNames('平台&渠道').slice(0, 2)).toEqual(['DTC', 'AMZ']))
    await selectAction(user, '品类', '同级上移')
    await waitFor(() =>
      expect(dimNames()).toEqual(['品牌', '品类', '平台&渠道', '场景', '内容结构']),
    )
    await selectAction(user, '内容结构', '重命名')
    await submit(user, box('内容结构的新名称'), '视频结构')
    await waitFor(() => expect(dimNames().at(-1)).toBe('视频结构'))

    const addDim = btn('添加维度')
    await user.click(addDim)
    const dimIn = box('维度名称')
    await submit(user, dimIn, '品牌')
    expect(await screen.findByText('添加失败：已有名为「品牌」的维度')).toBeVisible()
    await user.click(dimIn)
    await user.keyboard('{Escape}')
    expect(addDim).toHaveFocus()
    await user.click(addDim)
    await submit(user, box('维度名称'), '服装系列')
    await waitFor(() => expect(dimNames()[0]).toBe('服装系列'))

    await selectAction(user, '场景', '维度设置')
    const cfg = within(screen.getByRole('dialog', { name: '维度设置' }))
    await user.click(cfg.getByRole('switch', { name: 'AI 自动打标' }))
    fireEvent.change(cfg.getByRole('textbox', { name: '判断说明' }), {
      target: { value: '按场景判断' },
    })
    await user.click(cfg.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(patched).toEqual({ autoFill: null, guide: '按场景判断', name: '场景' })

    server.use(
      http.delete(
        '/api/library-tags/:id',
        () => HttpResponse.json({ detail: '无法删除' }, { status: 409 }),
        { once: true },
      ),
    )
    await selectAction(user, 'AMZ', '删除')
    const del = screen.getByRole('dialog', { name: '删除「AMZ」' })
    expect(del).toHaveTextContent('灵感库 2 条、爆款素材库 1 条')
    await user.click(btn('删除', del))
    expect(await screen.findByText('删除失败：无法删除')).toBeVisible()
    await user.click(btn('删除', del))
    await waitFor(() => expect(valNames('平台&渠道')).not.toContain('AMZ'))
    await user.click(btn('完成', panel))
    expect(btn('视频结构：视频结构')).toBeVisible()
  })
})
