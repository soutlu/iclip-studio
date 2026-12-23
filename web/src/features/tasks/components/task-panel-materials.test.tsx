import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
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

const creation = (): TaskCreationStarter => ({ conversations: () => null, open: () => {} })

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

const recordPuts = () => {
  const sent: { path: string; body: Promise<unknown> }[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method === 'PUT' && pathname.startsWith('/api/tasks')) {
      sent.push({ body: request.clone().json(), path: pathname })
    }
  })
  return sent
}

const product = (styleNo: string, imageUrls: string[]): Product => ({
  brand: null,
  color: 'Black',
  coverUrl: imageUrls[0] ?? null,
  ct: null,
  imageUrls,
  styleNo,
})

const A = 'https://example.com/a.jpg'
const B = 'https://example.com/b.jpg'
const C = 'https://example.com/c.jpg'

const panel = () => screen.getByRole('region', { name: '需求详情' })
const button = (name: string) => within(panel()).getByRole('button', { name })
/** 第几款现在有几张图。 */
const views = (index: number) =>
  within(panel()).queryAllByRole('button', { name: new RegExp(`^查看第 ${index} 款商品的产品图`) })
const references = () => within(panel()).getByRole('group', { name: '参考视频' })

/** 让第一次保存停在路上，返回放行的函数。 */
const holdFirstSave = (path: string) => {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  server.use(http.put(path, () => held.then(() => undefined), { once: true }))
  return () => release()
}

describe('制作人整理素材', () => {
  it('移除、调顺序立即保存，只发改过的那一款', async () => {
    const task = addMockTask('改图需求单', {
      products: [product('SBLS2407M', [A, B, C]), product('SDKB2307W', [C])],
    })
    const sent = recordPuts()
    const user = await openPanel(task)
    await user.click(button('移除第 1 款商品的产品图 2'))
    expect(views(1)).toHaveLength(2)
    await waitFor(() => expect(task.products[0]?.imageUrls).toEqual([A, C]))

    button('查看第 1 款商品的产品图 1').focus()
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}')
    await waitFor(() => expect(task.products[0]?.imageUrls).toEqual([C, A]))
    expect(sent.map((each) => each.path)).toEqual([
      `/api/tasks/${task.id}/products/0/images`,
      `/api/tasks/${task.id}/products/0/images`,
    ])
  })

  it('从图库加图到没有图的那一款', async () => {
    const task = addMockTask('多款改图', {
      products: [product('SBLS2407M', [A]), product('DEMO-01', [])],
    })
    const user = await openPanel(task)
    await user.click(button('添加第 2 款商品的产品图'))
    const picker = await screen.findByRole('dialog', { name: '添加第 2 款商品的产品图' })
    await user.click(await within(picker).findByRole('button', { name: 'DEMO-01-1' }))
    await waitFor(() => expect(views(2)).toHaveLength(1))
    await waitFor(() =>
      expect(task.products.map((each) => each.imageUrls)).toEqual([
        [A],
        [expect.stringMatching(/\/apparel.*\.webp$/)],
      ]),
    )
  })

  it('上一次还没存完时又改了几次：回来后只再存最新的一份；存完之前不能开始创作', async () => {
    const task = addMockTask('连着改', { products: [product('SBLS2407M', [A, B, C])] })
    const release = holdFirstSave('*/api/tasks/:taskId/products/0/images')
    const sent = recordPuts()
    const user = await openPanel(task)
    await user.click(button('移除第 1 款商品的产品图 1'))
    await user.click(button('移除第 1 款商品的产品图 1'))
    await user.click(button('移除第 1 款商品的产品图 1'))
    expect(views(1)).toHaveLength(0)
    expect(button('开始创作')).toHaveAttribute('aria-disabled', 'true')

    release()
    await waitFor(() => expect(button('开始创作')).not.toHaveAttribute('aria-disabled'))
    expect(await Promise.all(sent.map((each) => each.body))).toEqual([
      { imageUrls: [B, C] },
      { imageUrls: [] },
    ])
    expect(task.products[0]?.imageUrls).toEqual([])
  })

  it('保存失败时写出原因，图回到原来的样子', async () => {
    const task = addMockTask('保存失败', { products: [product('SBLS2407M', [A, B])] })
    server.use(
      http.put('*/api/tasks/:taskId/products/0/images', () =>
        HttpResponse.json({ detail: '图片地址不可用' }, { status: 422 }),
      ),
    )
    const user = await openPanel(task)
    await user.click(button('移除第 1 款商品的产品图 1'))
    expect(await screen.findByText(/图片地址不可用/)).toBeVisible()
    expect(views(1)).toHaveLength(2)
  })

  it('单已不在进行中时：提示后端文案，变为只读', async () => {
    const task = addMockTask('被交付了', { products: [product('SBLS2407M', [A, B])] })
    const user = await openPanel(task)
    Object.assign(task, {
      deliveries: [mockDelivery({ url: 'https://drive.example.com/d' })],
      status: 'delivered',
    })
    await user.click(button('移除第 1 款商品的产品图 1'))
    expect(await screen.findByText(/只有进行中的需求单可以修改产品图/)).toBeVisible()
    await waitFor(() =>
      expect(within(panel()).queryByRole('button', { name: /^(添加|移除)/ })).toBeNull(),
    )
    expect(views(1)).toHaveLength(2)
  })

  it('参考视频：粘贴链接即加，能移除；重复的链接当场说明', async () => {
    const task = addMockTask('改参考视频', { referenceUrls: ['https://drive.example.com/a'] })
    const user = await openPanel(task)
    await user.click(button('添加参考视频'))
    const link = await screen.findByRole('textbox', { name: '参考视频链接' })
    await user.type(link, 'https://drive.example.com/a{Enter}')
    expect(await screen.findByText('这条链接已添加')).toBeVisible()
    await user.clear(link)
    await user.click(link)
    await user.paste('https://www.tiktok.com/@a/video/9')
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '参考视频链接' })).toBeNull())
    expect(await within(references()).findByRole('img', { name: '转存中' })).toBeVisible()
    await waitFor(() =>
      expect(task.referenceUrls).toEqual([
        'https://drive.example.com/a',
        'https://www.tiktok.com/@a/video/9',
      ]),
    )

    await user.click(button('移除参考视频 1'))
    await waitFor(() => expect(task.referenceUrls).toEqual(['https://www.tiktok.com/@a/video/9']))
  })
})
