import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { businessToday } from '@/shared/lib/date-time'
import { Toaster } from '@/shared/ui/toast'
import {
  addMockTask,
  loginAs,
  mockAuthUser,
  mockGovernor,
  mockTasks,
} from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput, mockTaskUser, setMockTransfer, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import type { Task } from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'

type User = ReturnType<typeof userEvent.setup>
type Sent = { method: string; path: string; body: Promise<unknown> }

function Harness({ draft, source }: { draft: Task | undefined; source?: Task | undefined }) {
  const [open, setOpen] = useState(true)
  return (
    <>
      <TaskEditorDialog draft={draft} onOpenChange={setOpen} open={open} source={source} />
      <Toaster />
    </>
  )
}

const setup = async (draft?: Task, source?: Task) => {
  loginAs(mockAuthUser)
  await renderWithProviders(<Harness draft={draft} source={source} />)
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
const references = () => screen.getByRole('group', { name: '参考视频' })
/** 弹窗里的错误提示行。 */
const alerts = () =>
  within(dialog())
    .queryAllByRole('alert')
    .map((line) => line.textContent)
const video = (name: string, type = 'video/mp4') => new File(['mp4'], name, { type })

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

// 演示商品库里 SDLS26012W 有 BEIGE、OLIVE、BLACK 三种颜色
const fillComplete = async (user: User) => {
  await user.type(textbox('第 1 款商品的款号'), 'sdls26012w{Enter}')
  await user.click(await within(dialog()).findByRole('radio', { name: 'Beige' }))
  await user.click(within(dialog()).getByRole('radio', { name: 'MKT' }))
  await user.type(textbox('需求描述'), '展示鞋面质感')
  return pickDeadline(user)
}

const draftOf = (overrides: Partial<MockTask> = {}): Task => {
  const task: MockTask = addMockTask('', {
    businessLine: 'amz',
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
    // 新建时第一款直接在输入款号；下单人是当前用户
    expect(textbox('第 1 款商品的款号')).toHaveFocus()
    expect(await within(dialog()).findByText('测试用户')).toBeVisible()
    await user.type(textbox('第 1 款商品的款号'), ' sdls26012w ')
    await saveDraft(user)

    await closed()
    expect(await screen.findByText('已保存草稿')).toBeVisible()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
    const body = await bodyOf(sent, 0)
    expect(body).toEqual({
      businessLine: null,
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
      businessLine: 'mkt',
      deadline,
      description: '展示鞋面质感',
      products: [{ color: 'BEIGE', imageUrls: [], styleNo: 'SDLS26012W' }],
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

  it('两层校验：缺颜色、业务线、描述、交付日时只能存草稿，焦点落到第一处错误；款号重复两样都不发', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SBLS2407M{Enter}')
    const colors = await within(dialog()).findByRole('radiogroup', { name: '第 1 款商品的颜色' })
    await submit(user)

    // 胶囊上另有一份给读屏的说明，这里看颜色下面那行
    expect(within(dialog()).getByText('请选择颜色', { selector: 'p' })).toBeVisible()
    expect(within(dialog()).getByText('请选择业务线')).toBeVisible()
    expect(within(dialog()).getByRole('radiogroup', { name: '业务线' })).toHaveAttribute(
      'aria-invalid',
      'true',
    )
    expect(within(dialog()).getByText('请填写需求描述')).toBeVisible()
    expect(within(dialog()).getByText('请选择期望交付日期')).toBeVisible()
    await waitFor(() => expect(colors).toContainElement(document.activeElement as HTMLElement))

    await user.click(screen.getByRole('button', { name: '添加款号' }))
    await user.type(textbox('第 2 款商品的款号'), ' sbls2407m{Enter}')
    await saveDraft(user)
    // 出错的款切成当前款、回到输入款号，错误写在胶囊下面
    expect(within(dialog()).getByText('第 2 款商品：与第 1 款商品的款号重复')).toBeVisible()
    await waitFor(() => expect(textbox('第 2 款商品的款号')).toHaveFocus())
    expect(textbox('第 2 款商品的款号')).toHaveAttribute('aria-invalid', 'true')
    expect(within(dialog()).queryByText('请选择业务线')).toBeNull()
    expect(within(dialog()).queryByText('请填写需求描述')).toBeNull()
    await submit(user)
    expect(sent).toEqual([])

    // 提交时第 1 款缺颜色，切回了第 1 款；回到第 2 款再移除
    await user.click(screen.getByRole('button', { name: /^SBLS2407M，第 2 款商品/ }))
    await user.click(screen.getByRole('button', { name: '移除第 2 款商品' }))
    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
  })

  it('款号查到品牌与 CT：图区上方显示「品牌 · CT」，品牌全名进入自动标题', async () => {
    const user = await setup()
    expect(within(dialog()).queryByText('自动标题')).toBeNull()
    await user.type(textbox('第 1 款商品的款号'), 'sdls26012w{Enter}')

    expect(await within(dialog()).findByText('DREAM PAIRS · DPC')).toBeVisible()
    const title = within(dialog()).getByText(/_DREAM PAIRS_SDLS26012W_US$/)
    expect(title.textContent).toMatch(/^\d{8}_DREAM PAIRS_SDLS26012W_US$/)
  })

  it('款号资料接口未配置时不显示品牌与 CT、不报错，照样能存', async () => {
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
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SDLS26012W{Enter}')

    await waitFor(() => expect(looked).toBe(true))
    expect(await within(dialog()).findByText(/^\d{8}_SDLS26012W_US$/)).toBeVisible()
    expect(within(dialog()).queryByText(/DREAM PAIRS/)).toBeNull()
    expect(within(dialog()).queryByText(/DPC/)).toBeNull()
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
  })
})

describe('参考视频', () => {
  it('上传的视频传完成为参考项：传的时候显示进度、不能保存，传完能播放，保存时带存储地址', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.put('*/mock-oss/:uploadId', async () => {
        await held
        return new HttpResponse(null, { status: 200 })
      }),
    )
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SDLS26012W{Enter}')
    await user.upload(within(dialog()).getByLabelText('上传参考视频'), video('通勤.mp4'))

    expect(
      await within(references()).findByRole('progressbar', { name: '通勤.mp4 上传进度' }),
    ).toBeVisible()
    expect(within(dialog()).getByText('视频上传中')).toBeVisible()
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled()

    release()
    expect(
      await within(references()).findByRole('button', { name: '播放 参考视频 1' }),
    ).toBeVisible()
    await saveDraft(user)
    await closed()
    expect(await bodyOf(sent, 0)).toMatchObject({
      referenceUrls: [expect.stringMatching(/^http:\/\/localhost\/mock-oss\//)],
    })
  })

  it('上传失败写出原因，移除后才能保存', async () => {
    const user = userEvent.setup({ applyAccept: false, delay: null })
    loginAs(mockAuthUser)
    await renderWithProviders(<Harness draft={undefined} />)
    await user.type(textbox('第 1 款商品的款号'), 'SDLS26012W{Enter}')
    // 选文件框只收视频；拖进来的文件不经它过滤，这里关掉过滤模拟拖入一张图
    await user.upload(
      within(dialog()).getByLabelText('上传参考视频'),
      video('封面.png', 'image/png'),
    )

    await waitFor(() =>
      expect(alerts()).toEqual(['封面.png：文件格式不受支持，无法上传；请选择 MP4 或 MOV 视频']),
    )
    expect(within(references()).getByRole('img', { name: '封面.png 上传失败' })).toBeVisible()
    expect(within(dialog()).getByText('请移除上传失败的视频')).toBeVisible()
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled()
    await user.click(within(references()).getByRole('button', { name: '移除参考视频 1' }))
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeEnabled()
    expect(alerts()).toEqual([])
  })

  it('粘贴的链接回车加入：不是 http(s) 或重复的不加并说明；框里没回车的链接保存时也算上', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SDLS26012W{Enter}')
    const link = textbox('参考视频链接')

    await user.type(link, 'ftp://example.com/a.mp4{Enter}')
    expect(alerts()).toEqual(['请填写 http 或 https 开头的链接'])
    expect(link).toHaveAttribute('aria-invalid', 'true')
    expect(within(references()).queryByRole('link')).toBeNull()

    await user.clear(link)
    await user.type(link, 'https://www.tiktok.com/@a/video/1{Enter}')
    expect(
      within(references()).getByRole('link', { name: 'www.tiktok.com/@a/video/1' }),
    ).toHaveAttribute('target', '_blank')
    expect(link).toHaveValue('')
    expect(alerts()).toEqual([])

    await user.type(link, 'https://www.tiktok.com/@a/video/1{Enter}')
    expect(alerts()).toEqual(['这条链接已添加'])
    await user.clear(link)
    await user.type(link, 'https://example.com/b')
    await saveDraft(user)

    await closed()
    expect(await bodyOf(sent, 0)).toMatchObject({
      referenceUrls: ['https://www.tiktok.com/@a/video/1', 'https://example.com/b'],
    })
  })

  it('框里没回车的链接不合格时拦下保存并说明', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(textbox('第 1 款商品的款号'), 'SDLS26012W{Enter}')
    await user.type(textbox('参考视频链接'), 'example.com/a')
    await saveDraft(user)

    expect(alerts()).toEqual(['请填写 http 或 https 开头的链接'])
    await waitFor(() => expect(textbox('参考视频链接')).toHaveFocus())
    expect(sent).toEqual([])
  })
})

describe('复制为新单', () => {
  it('参考项照带：已转存的是能播放的视频、传回存储地址，链接照旧；期望交付日要重选', async () => {
    const original = addMockTask('原单', {
      referenceUrls: ['https://www.tiktok.com/@a/video/1', 'https://example.com/ref'],
    })
    setMockTransfer(original, 'https://www.tiktok.com/@a/video/1', {
      durationMs: 15000,
      error: null,
      sizeBytes: 1024,
      status: 'ready',
      storedUrl: 'https://oss.test/ref-1.mp4',
    })
    const sent = recordWrites()
    const user = await setup(undefined, mockTaskOutput(original))

    expect(within(references()).getByRole('button', { name: '播放 参考视频 1' })).toBeVisible()
    expect(within(references()).getByRole('link', { name: 'example.com/ref' })).toBeVisible()
    expect(screen.getByRole('combobox', { name: '期望交付日期' })).toHaveTextContent('选择日期')
    await saveDraft(user)

    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
    expect(await bodyOf(sent, 0)).toMatchObject({
      deadline: null,
      referenceUrls: ['https://oss.test/ref-1.mp4', 'https://example.com/ref'],
    })
  })
})

describe('继续编辑草稿', () => {
  it('下单人写草稿的创建人', async () => {
    await setup(draftOf({ creator: mockTaskUser(mockGovernor) }))
    const editor = dialog('编辑草稿')
    expect(within(editor).getByText('治理者')).toBeVisible()
    expect(within(editor).queryByText('测试用户')).toBeNull()
  })

  it('各项预填，编号进入标题；保存走整体替换，已有的颜色与参考链接原样带回', async () => {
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
    expect(within(references()).getByRole('link', { name: 'example.com/ref' })).toBeVisible()
    expect(within(editor).getByRole('combobox', { name: '期望交付日期' })).toHaveTextContent(
      '2099/03/01',
    )
    expect(within(editor).getByRole('button', { name: '目标国家' })).toHaveTextContent('英国GB')
    expect(within(editor).getByRole('radio', { name: 'AMZ' })).toBeChecked()
    expect(within(editor).getByRole('radio', { name: '混剪' })).toBeChecked()
    expect(within(editor).getByRole('radio', { name: '实拍' })).toBeChecked()
    expect(within(editor).getByRole('button', { name: '查看第 1 款商品的产品图 1' })).toBeVisible()
    expect(
      await within(editor).findByText(`_TikTok_${draft.number}_GB`, { exact: false }),
    ).toBeVisible()

    await user.clear(within(editor).getByRole('textbox', { name: '视频时长' }))
    await user.type(within(editor).getByRole('textbox', { name: '视频时长' }), '20')
    await saveDraft(user)

    await closed('编辑草稿')
    expect(callsOf(sent)).toEqual([`PUT /api/tasks/${draft.id}`])
    expect(await bodyOf(sent, 0)).toMatchObject({
      businessLine: 'amz',
      country: 'GB',
      deliveryType: 'remix',
      durationSeconds: 20,
      productionMethod: 'live',
      products: [{ color: 'Black', imageUrls: ['https://cdn.test/a.png'], styleNo: 'SDKB2307W' }],
      referenceUrls: ['https://example.com/ref'],
    })
  })

  it('草稿已在别处保存过：保存被拒，填的内容留着并就地提示；再点保存以弹窗里的内容为准', async () => {
    const draft = draftOf()
    const sent = recordWrites()
    const user = await setup(draft)
    const editor = dialog('编辑草稿')
    const description = within(editor).getByRole('textbox', { name: '需求描述' })
    await user.clear(description)
    await user.type(description, '改成实拍开场')
    const stored = mockTasks.find((task) => task.id === draft.id)
    if (stored === undefined) throw new Error('缺草稿')
    // 别处保存过：更新时间带微秒，原样传回才对得上
    const elsewhere = '2099-01-01T00:00:00.123456Z'
    Object.assign(stored, { description: '别处改过的描述', updatedAt: elsewhere })

    await saveDraft(user)
    expect(await within(editor).findByRole('alert')).toHaveTextContent(
      '草稿内容已在其他位置更新，请重新核对后保存',
    )
    expect(description).toHaveValue('改成实拍开场')
    expect(stored.description).toBe('别处改过的描述')

    await saveDraft(user)
    await closed('编辑草稿')
    expect(callsOf(sent)).toEqual([`PUT /api/tasks/${draft.id}`, `PUT /api/tasks/${draft.id}`])
    expect(await bodyOf(sent, 0)).toMatchObject({ expectedUpdatedAt: draft.updatedAt })
    expect(await bodyOf(sent, 1)).toMatchObject({ expectedUpdatedAt: elsewhere })
    expect(stored.description).toBe('改成实拍开场')
  })

  it('已存的颜色不在商品库里：提示重新选择；照样提交时后端拒并列出可选颜色，重选后能提交', async () => {
    const product = { brand: null, color: 'Red', coverUrl: null, ct: null, imageUrls: [] }
    const draft = draftOf({ products: [{ ...product, styleNo: 'SDKB2307W' }] })
    const user = await setup(draft)
    const editor = dialog('编辑草稿')
    const colors = await within(editor).findByRole('radiogroup', { name: '第 1 款商品的颜色' })
    expect(await within(colors).findByRole('radio', { name: 'Brown' })).not.toBeChecked()
    expect(within(editor).getByText('请重新选择颜色')).toBeVisible()

    await submit(user)
    expect(await within(editor).findByRole('alert')).toHaveTextContent(
      '第 1 款商品 SDKB2307W 没有颜色「Red」，可选颜色：BLACK、BROWN、不限颜色',
    )
    await user.click(within(colors).getByRole('radio', { name: 'Brown' }))
    await submit(user)
    await closed('编辑草稿')
    expect(mockTasks.find((task) => task.id === draft.id)?.status).toBe('submitted')
  })
})
