import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useUser } from '@/shared/auth'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockDelivery, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { TaskCreationStarter } from '../task-creation'
import { DEFAULT_TASK_LIST } from '../tasks.api'
import { TasksRoute } from './tasks-route'

type Product = MockTask['products'][number]

const creation = (): TaskCreationStarter => ({
  agents: {
    error: null,
    items: [{ id: 'replica', name: '完全复刻' }],
    pending: false,
    retry: () => {},
  },
  start: vi.fn(() => Promise.resolve()),
})

function Harness({ taskId }: { taskId: string }) {
  const [list, setList] = useState(DEFAULT_TASK_LIST)
  const [expanded, setExpanded] = useState<string | null>(taskId)
  const [starter] = useState(creation)
  if (useUser().data === undefined) return null
  return (
    <>
      <TasksRoute
        creation={starter}
        expanded={expanded}
        list={list}
        onExpandedChange={setExpanded}
        onListChange={setList}
        relatedContent={() => null}
      />
      <Toaster />
    </>
  )
}

/** 测试用户默认就是这张进行中单的制作人。 */
const openPanel = async (task: MockTask) => {
  loginAs(mockAuthUser)
  await renderWithProviders(<Harness taskId={task.id} />)
  await screen.findByRole('region', { name: '需求详情' })
  return userEvent.setup({ delay: null })
}

/** 展开后点「编辑产品图」切到图墙。 */
const openEditing = async (task: MockTask) => {
  const user = await openPanel(task)
  await user.click(button('编辑产品图'))
  return user
}

const recordPuts = () => {
  const sent: { path: string; body: Promise<unknown> }[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method !== 'GET' && pathname.startsWith('/api/tasks')) {
      sent.push({ body: request.clone().json(), path: `${request.method} ${pathname}` })
    }
  })
  return sent
}

const product = (styleNo: string, imageUrls: string[], extra: Partial<Product> = {}): Product => ({
  brand: null,
  color: 'Black',
  coverUrl: imageUrls[0] ?? null,
  ct: null,
  imageUrls,
  styleNo,
  ...extra,
})

const A = 'https://example.com/a.jpg'
const B = 'https://example.com/b.jpg'
const C = 'https://example.com/c.jpg'

const panel = () => screen.getByRole('region', { name: '需求详情' })
const button = (name: string) => within(panel()).getByRole('button', { name })
const tab = (styleNo: string) =>
  within(panel()).getByRole('button', { name: new RegExp(`^${styleNo}，`) })
/** 图墙（编辑时）上这一款能放大看的图。 */
const views = (index: number) =>
  within(screen.getByRole('group', { name: `第 ${index} 款商品的产品图` })).queryAllByRole(
    'button',
    { name: /^查看/ },
  )

describe('制作人改产品图', () => {
  it('改动先只存在前端：出现「保存产品图」，「开始创作」不可用，切回只看时改动还在', async () => {
    const task = addMockTask('改图需求单', { products: [product('SBLS2407M', [A, B, C])] })
    const sent = recordPuts()
    const user = await openEditing(task)
    expect(button('提交交付物')).toBeVisible()

    await user.click(button('移除第 1 款商品的产品图 2'))
    expect(views(1)).toHaveLength(2)
    expect(sent).toEqual([])
    expect(within(panel()).queryByRole('button', { name: '提交交付物' })).toBeNull()
    expect(button('保存产品图')).toBeEnabled()
    const start = button('开始创作')
    expect(start).toHaveAttribute('aria-disabled', 'true')
    await user.hover(start)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('请先保存产品图')

    await user.click(button('编辑产品图'))
    const gallery = within(panel()).getByRole('list', { name: '第 1 款商品的产品图' })
    expect(within(gallery).getAllByRole('listitem')).toHaveLength(2)
    expect(button('保存产品图')).toBeVisible()
  })

  it('保存时只给改过的款各发一次整组 PUT，成功后回到未改动的样子', async () => {
    const task = addMockTask('多款改图', {
      products: [product('SBLS2407M', [A, B]), product('SDKB2307W', [C]), product('DEMO-01', [])],
    })
    const sent = recordPuts()
    const user = await openEditing(task)
    await user.click(button('将第 1 款商品的产品图 2 设为首图'))
    await user.click(tab('DEMO-01'))
    await user.click(button('添加第 3 款商品的产品图'))
    const picker = await screen.findByRole('dialog', { name: '添加第 3 款商品的产品图' })
    await user.click(await within(picker).findByRole('button', { name: 'DEMO-01-1' }))
    await waitFor(() => expect(views(3)).toHaveLength(1))
    await user.keyboard('{Escape}')
    await user.click(button('保存产品图'))

    expect(await screen.findByText('已保存产品图')).toBeVisible()
    const puts = sent.filter((each) => each.path.startsWith('PUT'))
    expect(puts.map((each) => each.path)).toEqual([
      `PUT /api/tasks/${task.id}/products/0/images`,
      `PUT /api/tasks/${task.id}/products/2/images`,
    ])
    expect(await puts[0]?.body).toEqual({ imageUrls: [B, A] })
    expect(await puts[1]?.body).toEqual({
      imageUrls: [expect.stringMatching(/\/apparel.*\.webp$/)],
    })
    expect(button('提交交付物')).toBeVisible()
    expect(button('开始创作')).not.toHaveAttribute('aria-disabled')
  })

  it('一款保存失败时提示原因、保留那一款的改动；重试只发失败的那一款', async () => {
    const task = addMockTask('部分失败', {
      products: [product('SBLS2407M', [A, B]), product('SDKB2307W', [C])],
    })
    server.use(
      http.put(
        '*/api/tasks/:taskId/products/1/images',
        () => HttpResponse.json({ detail: '图片地址不可用' }, { status: 422 }),
        { once: true },
      ),
    )
    const sent = recordPuts()
    const user = await openEditing(task)
    await user.click(button('移除第 1 款商品的产品图 1'))
    await user.click(tab('SDKB2307W'))
    await user.click(button('清空第 2 款商品的产品图'))
    expect(views(2)).toHaveLength(0)
    await user.click(button('保存产品图'))

    expect(await screen.findByText(/图片地址不可用/)).toBeVisible()
    expect(button('保存产品图')).toBeEnabled()
    expect(views(2)).toHaveLength(0)
    await user.click(button('保存产品图'))
    expect(await screen.findByText('已保存产品图')).toBeVisible()
    expect(sent.map((each) => each.path)).toEqual([
      `PUT /api/tasks/${task.id}/products/0/images`,
      `PUT /api/tasks/${task.id}/products/1/images`,
      `PUT /api/tasks/${task.id}/products/1/images`,
    ])
    expect(task.products.map((each) => each.imageUrls)).toEqual([[B], []])
  })

  it('单已不在进行中时保存失败：提示后端文案，变为只读，「保存产品图」消失', async () => {
    const task = addMockTask('被交付了', { products: [product('SBLS2407M', [A, B])] })
    const user = await openEditing(task)
    await user.click(button('移除第 1 款商品的产品图 1'))
    Object.assign(task, {
      deliveries: [mockDelivery({ url: 'https://drive.example.com/d' })],
      status: 'delivered',
    })
    await user.click(button('保存产品图'))

    expect(await screen.findByText(/只有进行中的需求单可以修改产品图/)).toBeVisible()
    await waitFor(() =>
      expect(within(panel()).queryByRole('button', { name: '保存产品图' })).toBeNull(),
    )
    expect(within(panel()).queryByRole('button', { name: '编辑产品图' })).toBeNull()
    const gallery = within(panel()).getByRole('list', { name: '第 1 款商品的产品图' })
    expect(within(gallery).getAllByRole('listitem')).toHaveLength(2)
  })
})

describe('面板里的需求商品', () => {
  it('需求信息里的「品牌 · 颜色 · CT」跟着当前款；没有自己产品图的款显示降权的默认封面', async () => {
    const task = addMockTask('只读多款', {
      producer: null,
      products: [
        product('SDLS26012W', [A], {
          brand: { id: 2, name: 'DREAM PAIRS' },
          ct: { code: 'DPC', name: 'Dream Pairs Comfort' },
        }),
        product('NMUMHB2505', [], {
          brand: { id: 3, name: 'NORTIV8' },
          coverUrl: C,
          ct: null,
        }),
      ],
      status: 'submitted',
    })
    const user = await openPanel(task)
    const products = within(panel()).getByRole('region', { name: '需求商品' })
    const brief = within(panel()).getByRole('region', { name: '需求信息' })
    expect(within(brief).getByText('DREAM PAIRS · Black · Dream Pairs Comfort')).toBeVisible()
    expect(within(products).queryByRole('button', { name: '编辑产品图' })).toBeNull()

    await user.click(tab('NMUMHB2505'))
    expect(within(brief).getByText('NORTIV8 · Black')).toBeVisible()
    expect(within(brief).queryByText(/Dream Pairs Comfort/)).toBeNull()
    const fallback = within(products).getByRole('button', { name: '查看第 2 款商品的默认封面' })
    expect(within(fallback).getByText('默认')).toBeVisible()
    await user.click(fallback)
    expect(await screen.findByRole('dialog', { name: '默认封面' })).toBeVisible()
  })

  it('一排最多四张，多出的张数叠在第四张上；放大后左右方向键在这一款里切换', async () => {
    const urls = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => `https://example.com/${name}.jpg`)
    const user = await openPanel(addMockTask('六张图', { products: [product('SBLS2407M', urls)] }))
    const products = within(panel()).getByRole('region', { name: '需求商品' })
    expect(within(products).getByText('6 张图')).toBeVisible()
    const tiles = within(within(products).getByRole('list')).getAllByRole('listitem')
    expect(tiles).toHaveLength(4)
    expect(button('查看第 1 款商品的产品图 4，另有 2 张')).toBeVisible()
    expect(tiles[3]).toHaveTextContent('+2')

    await user.click(button('查看第 1 款商品的产品图 1'))
    expect(await screen.findByRole('dialog', { name: '第 1 款商品的产品图 1' })).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(await screen.findByRole('dialog', { name: '第 1 款商品的产品图 2' })).toBeVisible()
    await user.keyboard('{ArrowLeft}{ArrowLeft}')
    expect(await screen.findByRole('dialog', { name: '第 1 款商品的产品图 6' })).toBeVisible()
  })
})
