import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { Task } from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'

type User = ReturnType<typeof userEvent.setup>
type Product = MockTask['products'][number]
type Sent = { path: string; body: Promise<Record<string, unknown>> }

function Harness({ draft }: { draft: Task | undefined }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <TaskEditorDialog draft={draft} onOpenChange={setOpen} open={open} />
      <Toaster />
    </>
  )
}

const setup = async (draft?: Task) => {
  loginAs(mockAuthUser)
  await renderWithProviders(<Harness draft={draft} />)
  return userEvent.setup({ delay: null })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** 记下需求单与商品图转存的写请求。 */
const recordWrites = () => {
  const sent: Sent[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method === 'GET') return
    if (!pathname.startsWith('/api/tasks') && !pathname.startsWith('/api/catalog-images')) return
    sent.push({
      body: request
        .clone()
        .text()
        .then((text) => (text === '' ? {} : (JSON.parse(text) as Record<string, unknown>))),
      path: `${request.method} ${pathname}`,
    })
  })
  return sent
}
const productsSaved = async (sent: readonly Sent[]) => {
  const write = sent.findLast(
    (each) => each.path.startsWith('POST /api/tasks') || each.path.startsWith('PUT /api/tasks'),
  )
  return ((await write?.body)?.['products'] ?? []) as {
    styleNo: string
    color: string
    imageUrls: string[]
  }[]
}

const product = (styleNo: string, color = '', imageUrls: string[] = []): Product => ({
  brand: null,
  color,
  coverUrl: null,
  ct: null,
  imageUrls,
  styleNo,
})

const draftOf = (products: Product[]): Task => {
  const task: MockTask = addMockTask('', {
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

const editor = () =>
  screen.queryByRole('dialog', { name: '编辑草稿' }) ??
  screen.getByRole('dialog', { name: '新建需求单' })
const tab = (styleNo: string) =>
  within(editor()).getByRole('button', { name: new RegExp(`^${styleNo}，第 \\d+ 款商品`) })
const wall = (index: number) =>
  within(editor()).getByRole('group', { name: `第 ${index} 款商品的产品图` })
const saveDraft = (user: User) => user.click(screen.getByRole('button', { name: '保存草稿' }))
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const openPicker = async (user: User, index: number) => {
  await user.click(
    within(wall(index)).getByRole('button', { name: `添加第 ${index} 款商品的产品图` }),
  )
  return screen.findByRole('dialog', { name: `添加第 ${index} 款商品的产品图` })
}
const viewButtons = (index: number) =>
  within(wall(index)).queryAllByRole('button', { name: /^查看/ })

const A = 'https://cdn.test/a.png'
const B = 'https://cdn.test/b.png'
const C = 'https://cdn.test/c.png'

describe('款号胶囊', () => {
  it('新增款并输入款号、切换、原地改款号转大写、移除；保存的顺序就是胶囊的顺序', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(screen.getByRole('textbox', { name: '第 1 款商品的款号' }), 'sdls26012w{Enter}')
    expect(tab('SDLS26012W')).toHaveFocus()
    // 只剩一款时不能移除
    expect(screen.queryByRole('button', { name: '移除第 1 款商品' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '添加商品' }))
    await user.type(screen.getByRole('textbox', { name: '第 2 款商品的款号' }), 'demo-01{Enter}')
    await user.click(screen.getByRole('button', { name: '添加商品' }))
    await user.type(screen.getByRole('textbox', { name: '第 3 款商品的款号' }), 'demo-02{Enter}')
    expect(tab('DEMO-02')).toHaveAttribute('aria-current', 'true')

    await user.click(tab('SDLS26012W'))
    expect(tab('SDLS26012W')).toHaveAttribute('aria-current', 'true')
    expect(tab('DEMO-02')).not.toHaveAttribute('aria-current')
    await user.click(screen.getByRole('button', { name: '修改第 1 款商品的款号' }))
    const input = screen.getByRole('textbox', { name: '第 1 款商品的款号' })
    await user.clear(input)
    await user.type(input, ' sbls2407m {Enter}')
    expect(tab('SBLS2407M')).toBeVisible()

    // 刚加出来没填的款，Esc 就丢掉
    await user.click(screen.getByRole('button', { name: '添加商品' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox', { name: '第 4 款商品的款号' })).toBeNull()
    expect(editor()).toBeVisible()

    await user.click(tab('DEMO-01'))
    await user.click(screen.getByRole('button', { name: '移除第 2 款商品' }))
    expect(tab('DEMO-02')).toHaveAttribute('aria-current', 'true')
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent)).map((each) => each.styleNo)).toEqual([
      'SBLS2407M',
      'DEMO-02',
    ])
  })

  it('到 20 款后不能再加', async () => {
    const products = Array.from({ length: 20 }, (_, index) => product(`STYLE-${index}`))
    await setup(draftOf(products))
    expect(screen.getByRole('button', { name: '添加商品' })).toBeDisabled()
  })
})

describe('图墙', () => {
  const cover = () => within(wall(1)).getByRole('button', { name: '查看第 1 款商品的产品图 1' })

  it('左侧大图是第一张；设为首图、移除封面后请求里的顺序跟着变', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', 'Black', [A, B, C])]))
    expect(cover()).toContainHTML('a.png')

    await user.click(screen.getByRole('button', { name: '将第 1 款商品的产品图 3 设为首图' }))
    expect(cover()).toContainHTML('c.png')
    await user.click(screen.getByRole('button', { name: '移除第 1 款商品的产品图 1' }))
    expect(cover()).toContainHTML('a.png')
    expect(viewButtons(1)).toHaveLength(2)
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent))[0]?.imageUrls).toEqual([A, B])
  })

  it('没有图时只有一个「+」；商品图库有图时左侧是降权的默认封面，点它就是添加', async () => {
    const user = await setup(
      draftOf([product('SBLS2407M', 'Black'), product('SDLS26012W', 'Beige')]),
    )
    expect(within(wall(1)).getAllByRole('button', { name: /^添加/ })).toHaveLength(1)
    expect(within(wall(1)).queryByText('默认')).toBeNull()

    await user.click(tab('SDLS26012W'))
    const fallback = await within(wall(2)).findByText('默认')
    const add = within(wall(2)).getByRole('button', { name: '添加第 2 款商品的产品图' })
    expect(add).toContainElement(fallback)
    expect(within(wall(2)).getAllByRole('button', { name: /^添加/ })).toHaveLength(1)
    await user.click(add)
    expect(await screen.findByRole('dialog', { name: '添加第 2 款商品的产品图' })).toBeVisible()
  })
})

describe('颜色', () => {
  const optionsOf = (group: HTMLElement) =>
    within(group)
      .getAllByRole('radio')
      .map((each) => each.textContent)

  it('图库有颜色时是单选小标签（含不限颜色），选中的颜色进请求', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('DEMO-02')]))
    const colors = await screen.findByRole('radiogroup', { name: '第 1 款商品的颜色' })
    expect(optionsOf(colors)).toEqual(['Black', 'Khaki', 'Navy', '不限颜色'])
    await user.click(within(colors).getByRole('radio', { name: 'Khaki' }))
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent))[0]?.color).toBe('KHAKI')
  })

  it('图库查不到时是输入框', async () => {
    await setup(draftOf([product('SBLS2407M', 'Black')]))
    expect(await screen.findByRole('textbox', { name: '第 1 款商品的颜色' })).toHaveValue('Black')
    expect(screen.queryByRole('radiogroup', { name: '第 1 款商品的颜色' })).toBeNull()
  })

  it('已存的 Beige 对上图库的 BEIGE 显示为选中，存回去仍是 Beige；对不上的另成一项选中', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SDLS26012W', 'Beige'), product('DEMO-01', 'Red')]))
    expect(await screen.findByRole('radio', { name: 'Beige' })).toBeChecked()

    await user.click(tab('DEMO-01'))
    const colors = await screen.findByRole('radiogroup', { name: '第 2 款商品的颜色' })
    expect(optionsOf(colors)).toEqual(['Black', 'Red', '不限颜色'])
    expect(within(colors).getByRole('radio', { name: 'Red' })).toBeChecked()
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent)).map((each) => each.color)).toEqual(['Beige', 'Red'])
  })
})

describe('选图弹层', () => {
  it('打开时带入当前款号；点图转存后进图墙并打 ✓，再点移出', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('DEMO-01', 'Black')]))
    const picker = await openPicker(user, 1)
    expect(within(picker).getByRole('textbox', { name: '款号' })).toHaveValue('DEMO-01')
    const first = await within(picker).findByRole('button', { name: 'DEMO-01-1' })
    await user.click(first)

    await waitFor(() => expect(viewButtons(1)).toHaveLength(1))
    expect(first).toHaveAttribute('aria-pressed', 'true')
    expect(tab('DEMO-01')).toHaveAccessibleName(/1 张产品图$/)
    await user.click(first)
    expect(viewButtons(1)).toHaveLength(0)
    expect(first).toHaveAttribute('aria-pressed', 'false')
    expect(sent.map((each) => each.path)).toEqual(['POST /api/catalog-images:import'])
  })

  it('多色款默认选中与这一款颜色对得上的一项；改搜其他款号选的图也进当前款', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SDKB2307W', 'Brown')]))
    let picker = await openPicker(user, 1)
    expect(await within(picker).findByRole('radio', { name: 'Brown' })).toBeChecked()
    await user.keyboard('{Escape}')

    picker = await openPicker(user, 1)
    const search = within(picker).getByRole('textbox', { name: '款号' })
    await user.clear(search)
    await user.type(search, 'DEMO-01{Enter}')
    await user.click(await within(picker).findByRole('button', { name: 'DEMO-01-2' }))
    await waitFor(() => expect(viewButtons(1)).toHaveLength(1))
    expect(await sent[0]?.body).toEqual({
      path: '/catalog-images/ERP/demo/demo-01-b.webp',
      styleNo: 'DEMO-01',
    })
    await user.keyboard('{Escape}')
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent))[0]?.imageUrls).toEqual([
      expect.stringMatching(/\/backpack.*\.webp$/),
    ])
  })

  it('满 16 张后没选的商品图不能再点，「+」也没有了', async () => {
    const urls = Array.from({ length: 15 }, (_, index) => `https://cdn.test/${index}.png`)
    const user = await setup(draftOf([product('DEMO-01', 'Black', urls)]))
    const picker = await openPicker(user, 1)
    await user.click(await within(picker).findByRole('button', { name: 'DEMO-01-1' }))

    await waitFor(() => expect(viewButtons(1)).toHaveLength(16))
    expect(within(picker).getByRole('button', { name: 'DEMO-01-1' })).toBeEnabled()
    expect(within(picker).getByRole('button', { name: 'DEMO-01-2' })).toBeDisabled()
    expect(within(picker).getByRole('button', { name: '从电脑上传' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(within(wall(1)).queryByRole('button', { name: /^添加/ })).toBeNull()
  })

  it('从电脑上传：可多选，按选的先后进图墙', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', 'Black')]))
    const picker = await openPicker(user, 1)
    await user.click(within(picker).getByRole('button', { name: '从电脑上传' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^添加/ })).toBeNull())
    await user.upload(screen.getByLabelText('上传第 1 款商品的产品图'), [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['b'], 'b.png', { type: 'image/png' }),
    ])

    await waitFor(() => expect(viewButtons(1)).toHaveLength(2))
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent))[0]?.imageUrls).toEqual([
      expect.stringMatching(/^http:\/\/localhost\/mock-oss\//),
      expect.stringMatching(/^http:\/\/localhost\/mock-oss\//),
    ])
  })
})

describe('切换款号时', () => {
  it('提交时别的款缺颜色：切到那一款、标出错误并聚焦颜色，不发请求', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', 'Black'), product('DEMO-01')]))
    expect(tab('SBLS2407M')).toHaveAttribute('aria-current', 'true')
    await user.click(screen.getByRole('button', { name: '提交需求' }))

    await waitFor(() => expect(tab('DEMO-01')).toHaveAttribute('aria-current', 'true'))
    expect(tab('DEMO-01')).toHaveAccessibleDescription('请选择或填写颜色')
    const colors = await screen.findByRole('radiogroup', { name: '第 2 款商品的颜色' })
    expect(colors).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(colors).toContainElement(document.activeElement as HTMLElement))
    expect(sent).toEqual([])
  })

  it('转存慢时切到别的款：结果仍落到原来那款且先点的在前，忙的标记会清', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => void (release = resolve))
    server.use(
      http.post(
        /\/api\/catalog-images:import$/,
        async () => {
          await held
          return undefined
        },
        { once: true },
      ),
    )
    const sent = recordWrites()
    const user = await setup(draftOf([product('DEMO-01', 'Black'), product('SBLS2407M', 'Black')]))
    const picker = await openPicker(user, 1)
    await user.click(await within(picker).findByRole('button', { name: 'DEMO-01-1' }))
    await user.click(within(picker).getByRole('button', { name: 'DEMO-01-2' }))
    await user.keyboard('{Escape}')
    await user.click(tab('SBLS2407M'))

    expect(screen.getByRole('status')).toHaveTextContent('产品图添加中')
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '提交需求' })).toBeDisabled()
    release()
    await waitFor(() => expect(screen.getByRole('button', { name: '保存草稿' })).toBeEnabled())
    expect(tab('DEMO-01')).toHaveAccessibleName(/2 张产品图$/)
    expect(viewButtons(2)).toHaveLength(0)

    await saveDraft(user)
    await closed()
    const [first, second] = await productsSaved(sent)
    expect(first?.imageUrls).toEqual([
      expect.stringMatching(/\/apparel.*\.webp$/),
      expect.stringMatching(/\/backpack.*\.webp$/),
    ])
    expect(second?.imageUrls).toEqual([])
  })
})
