import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { MOCK_MISSING_STYLE_NO } from '@/testing/mocks/catalog-styles'
import { addMockTask, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { Task } from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'

type User = ReturnType<typeof userEvent.setup>
type Product = MockTask['products'][number]
type SavedProduct = { styleNo: string; color: string; imageUrls: string[] }

function Harness({ draft }: { draft: Task | undefined }) {
  const [open, setOpen] = useState(true)
  return <TaskEditorDialog draft={draft} onOpenChange={setOpen} open={open} />
}

const setup = async (draft?: Task) => {
  loginAs(mockAuthUser)
  await renderWithProviders(<Harness draft={draft} />)
  return userEvent.setup({ delay: null })
}

const product = (
  styleNo: string,
  color = '',
  imageUrls: string[] = [],
  coverUrl: string | null = null,
): Product => ({ brand: null, color, coverUrl, ct: null, imageUrls, styleNo })

const draftOf = (products: Product[]): Task => {
  const task: MockTask = addMockTask('', {
    businessLine: 'mkt',
    claimedAt: null,
    creator: mockTaskUser(mockAuthUser),
    deadline: '2099-03-01',
    description: '多款展示',
    producer: null,
    products,
    status: 'draft',
    submittedAt: null,
  })
  task.title = null
  return mockTaskOutput(task)
}

const input = () => screen.getByRole('textbox', { name: '款号' })
const tab = (name: string | RegExp) =>
  within(screen.getByRole('group', { name: '商品' })).getByRole('button', { name })
const colorsOf = (styleNo: string) =>
  screen.findByRole('group', { name: `${styleNo} 的颜色，可多选` })
const optionsOf = (group: HTMLElement) =>
  within(group)
    .getAllByRole('checkbox')
    .map((each) => each.getAttribute('aria-label'))
const chosenOf = (group: HTMLElement) =>
  within(group)
    .queryAllByRole('checkbox', { checked: true })
    .map((each) => each.getAttribute('aria-label'))
const color = (group: HTMLElement, name: string) => within(group).getByRole('checkbox', { name })

/** 存成草稿，返回保存下来的各条商品。 */
const save = async (user: User) => {
  let body: Promise<{ products: SavedProduct[] }> | undefined
  server.events.on('request:start', ({ request }) => {
    if (request.method === 'GET' || !new URL(request.url).pathname.startsWith('/api/tasks')) return
    body = request.clone().json() as Promise<{ products: SavedProduct[] }>
  })
  await user.click(screen.getByRole('button', { name: '保存草稿' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  return (await body)?.products ?? []
}
const namesOf = (products: readonly SavedProduct[]) =>
  products.map((each) => `${each.styleNo} ${each.color}`.trim())

const A = 'https://cdn.test/a.png'
const B = 'https://cdn.test/b.png'

describe('选款', () => {
  it('一次粘贴多个：查到的都加入，查不到的留在框里并说明原因；再加一款、原位换一款、移除，保存照这个先后', async () => {
    const user = await setup()
    await user.click(input())
    await user.paste(`sdls26012w，${MOCK_MISSING_STYLE_NO} demo-02`)
    expect(
      await screen.findByText(`商品库里没有款号 ${MOCK_MISSING_STYLE_NO}，请核对款号`),
    ).toBeVisible()
    expect(input()).toHaveValue(MOCK_MISSING_STYLE_NO)
    expect(input()).toHaveAttribute('aria-invalid', 'true')
    expect(tab('SDLS26012W')).toBeVisible()
    expect(tab('DEMO-02')).toBeVisible()

    // Esc 先收起选款，弹窗不关
    await user.keyboard('{Escape}')
    expect(await colorsOf('SDLS26012W')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '再加一款' }))
    await user.type(input(), 'sdkb2307w{Enter}')
    expect(await colorsOf('SDKB2307W')).toBeVisible()
    expect(tab('SDKB2307W')).toHaveAttribute('aria-pressed', 'true')

    await user.click(tab('SDLS26012W'))
    await user.click(screen.getByRole('button', { name: '换一款' }))
    await user.type(input(), 'sdfa24014w{Enter}')
    expect(await colorsOf('SDFA24014W')).toBeVisible()
    await user.click(tab('DEMO-02'))
    await user.click(screen.getByRole('button', { name: '移除 DEMO-02' }))
    expect(await colorsOf('SDFA24014W')).toBeVisible()
    expect(namesOf(await save(user))).toEqual(['SDFA24014W', 'SDKB2307W'])
  })

  it('最近用过的带封面，边输入边筛，点一下就选上；已选的不再列出', async () => {
    const creator = mockTaskUser(mockAuthUser)
    addMockTask('旧单', { creator, products: [product('SDKB2307W', 'BLACK', [], B)] })
    addMockTask('新单', { creator, products: [product('DEMO-02', 'BLACK', [], A)] })
    const user = await setup()
    const recent = await screen.findByRole('group', { name: '最近用过' })
    expect(within(recent).getAllByRole('button')).toHaveLength(2)
    expect(within(recent).getByRole('button', { name: 'DEMO-02' })).toContainHTML(A)
    await user.type(input(), 'sdk')
    expect(within(recent).getAllByRole('button')).toHaveLength(1)
    await user.click(within(recent).getByRole('button', { name: 'SDKB2307W' }))
    expect(await colorsOf('SDKB2307W')).toBeVisible()

    await user.click(screen.getByRole('button', { name: '再加一款' }))
    const rest = screen.getByRole('group', { name: '最近用过' })
    expect(within(rest).queryByRole('button', { name: 'SDKB2307W' })).toBeNull()
  })

  it('商品按颜色计满 20 个后不能再加款、加颜色，换成「不限颜色」仍可以', async () => {
    const rows = Array.from({ length: 19 }, (_, index) => product(`STYLE-${index}`, '不限颜色'))
    const user = await setup(draftOf([product('DEMO-02', 'BLACK'), ...rows]))
    const colors = await colorsOf('DEMO-02')
    expect(screen.queryByRole('button', { name: '再加一款' })).toBeNull()
    expect(color(colors, 'KHAKI')).toBeDisabled()
    await user.click(color(colors, '不限颜色'))
    expect(chosenOf(colors)).toEqual(['不限颜色'])
  })

  it('提交时别的款没选颜色：切到那一款并聚焦颜色', async () => {
    const user = await setup(draftOf([product('SDLS26012W', 'BEIGE'), product('DEMO-02')]))
    await colorsOf('SDLS26012W')
    await user.click(screen.getByRole('button', { name: '提交需求' }))
    expect(screen.getByText('还差颜色')).toBeVisible()
    const colors = await colorsOf('DEMO-02')
    await waitFor(() => expect(color(colors, 'BLACK')).toHaveFocus())
  })
})

describe('颜色', () => {
  it('可多选，按商品库的先后存；「不限颜色」与具体颜色只留一边', async () => {
    const user = await setup()
    await user.type(input(), 'DEMO-02{Enter}')
    const colors = await colorsOf('DEMO-02')
    expect(optionsOf(colors)).toEqual(['BLACK', 'KHAKI', 'NAVY', '不限颜色'])
    expect(chosenOf(colors)).toEqual([])
    await user.click(color(colors, '不限颜色'))
    await user.click(color(colors, 'NAVY'))
    await user.click(color(colors, 'BLACK'))
    expect(chosenOf(colors)).toEqual(['BLACK', 'NAVY'])
    expect(tab('DEMO-02 BLACK、NAVY')).toBeVisible()
    expect(namesOf(await save(user))).toEqual(['DEMO-02 BLACK', 'DEMO-02 NAVY'])
  })

  it('只有一种选法时直接选上：单色款选那个颜色，商品库里没有颜色的选「不限颜色」', async () => {
    const user = await setup()
    await user.type(input(), 'DEMO-01 SBLS2407M{Enter}')
    expect(chosenOf(await colorsOf('DEMO-01'))).toEqual(['BLACK'])
    await user.click(tab(/^SBLS2407M/))
    const colors = await colorsOf('SBLS2407M')
    expect(optionsOf(colors)).toEqual(['不限颜色'])
    expect(chosenOf(colors)).toEqual(['不限颜色'])
    expect(namesOf(await save(user))).toEqual(['DEMO-01 BLACK', 'SBLS2407M 不限颜色'])
  })

  it('颜色读不到时给原因与「重试」，仍可选「不限颜色」；重试读到后列出颜色，选过的还在', async () => {
    server.use(
      http.get(
        '*/api/catalog-images',
        () => HttpResponse.json({ detail: '商品图读取失败' }, { status: 502 }),
        { once: true },
      ),
    )
    const user = await setup(draftOf([product('DEMO-02')]))
    expect(await screen.findByRole('alert')).toHaveTextContent('商品图读取失败')
    const colors = await colorsOf('DEMO-02')
    expect(optionsOf(colors)).toEqual(['不限颜色'])
    await user.click(color(colors, '不限颜色'))

    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('checkbox', { name: 'KHAKI' })).toBeVisible()
    expect(chosenOf(await colorsOf('DEMO-02'))).toEqual(['不限颜色'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('已存的 Beige 对上商品库的 BEIGE，存回去仍是 Beige，产品图跟着颜色走；商品库里没有的颜色列出来可取消', async () => {
    const user = await setup(
      draftOf([product('SDLS26012W', 'Beige', [A]), product('SDLS26012W', 'Red', [B])]),
    )
    const colors = await colorsOf('SDLS26012W')
    expect(optionsOf(colors)).toEqual(['BEIGE', 'OLIVE', 'BLACK', 'Red', '不限颜色'])
    expect(chosenOf(colors)).toEqual(['BEIGE', 'Red'])
    await user.click(color(colors, 'Red'))
    expect(optionsOf(colors)).toEqual(['BEIGE', 'OLIVE', 'BLACK', '不限颜色'])
    await user.click(color(colors, 'BEIGE'))
    await user.click(color(colors, 'OLIVE'))
    await user.click(color(colors, 'BEIGE'))
    expect(await save(user)).toEqual([
      { color: 'Beige', imageUrls: [A], styleNo: 'SDLS26012W' },
      { color: 'OLIVE', imageUrls: [], styleNo: 'SDLS26012W' },
    ])
  })
})
