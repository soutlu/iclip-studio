import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Toaster } from '@/shared/ui/toast'
import { MOCK_MISSING_STYLE_NO } from '@/testing/mocks/catalog-styles'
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
const images = (index: number) =>
  within(editor()).getByRole('group', { name: `第 ${index} 款商品的产品图` })
const saveDraft = (user: User) => user.click(screen.getByRole('button', { name: '保存草稿' }))
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const openGallery = async (user: User, index: number) => {
  await user.click(within(images(index)).getByRole('button', { name: '图库选图' }))
  return screen.findByRole('dialog', { name: `从图库选第 ${index} 款商品的产品图` })
}
const viewButtons = (index: number) =>
  within(images(index)).queryAllByRole('button', { name: /^查看/ })
const pressed = (group: HTMLElement) =>
  within(group)
    .getAllByRole('button')
    .filter((each) => each.getAttribute('aria-pressed') === 'true')
    .map((each) => each.getAttribute('aria-label') ?? each.textContent)
const shown = (picker: HTMLElement) =>
  within(picker)
    .getAllByRole('button', { name: /^DEMO-02-\d+$/ })
    .map((each) => each.getAttribute('aria-label'))

const A = 'https://cdn.test/a.png'
const B = 'https://cdn.test/b.png'
const C = 'https://cdn.test/c.png'

describe('款号', () => {
  it('新增款并输入款号、切换、原地改款号转大写、移除；保存的顺序就是胶囊的顺序', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(screen.getByRole('textbox', { name: '第 1 款商品的款号' }), 'sdls26012w{Enter}')
    expect(tab('SDLS26012W')).toHaveFocus()
    // 只剩一款时不能移除
    expect(screen.queryByRole('button', { name: '移除第 1 款商品' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '添加款号' }))
    await user.type(screen.getByRole('textbox', { name: '第 2 款商品的款号' }), 'demo-01{Enter}')
    await user.click(screen.getByRole('button', { name: '添加款号' }))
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

    // 没填款号的款一直是输入框，旁边的 × 移除它
    await user.click(screen.getByRole('button', { name: '添加款号' }))
    expect(screen.getByRole('textbox', { name: '第 4 款商品的款号' })).toHaveFocus()
    await user.click(screen.getByRole('button', { name: '移除第 4 款商品' }))
    expect(screen.queryByRole('textbox', { name: '第 4 款商品的款号' })).toBeNull()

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

  it('到 20 款后不能再加，并说明上限', async () => {
    const products = Array.from({ length: 20 }, (_, index) => product(`STYLE-${index}`))
    const user = await setup(draftOf(products))
    const add = screen.getByRole('button', { name: '添加款号' })
    expect(add).toHaveAttribute('aria-disabled', 'true')
    await user.hover(add)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('最多 20 款商品')
    await user.click(add)
    expect(screen.queryByRole('textbox', { name: '第 21 款商品的款号' })).toBeNull()
  })

  it('提交时别的款没填款号：切到那一款、标出错误并聚焦输入框，不发请求', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', '不限颜色'), product('', '不限颜色')]))
    expect(tab('SBLS2407M')).toHaveAttribute('aria-current', 'true')
    await user.click(screen.getByRole('button', { name: '提交需求' }))

    expect(screen.getByText('第 2 款商品：请填写款号')).toBeVisible()
    const input = screen.getByRole('textbox', { name: '第 2 款商品的款号' })
    expect(input).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(input).toHaveFocus())
    expect(images(2)).toBeVisible()
    expect(sent).toEqual([])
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

  it('商品库里没有这款的颜色时只能选「不限颜色」，没有输入框', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M')]))
    const colors = await screen.findByRole('radiogroup', { name: '第 1 款商品的颜色' })
    expect(optionsOf(colors)).toEqual(['不限颜色'])
    expect(screen.getByText('商品库里没有这款的颜色')).toBeVisible()
    expect(screen.queryByRole('textbox', { name: '第 1 款商品的颜色' })).toBeNull()
    await user.click(within(colors).getByRole('radio', { name: '不限颜色' }))
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent))[0]?.color).toBe('不限颜色')
  })

  it('颜色读不到时给原因与「重试」，仍可选「不限颜色」；重试读到后列出颜色', async () => {
    server.use(
      http.get(
        '*/api/catalog-images',
        () => HttpResponse.json({ detail: '商品图读取失败' }, { status: 502 }),
        { once: true },
      ),
    )
    const user = await setup(draftOf([product('DEMO-02')]))
    expect(await screen.findByRole('alert')).toHaveTextContent('商品图读取失败')
    const colors = screen.getByRole('radiogroup', { name: '第 1 款商品的颜色' })
    expect(optionsOf(colors)).toEqual(['不限颜色'])
    await user.click(within(colors).getByRole('radio', { name: '不限颜色' }))
    expect(within(colors).getByRole('radio', { name: '不限颜色' })).toBeChecked()

    // 重试时先回到读取中的骨架，读到后重新列出
    await user.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('radio', { name: 'Khaki' })).toBeVisible()
    const loaded = screen.getByRole('radiogroup', { name: '第 1 款商品的颜色' })
    expect(optionsOf(loaded)).toEqual(['Black', 'Khaki', 'Navy', '不限颜色'])
    expect(screen.queryByRole('alert')).toBeNull()
    expect(within(loaded).getByRole('radio', { name: '不限颜色' })).toBeChecked()
  })

  it('已存的 Beige 对上图库的 BEIGE 显示为选中，存回去仍是 Beige；对不上的不选中并提示重新选择', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SDLS26012W', 'Beige'), product('DEMO-01', 'Red')]))
    expect(await screen.findByRole('radio', { name: 'Beige' })).toBeChecked()
    expect(screen.queryByText('请重新选择颜色')).toBeNull()

    await user.click(tab('DEMO-01'))
    const colors = await screen.findByRole('radiogroup', { name: '第 2 款商品的颜色' })
    expect(optionsOf(colors)).toEqual(['Black', '不限颜色'])
    expect(within(colors).queryByRole('radio', { checked: true })).toBeNull()
    expect(colors).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('请重新选择颜色')).toBeVisible()

    await user.click(within(colors).getByRole('radio', { name: 'Black' }))
    expect(screen.queryByText('请重新选择颜色')).toBeNull()
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent)).map((each) => each.color)).toEqual(['Beige', 'BLACK'])
  })

  it('不选颜色不能提交：切到缺颜色的那一款、标出错误并聚焦颜色，不发请求', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', '不限颜色'), product('DEMO-01')]))
    expect(tab('SBLS2407M')).toHaveAttribute('aria-current', 'true')
    await user.click(screen.getByRole('button', { name: '提交需求' }))

    await waitFor(() => expect(tab('DEMO-01')).toHaveAttribute('aria-current', 'true'))
    expect(tab('DEMO-01')).toHaveAccessibleDescription('请选择颜色')
    const colors = await screen.findByRole('radiogroup', { name: '第 2 款商品的颜色' })
    expect(colors).toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(colors).toContainElement(document.activeElement as HTMLElement))
    expect(sent).toEqual([])
  })
})

describe('品牌与 CT', () => {
  const factsRetry = { description: '品牌与 CT 读取失败', name: '重试' } as const

  it('读不到时在品牌与 CT 的位置给原因与「重试」；重试读到后显示品牌与 CT', async () => {
    let failing = true
    server.use(
      http.get('*/api/catalog-styles', () =>
        failing ? HttpResponse.json({ detail: '品牌与 CT 读取失败' }, { status: 502 }) : undefined,
      ),
      // 颜色也读不到，页面上同时有两个「重试」
      http.get('*/api/catalog-images', () =>
        HttpResponse.json({ detail: '商品图读取失败' }, { status: 502 }),
      ),
    )
    const user = await setup(draftOf([product('SDLS26012W')]))
    expect(
      await screen.findByRole('button', { description: '商品图读取失败', name: '重试' }),
    ).toBeVisible()
    const retry = await screen.findByRole('button', factsRetry)
    expect(screen.getAllByRole('alert').map((each) => each.textContent)).toContain(
      '品牌与 CT 读取失败',
    )

    failing = false
    await user.click(retry)
    expect(await screen.findByText('DREAM PAIRS · DPC')).toBeVisible()
    expect(screen.queryByRole('button', factsRetry)).toBeNull()
    expect(screen.queryByText('品牌与 CT 读取失败')).toBeNull()
  })

  it('商品库里没有这个款号时在品牌与 CT 的位置给出接口那句话，没有「重试」', async () => {
    const user = await setup()
    await user.type(
      screen.getByRole('textbox', { name: '第 1 款商品的款号' }),
      `${MOCK_MISSING_STYLE_NO.toLowerCase()}{Enter}`,
    )
    expect((await screen.findByRole('alert')).textContent).toBe(
      `商品库里没有款号 ${MOCK_MISSING_STYLE_NO}，请核对款号`,
    )
    // 颜色那一行照旧：这款没有商品图，只能选「不限颜色」
    expect(await screen.findByText('商品库里没有这款的颜色')).toBeVisible()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('接口未配置时不提示，也不显示品牌与 CT', async () => {
    let looked = false
    server.use(
      http.get('*/api/catalog-styles', () => {
        looked = true
        return HttpResponse.json(
          { code: 'catalog_style_unconfigured', detail: '未配置品牌与 CT 查询' },
          { status: 409 },
        )
      }),
    )
    await setup(draftOf([product('SDLS26012W')]))
    await waitFor(() => expect(looked).toBe(true))
    // 商品图的桩有延时，颜色出来时款号资料的答复已经处理完
    expect(await screen.findByRole('radio', { name: 'Beige' })).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(screen.queryByText(/DREAM PAIRS/)).toBeNull()
  })
})

describe('产品图', () => {
  const cover = () => within(images(1)).getByRole('button', { name: '查看第 1 款商品的产品图 1' })

  it('第一张是首图；设为首图、移除首图后请求里的顺序跟着变', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', 'Black', [A, B, C])]))
    expect(cover()).toContainHTML('a.png')
    expect(within(images(1)).getByRole('img', { name: '首图' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: '将第 1 款商品的产品图 3 设为首图' }))
    expect(cover()).toContainHTML('c.png')
    await user.click(screen.getByRole('button', { name: '移除第 1 款商品的产品图 1' }))
    expect(cover()).toContainHTML('a.png')
    expect(viewButtons(1)).toHaveLength(2)
    await saveDraft(user)
    await closed()
    expect((await productsSaved(sent))[0]?.imageUrls).toEqual([A, B])
  })

  it('点小图放大', async () => {
    const user = await setup(draftOf([product('SBLS2407M', 'Black', [A, B])]))
    await user.click(within(images(1)).getByRole('button', { name: '查看第 1 款商品的产品图 2' }))
    expect(await screen.findByRole('dialog', { name: '第 1 款商品的产品图 2' })).toBeVisible()
  })

  it('没有图时只有「上传图片」和「图库选图」两个入口', async () => {
    await setup(draftOf([product('SBLS2407M')]))
    expect(viewButtons(1)).toEqual([])
    expect(
      within(images(1))
        .getAllByRole('button')
        .map((each) => each.textContent),
    ).toEqual(['上传图片或拖到这里', '图库选图'])
  })

  it('从电脑上传：可多选，按选的先后加入', async () => {
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
    const sent = recordWrites()
    const user = await setup(draftOf([product('SBLS2407M', 'Black')]))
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

describe('图库选图', () => {
  it('列当前款号的商品图；点图转存后加入并标为选中，再点移出', async () => {
    const sent = recordWrites()
    const user = await setup(draftOf([product('DEMO-01', 'Black')]))
    const picker = await openGallery(user, 1)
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

  it('多个颜色时可按颜色多选筛，默认「全部」；选回「全部」清掉所选颜色', async () => {
    const user = await setup(draftOf([product('DEMO-02', 'Khaki')]))
    const picker = await openGallery(user, 1)
    await within(picker).findByRole('button', { name: 'DEMO-02-1' })
    const filter = within(picker).getByRole('toolbar', { name: '按颜色筛选' })
    expect(pressed(filter)).toEqual(['全部'])
    expect(shown(picker)).toEqual(['DEMO-02-1', 'DEMO-02-2', 'DEMO-02-3', 'DEMO-02-4'])

    await user.click(within(filter).getByRole('button', { name: 'Khaki' }))
    expect(pressed(filter)).toEqual(['Khaki'])
    expect(shown(picker)).toEqual(['DEMO-02-3'])
    await user.click(within(filter).getByRole('button', { name: 'Navy' }))
    expect(pressed(filter)).toEqual(['Khaki', 'Navy'])
    expect(shown(picker)).toEqual(['DEMO-02-3', 'DEMO-02-4'])

    await user.click(within(filter).getByRole('button', { name: '全部' }))
    expect(pressed(filter)).toEqual(['全部'])
    expect(shown(picker)).toHaveLength(4)
  })

  it('只有一种颜色时不显示筛选；没填款号时提示先填款号', async () => {
    const user = await setup(draftOf([product('DEMO-01'), product('')]))
    let picker = await openGallery(user, 1)
    await within(picker).findByRole('button', { name: 'DEMO-01-1' })
    expect(within(picker).queryByRole('toolbar', { name: '按颜色筛选' })).toBeNull()
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('textbox', { name: '第 2 款商品的款号' }))
    picker = await openGallery(user, 2)
    expect(within(picker).getByRole('status')).toHaveTextContent('填写款号后可从图库选图')
  })

  it('满 16 张后没选的商品图不能再点，「上传图片」也不能点', async () => {
    const urls = Array.from({ length: 15 }, (_, index) => `https://cdn.test/${index}.png`)
    const user = await setup(draftOf([product('DEMO-01', 'Black', urls)]))
    const picker = await openGallery(user, 1)
    await user.click(await within(picker).findByRole('button', { name: 'DEMO-01-1' }))

    await waitFor(() => expect(viewButtons(1)).toHaveLength(16))
    expect(within(picker).getByRole('button', { name: 'DEMO-01-1' })).toBeEnabled()
    expect(within(picker).getByRole('button', { name: 'DEMO-01-2' })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(within(images(1)).getByRole('button', { name: /^上传图片/ })).toBeDisabled()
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
    const picker = await openGallery(user, 1)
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
