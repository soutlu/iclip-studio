import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser, mockTasks } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput, mockTaskUser, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { businessToday } from '../task-title'
import type { Task } from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'

type User = ReturnType<typeof userEvent.setup>
type Sent = { method: string; path: string; body: Promise<unknown> }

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

/** 记下需求单的写请求，按发出的顺序。 */
const recordWrites = () => {
  const sent: Sent[] = []
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (request.method === 'GET' || !pathname.startsWith('/api/tasks')) return
    sent.push({
      body: request
        .clone()
        .text()
        .then((text) => (text === '' ? null : (JSON.parse(text) as unknown))),
      method: request.method,
      path: pathname,
    })
  })
  return sent
}
const callsOf = (sent: readonly Sent[]) => sent.map((each) => `${each.method} ${each.path}`)
const bodyOf = async (sent: readonly Sent[], index: number) =>
  (await sent[index]?.body) as Record<string, unknown>

const dialog = (name = '新建需求单') => screen.getByRole('dialog', { name })
const textbox = (name: string) => within(dialog()).getByRole('textbox', { name })
const saveDraft = (user: User) => user.click(screen.getByRole('button', { name: '保存草稿' }))
const submit = (user: User) => user.click(screen.getByRole('button', { name: '提交需求' }))
const closed = (name = '新建需求单') =>
  waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull())

/** 选下个月 15 号作期望交付日。 */
const pickDeadline = async (user: User) => {
  await user.click(screen.getByRole('combobox', { name: '期望交付日期' }))
  const calendar = await screen.findByRole('dialog', { name: '选择期望交付日期' })
  await user.click(within(calendar).getByRole('button', { name: '下个月' }))
  const [year = 0, month = 0] = businessToday().split('-').map(Number)
  const [nextYear, nextMonth] = month === 12 ? [year + 1, 1] : [year, month + 1]
  await user.click(
    within(calendar).getByRole('button', { name: `${nextYear}年${nextMonth}月15日` }),
  )
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-15`
}

// 商品图库里没有 SBLS2407M，颜色是输入框
const fillComplete = async (user: User) => {
  await user.type(textbox('第 1 款商品的款号'), 'sbls2407m{Enter}')
  await user.type(
    await within(dialog()).findByRole('textbox', { name: '第 1 款商品的颜色' }),
    'Black',
  )
  await user.type(textbox('需求描述'), '展示鞋面质感')
  return pickDeadline(user)
}

const draftOf = (overrides: Partial<MockTask> = {}): Task => {
  const task: MockTask = addMockTask('', {
    claimedAt: null,
    country: 'GB',
    creator: mockTaskUser(mockAuthUser),
    deadline: '2099-03-01',
    deliveryType: 'remix',
    description: '复刻参考片的运镜',
    durationSeconds: 15,
    platform: 'TikTok',
    producer: null,
    productionMethod: 'live',
    products: [
      {
        brand: null,
        color: 'Black',
        coverUrl: null,
        ct: null,
        imageUrls: ['https://cdn.test/a.png'],
        styleNo: 'SDKB2307W',
      },
    ],
    referenceUrls: ['https://example.com/ref'],
    status: 'draft',
    submittedAt: null,
    ...overrides,
  })
  task.title = null
  return mockTaskOutput(task)
}

describe('新建需求单弹窗', () => {
  it('保存草稿：建单请求带客户端 id、款号去空格转大写、默认值，不带提交；成功后关闭', async () => {
    const sent = recordWrites()
    const user = await setup()
    // 新建时第一款直接在输入款号
    expect(textbox('第 1 款商品的款号')).toHaveFocus()
    await user.type(textbox('第 1 款商品的款号'), ' sdls26012w ')
    await saveDraft(user)

    await closed()
    expect(await screen.findByText('已保存草稿')).toBeVisible()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
    const body = await bodyOf(sent, 0)
    expect(body).toEqual({
      country: 'US',
      deadline: null,
      deliveryType: 'finished_video',
      description: '',
      durationSeconds: null,
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      platform: null,
      productionMethod: 'ai',
      products: [{ color: '', imageUrls: [], styleNo: 'SDLS26012W' }],
      referenceUrls: [],
    })
    expect(mockTasks.map((task) => [task.id, task.status])).toEqual([[body['id'], 'draft']])
  })

  it('提交需求：先建单，再用同一个 id 提交', async () => {
    const sent = recordWrites()
    const user = await setup()
    const deadline = await fillComplete(user)
    await submit(user)

    await closed()
    expect(await screen.findByText('已提交需求')).toBeVisible()
    const id = (await bodyOf(sent, 0))['id']
    expect(callsOf(sent)).toEqual(['POST /api/tasks', `POST /api/tasks/${String(id)}/submit`])
    expect(await bodyOf(sent, 0)).toMatchObject({
      deadline,
      description: '展示鞋面质感',
      products: [{ color: 'Black', imageUrls: [], styleNo: 'SBLS2407M' }],
    })
    expect(mockTasks.map((task) => task.status)).toEqual(['submitted'])
  })

  it('提交被拒后弹窗留着并显示原因；改完再提交走整体保存，不再建单，id 不变', async () => {
    server.use(
      http.post(
        '*/api/tasks/:taskId/submit',
        () => HttpResponse.json({ detail: '期望交付日不能早于今天' }, { status: 422 }),
        { once: true },
      ),
    )
    const sent = recordWrites()
    const user = await setup()
    await fillComplete(user)
    await submit(user)

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('期望交付日不能早于今天')
    await user.type(textbox('需求描述'), '，加字幕')
    await submit(user)

    await closed()
    const id = String((await bodyOf(sent, 0))['id'])
    expect(callsOf(sent)).toEqual([
      'POST /api/tasks',
      `POST /api/tasks/${id}/submit`,
      `PUT /api/tasks/${id}`,
      `POST /api/tasks/${id}/submit`,
    ])
    expect(await bodyOf(sent, 2)).toMatchObject({ description: '展示鞋面质感，加字幕' })
    expect(await bodyOf(sent, 2)).not.toHaveProperty('id')
    expect(mockTasks.map((task) => [task.id, task.status, task.description])).toEqual([
      [id, 'submitted', '展示鞋面质感，加字幕'],
    ])
  })

  it('两层校验：缺颜色、描述、交付日时只能存草稿；款号重复两样都不发', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SBLS2407M{Enter}')
    await within(dialog()).findByRole('textbox', { name: '第 1 款商品的颜色' })
    await submit(user)

    // 胶囊上另有一份给读屏的说明，这里看颜色下面那行
    expect(within(dialog()).getByText('请选择或填写颜色', { selector: 'p' })).toBeVisible()
    expect(within(dialog()).getByText('请填写需求描述')).toBeVisible()
    expect(within(dialog()).getByText('请选择期望交付日期')).toBeVisible()
    await waitFor(() => expect(textbox('第 1 款商品的颜色')).toHaveFocus())

    await user.click(screen.getByRole('button', { name: '添加商品' }))
    await user.type(textbox('第 2 款商品的款号'), ' sbls2407m{Enter}')
    await saveDraft(user)
    // 出错的款正在改款号，错误写在胶囊下面
    expect(within(dialog()).getByText('第 2 款商品：与第 1 款商品的款号重复')).toBeVisible()
    expect(textbox('第 2 款商品的款号')).toHaveAttribute('aria-invalid', 'true')
    expect(within(dialog()).queryByText('请填写需求描述')).toBeNull()
    await submit(user)
    expect(sent).toEqual([])

    await user.click(screen.getByRole('button', { name: /^SBLS2407M，第 2 款商品/ }))
    await user.click(screen.getByRole('button', { name: '移除第 2 款商品' }))
    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
  })

  it('款号查到品牌与 CT：图墙上方显示「品牌 · CT」，品牌全名进入自动标题', async () => {
    const user = await setup()
    expect(within(dialog()).queryByText('自动标题')).toBeNull()
    await user.type(textbox('第 1 款商品的款号'), 'sdls26012w{Enter}')

    expect(await within(dialog()).findByText('DREAM PAIRS · Dream Pairs Comfort')).toBeVisible()
    const title = within(dialog()).getByText(/-DREAM PAIRS-SDLS26012W-US$/)
    expect(title.textContent).toMatch(/^\d{8}-Q[1-4]-DREAM PAIRS-SDLS26012W-US$/)
  })

  it('款号资料读不到时不显示品牌与 CT、不报错，照样能存', async () => {
    let looked = false
    server.use(
      http.get('*/api/catalog-styles', () => {
        looked = true
        return HttpResponse.json({ detail: '未配置品牌与 CT 查询' }, { status: 409 })
      }),
    )
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SDLS26012W{Enter}')

    await waitFor(() => expect(looked).toBe(true))
    expect(await within(dialog()).findByText(/-SDLS26012W-US$/)).toBeVisible()
    expect(within(dialog()).queryByText(/DREAM PAIRS/)).toBeNull()
    expect(within(dialog()).queryByText(/Dream Pairs Comfort/)).toBeNull()
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
  })
})

describe('继续编辑草稿', () => {
  it('各项预填，编号进入标题；保存走整体替换，不建单', async () => {
    const draft = draftOf()
    const sent = recordWrites()
    const user = await setup(draft)
    const editor = dialog('编辑草稿')

    expect(within(editor).getByRole('button', { name: /^SDKB2307W，第 1 款商品/ })).toHaveAttribute(
      'aria-current',
      'true',
    )
    // 已存的 Black 对上商品图库的 BLACK
    expect(await within(editor).findByRole('radio', { name: 'Black' })).toBeChecked()
    expect(within(editor).getByRole('textbox', { name: '需求描述' })).toHaveValue(
      '复刻参考片的运镜',
    )
    expect(within(editor).getByRole('textbox', { name: '使用平台' })).toHaveValue('TikTok')
    expect(within(editor).getByRole('textbox', { name: '视频时长' })).toHaveValue('15')
    expect(within(editor).getByRole('textbox', { name: '参考链接 1' })).toHaveValue(
      'https://example.com/ref',
    )
    expect(within(editor).getByRole('combobox', { name: '期望交付日期' })).toHaveTextContent(
      '2099/03/01',
    )
    expect(within(editor).getByRole('button', { name: '目标国家' })).toHaveTextContent('英国GB')
    expect(within(editor).getByRole('radio', { name: '混剪' })).toBeChecked()
    expect(within(editor).getByRole('radio', { name: '实拍' })).toBeChecked()
    expect(within(editor).getByRole('button', { name: '查看第 1 款商品的产品图 1' })).toBeVisible()
    expect(
      await within(editor).findByText(`-TikTok-${draft.number}-GB`, { exact: false }),
    ).toBeVisible()

    await user.clear(within(editor).getByRole('textbox', { name: '视频时长' }))
    await user.type(within(editor).getByRole('textbox', { name: '视频时长' }), '20')
    await saveDraft(user)

    await closed('编辑草稿')
    expect(callsOf(sent)).toEqual([`PUT /api/tasks/${draft.id}`])
    expect(await bodyOf(sent, 0)).toMatchObject({
      country: 'GB',
      deliveryType: 'remix',
      durationSeconds: 20,
      productionMethod: 'live',
      products: [{ color: 'Black', imageUrls: ['https://cdn.test/a.png'], styleNo: 'SDKB2307W' }],
      referenceUrls: ['https://example.com/ref'],
    })
  })
})
