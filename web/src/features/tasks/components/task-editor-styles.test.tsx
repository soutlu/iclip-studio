import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { MOCK_MISSING_STYLE_NO } from '@/testing/mocks/catalog-styles'
import { addMockTask, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput, mockTasks, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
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
/** 这一款的颜色，等颜色读完。 */
const colorsOf = async (styleNo: string) => {
  const group = await screen.findByRole('group', { name: `${styleNo} 的颜色，可多选` })
  await waitFor(() => expect(within(group).queryByRole('status')).toBeNull())
  return group
}
const optionsOf = (group: HTMLElement) =>
  within(group)
    .getAllByRole('checkbox')
    .map((each) => each.getAttribute('aria-label'))
const chosenOf = (group: HTMLElement) =>
  within(group)
    .queryAllByRole('checkbox', { checked: true })
    .map((each) => each.getAttribute('aria-label'))
const color = (group: HTMLElement, name: string) => within(group).getByRole('checkbox', { name })
const colorInput = (group: HTMLElement) => within(group).getByRole('textbox', { name: '颜色' })
const anyColor = (group: HTMLElement) => within(group).getByRole('button', { name: '不限颜色' })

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

  it('商品按颜色计满 20 个后不能再加款、选颜色、填颜色，换成「不限颜色」仍可以', async () => {
    const rows = Array.from({ length: 19 }, (_, index) => product(`STYLE-${index}`, '不限颜色'))
    const user = await setup(draftOf([product('DEMO-02', 'BLACK'), ...rows]))
    const colors = await colorsOf('DEMO-02')
    expect(screen.queryByRole('button', { name: '再加一款' })).toBeNull()
    expect(color(colors, 'KHAKI')).toBeDisabled()
    await user.type(colorInput(colors), 'WINE RED{Enter}')
    expect(within(colors).getByText('商品按颜色计，最多 20 个')).toBeVisible()
    expect(chosenOf(colors)).toEqual(['BLACK'])
    // 加不进去的颜色还在框里时不切走，免得填的字丢了
    await user.click(tab(/^STYLE-3 /))
    expect(tab(/^DEMO-02/)).toHaveAttribute('aria-pressed', 'true')
    expect(within(colors).getByText('商品按颜色计，最多 20 个')).toBeVisible()
    expect(colorInput(colors)).toHaveValue('WINE RED')

    await user.click(anyColor(colors))
    expect(anyColor(colors)).toHaveAttribute('aria-pressed', 'true')
    expect(chosenOf(colors)).toEqual([])
    expect(colorInput(colors)).toHaveValue('')
  })

  it('提交时别的款没选颜色：切到那一款并聚焦颜色，商品库里没有颜色的聚焦输入框', async () => {
    const user = await setup(draftOf([product('SBLS2407M'), product('DEMO-02')]))
    await user.click(tab('DEMO-02'))
    await user.click(screen.getByRole('button', { name: '提交需求' }))
    expect(screen.getByText('还差颜色')).toBeVisible()
    const typed = colorInput(await colorsOf('SBLS2407M'))
    await waitFor(() => expect(typed).toHaveFocus())
    expect(typed).toHaveAttribute('aria-invalid', 'true')

    // 没按回车就提交，填好的颜色照样加上，接着指出下一款
    await user.type(typed, 'TAN')
    await user.click(screen.getByRole('button', { name: '提交需求' }))
    const colors = await colorsOf('DEMO-02')
    await waitFor(() => expect(color(colors, 'BLACK')).toHaveFocus())
    await user.click(tab(/^SBLS2407M/))
    expect(chosenOf(await colorsOf('SBLS2407M'))).toEqual(['TAN'])
  })
})

describe('颜色', () => {
  it('可多选，按商品库的先后存；「不限颜色」与具体颜色只留一边', async () => {
    const user = await setup()
    await user.type(input(), 'DEMO-02{Enter}')
    const colors = await colorsOf('DEMO-02')
    expect(optionsOf(colors)).toEqual(['BLACK', 'KHAKI', 'NAVY'])
    expect(chosenOf(colors)).toEqual([])
    await user.click(anyColor(colors))
    expect(tab('DEMO-02 不限颜色')).toBeVisible()
    await user.click(color(colors, 'NAVY'))
    expect(anyColor(colors)).toHaveAttribute('aria-pressed', 'false')
    await user.click(color(colors, 'BLACK'))
    expect(chosenOf(colors)).toEqual(['BLACK', 'NAVY'])
    expect(tab('DEMO-02 BLACK、NAVY')).toBeVisible()
    expect(namesOf(await save(user))).toEqual(['DEMO-02 BLACK', 'DEMO-02 NAVY'])
  })

  it('商品库里没有的颜色填进输入框：可一次多个，已有的只选上、不重复加；取消后移除', async () => {
    const user = await setup()
    await user.type(input(), 'DEMO-02{Enter}')
    const colors = await colorsOf('DEMO-02')
    await user.type(colorInput(colors), 'WINE RED、navy，wine red；TAN{Enter}')
    expect(colorInput(colors)).toHaveValue('')
    expect(optionsOf(colors)).toEqual(['BLACK', 'KHAKI', 'NAVY', 'WINE RED', 'TAN'])
    expect(chosenOf(colors)).toEqual(['NAVY', 'WINE RED', 'TAN'])
    await user.click(color(colors, 'TAN'))
    expect(optionsOf(colors)).toEqual(['BLACK', 'KHAKI', 'NAVY', 'WINE RED'])

    await user.type(colorInput(colors), `${'长'.repeat(51)}{Enter}`)
    expect(within(colors).getByText('一个颜色最多 50 个字')).toBeVisible()
    await user.clear(colorInput(colors))
    // 没按回车就去加下一款、没按回车就保存，填好的都算数
    await user.type(colorInput(colors), 'OLIVE')
    await user.click(screen.getByRole('button', { name: '再加一款' }))
    await user.type(input(), 'DEMO-01{Enter}')
    await user.type(colorInput(await colorsOf('DEMO-01')), 'IVORY')
    expect(namesOf(await save(user))).toEqual([
      'DEMO-02 NAVY',
      'DEMO-02 WINE RED',
      'DEMO-02 OLIVE',
      'DEMO-01 BLACK',
      'DEMO-01 IVORY',
    ])
  })

  it('只填了颜色、没按回车就关闭，也自动存进草稿', async () => {
    const draft = draftOf([product('DEMO-02', 'BLACK')])
    const user = await setup(draft)
    await user.type(colorInput(await colorsOf('DEMO-02')), 'WINE RED')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const stored = mockTasks.find((task) => task.id === draft.id)
    expect(stored?.products.map((each) => each.color)).toEqual(['BLACK', 'WINE RED'])
  })

  it('单色款直接选上那个颜色；商品库里没有颜色的不代选，光标进输入框', async () => {
    const user = await setup()
    await user.type(input(), 'DEMO-01{Enter}')
    expect(chosenOf(await colorsOf('DEMO-01'))).toEqual(['BLACK'])
    await user.click(screen.getByRole('button', { name: '再加一款' }))
    await user.type(input(), 'SBLS2407M{Enter}')
    const colors = await colorsOf('SBLS2407M')
    expect(within(colors).queryAllByRole('checkbox')).toEqual([])
    expect(anyColor(colors)).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(colorInput(colors)).toHaveFocus())
    expect(namesOf(await save(user))).toEqual(['DEMO-01 BLACK', 'SBLS2407M'])
  })

  it('颜色读不到时给原因与「重试」，仍可填颜色；重试读到后列出颜色，填过的还在', async () => {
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
    await user.type(colorInput(colors), 'khaki、TAN{Enter}')
    expect(chosenOf(colors)).toEqual(['khaki', 'TAN'])

    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('checkbox', { name: 'KHAKI' })).toBeChecked()
    expect(chosenOf(await colorsOf('DEMO-02'))).toEqual(['KHAKI', 'TAN'])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('已存的 Beige 对上商品库的 BEIGE，存回去仍是 Beige，产品图跟着颜色走；商品库里没有的颜色列出来可取消', async () => {
    const user = await setup(
      draftOf([product('SDLS26012W', 'Beige', [A]), product('SDLS26012W', 'Red', [B])]),
    )
    const colors = await colorsOf('SDLS26012W')
    expect(optionsOf(colors)).toEqual(['BEIGE', 'OLIVE', 'BLACK', 'Red'])
    expect(chosenOf(colors)).toEqual(['BEIGE', 'Red'])
    await user.click(color(colors, 'Red'))
    expect(optionsOf(colors)).toEqual(['BEIGE', 'OLIVE', 'BLACK'])
    await user.click(color(colors, 'BEIGE'))
    await user.click(color(colors, 'OLIVE'))
    await user.click(color(colors, 'BEIGE'))
    expect(await save(user)).toEqual([
      { color: 'Beige', imageUrls: [A], styleNo: 'SDLS26012W' },
      { color: 'OLIVE', imageUrls: [], styleNo: 'SDLS26012W' },
    ])
  })
})
