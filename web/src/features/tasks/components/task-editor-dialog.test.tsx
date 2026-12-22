import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { businessToday } from '@/shared/lib/date-time'
import { toast, Toaster } from '@/shared/ui/toast'
import { addMockTask, loginAs, mockAuthUser, mockTasks } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { mockTaskOutput, mockTaskUser, setMockTransfer, type MockTask } from '@/testing/mocks/tasks'
import { renderWithProviders } from '@/testing/render'
import { addDays } from '../task-dates'
import type { Task } from '../tasks.api'
import { TaskEditorDialog } from './task-editor-dialog'

afterEach(() => toast.dismiss())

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
  return userEvent.setup({ applyAccept: false, delay: null })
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

const dialog = () => screen.getByRole('dialog', { name: /^(新建需求|编辑草稿 #\d+)$/ })
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
const description = () => within(dialog()).getByRole('textbox', { name: '需求描述' })
const choice = (row: string, name: string) =>
  within(within(dialog()).getByRole('radiogroup', { name: row })).getByRole('radio', { name })
const references = () => within(dialog()).getByRole('list', { name: '参考视频' })
const saveDraft = (user: User) => user.click(screen.getByRole('button', { name: '保存草稿' }))
const submit = (user: User) => user.click(screen.getByRole('button', { name: '提交需求' }))
const close = (user: User) =>
  user.click(within(dialog()).getAllByRole('button', { name: '关闭' })[0] as HTMLElement)
const video = (name: string, type = 'video/mp4') => new File(['mp4'], name, { type })

/** 输入一个多色款的款号回车加入，等颜色列出来、焦点落到第一个颜色。 */
const pickStyle = async (user: User, styleNo = 'SDLS26012W') => {
  await user.type(within(dialog()).getByRole('textbox', { name: '款号' }), `${styleNo}{Enter}`)
  const colors = await within(dialog()).findByRole('group', {
    name: `${styleNo.toUpperCase()} 的颜色，可多选`,
  })
  await waitFor(() => expect(within(colors).getAllByRole('checkbox')[0]).toHaveFocus())
  return colors
}

// 演示商品库里 SDLS26012W 有 BEIGE、OLIVE、BLACK 三种颜色
const fillComplete = async (user: User) => {
  const colors = await pickStyle(user)
  await user.click(within(colors).getByRole('checkbox', { name: 'BEIGE' }))
  await user.click(choice('业务线', 'MKT'))
  await user.type(description(), '展示鞋面质感')
  const [soon] = within(
    within(dialog()).getByRole('radiogroup', { name: '期望交付日' }),
  ).getAllByRole('radio')
  await user.click(soon as HTMLElement)
  return addDays(businessToday(), 3)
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

describe('保存与提交', () => {
  it('只选了款号就能存草稿：建单请求带客户端 id 与默认值，不带提交；成功后关闭', async () => {
    const sent = recordWrites()
    const user = await setup()
    // 新建时直接在输入款号；下单人是当前用户
    expect(within(dialog()).getByRole('textbox', { name: '款号' })).toHaveFocus()
    expect(await within(dialog()).findByText('测试用户')).toBeVisible()
    await pickStyle(user, 'sdls26012w')
    const title = await within(dialog()).findByText(/_SDLS26012W_/)
    expect(title.textContent).toMatch(/^\d{8}_DREAM PAIRS_SDLS26012W_US$/)
    await saveDraft(user)

    await closed()
    expect(await screen.findByText('已保存草稿')).toBeVisible()
    expect(screen.queryByRole('button', { name: '不保留' })).toBeNull()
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

  it('提交需求：先建单，每个颜色一行，再用同一个 id 提交；「再提一单」沿用这一单的选项', async () => {
    const sent = recordWrites()
    const user = await setup()
    const deadline = await fillComplete(user)
    await user.click(within(dialog()).getByRole('checkbox', { name: 'BLACK' }))
    await user.click(choice('平台', 'Amazon'))
    await user.click(choice('国家', '法国'))
    await user.click(choice('交付类型', '混剪'))
    await user.type(within(dialog()).getByRole('textbox', { name: /^自定义时长/ }), '45')
    await submit(user)

    await closed()
    const id = (await bodyOf(sent, 0))['id']
    expect(callsOf(sent)).toEqual(['POST /api/tasks', `POST /api/tasks/${String(id)}/submit`])
    expect(await bodyOf(sent, 0)).toMatchObject({
      businessLine: 'mkt',
      country: 'FR',
      deadline,
      deliveryType: 'remix',
      description: '展示鞋面质感',
      durationSeconds: 45,
      platform: 'Amazon',
      products: [
        { color: 'BEIGE', imageUrls: [], styleNo: 'SDLS26012W' },
        { color: 'BLACK', imageUrls: [], styleNo: 'SDLS26012W' },
      ],
    })
    expect(mockTasks.map((task) => task.status)).toEqual(['submitted'])

    await user.click(await screen.findByRole('button', { name: '再提一单' }))
    await waitFor(() => expect(choice('平台', 'Amazon')).toBeChecked())
    expect(choice('业务线', 'MKT')).toBeChecked()
    expect(choice('国家', '法国')).toBeChecked()
    expect(choice('交付类型', '混剪')).toBeChecked()
    expect(within(dialog()).getByRole('textbox', { name: /^自定义时长/ })).toHaveValue('45')
    expect(description()).toHaveValue('')
    expect(
      within(dialog()).queryByRole('radio', { checked: true, name: /^\d\d\/\d\d$/ }),
    ).toBeNull()
    expect(within(dialog()).getByRole('textbox', { name: '款号' })).toBeVisible()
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
    await user.type(description(), '，加字幕')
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

  it('缺项时底部写出还差哪几项，焦点落到第一处，随填随少；一样都不发', async () => {
    const sent = recordWrites()
    const user = await setup()
    await submit(user)
    expect(within(dialog()).getByText('还差款号、业务线、交付日、需求描述')).toBeVisible()
    await waitFor(() =>
      expect(within(dialog()).getByRole('textbox', { name: '款号' })).toHaveFocus(),
    )

    const colors = await pickStyle(user)
    await user.click(choice('业务线', 'JF'))
    expect(within(dialog()).getByText('还差颜色、交付日、需求描述')).toBeVisible()
    await submit(user)
    await waitFor(() =>
      expect(within(colors).getByRole('checkbox', { name: 'BEIGE' })).toHaveFocus(),
    )
    await user.type(within(dialog()).getByRole('textbox', { name: /^自定义时长/ }), '60')
    await saveDraft(user)
    expect(within(dialog()).getByText('视频时长须为 3～50 的整数')).toBeVisible()
    expect(sent).toEqual([])
  })

  it('款号还在输入框里时点保存，先查并加入，再点才保存；Cmd+Enter 直接提交', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(within(dialog()).getByRole('textbox', { name: '款号' }), 'DEMO-01')
    await saveDraft(user)
    expect(await within(dialog()).findByRole('checkbox', { name: 'BLACK' })).toBeChecked()
    expect(sent).toEqual([])

    await user.click(description())
    await user.keyboard('{Meta>}{Enter}{/Meta}')
    expect(within(dialog()).getByText('还差业务线、交付日、需求描述')).toBeVisible()
    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
  })

  it('这个部署没配置款号资料接口时照样能选款保存，不报错', async () => {
    server.use(
      http.get('*/api/catalog-styles', () =>
        HttpResponse.json(
          { code: 'catalog_style_unconfigured', detail: '未配置品牌与 CT 查询' },
          { status: 409 },
        ),
      ),
    )
    const sent = recordWrites()
    const user = await setup()
    await pickStyle(user)
    expect(await within(dialog()).findByText(/^\d{8}_SDLS26012W_US$/)).toBeVisible()
    expect(within(dialog()).queryByRole('alert')).toBeNull()
    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
  })
})

describe('关闭', () => {
  it('没改过直接关，不留草稿', async () => {
    addMockTask('上一单', { creator: mockTaskUser(mockAuthUser), platform: 'Amazon' })
    const sent = recordWrites()
    const user = await setup()
    await waitFor(() => expect(choice('平台', 'Amazon')).toBeChecked())
    await user.keyboard('{Escape}')
    await closed()
    expect(sent).toEqual([])
  })

  it('选过款号的自动存成草稿；点「不保留」删掉它', async () => {
    const sent = recordWrites()
    const user = await setup()
    await pickStyle(user)
    await close(user)
    await closed()
    expect(await screen.findByText('已保存草稿')).toBeVisible()
    expect(mockTasks.map((task) => task.status)).toEqual(['draft'])

    await user.click(screen.getByRole('button', { name: '不保留' }))
    expect(await screen.findByText('已删除草稿')).toBeVisible()
    expect(mockTasks).toEqual([])
    expect(callsOf(sent)).toHaveLength(2)
  })

  it('还没选款号时先问：继续填写留在原处，关闭则不保留', async () => {
    const sent = recordWrites()
    const user = await setup()
    await user.type(description(), '先写一点')
    await close(user)
    expect(within(dialog()).getByText('还没有选款号，关闭后不保留')).toBeVisible()
    await user.click(within(dialog()).getByRole('button', { name: '继续填写' }))
    expect(description()).toHaveValue('先写一点')
    expect(within(dialog()).getByRole('button', { name: '提交需求' })).toBeVisible()

    await close(user)
    await user.click(
      within(dialog()).getAllByRole('button', { name: '关闭' }).at(-1) as HTMLElement,
    )
    await closed()
    expect(sent).toEqual([])
  })

  it('改过的草稿关闭时自动保存；点「不保留」恢复成打开前的内容', async () => {
    const draft = draftOf()
    const user = await setup(draft)
    await user.clear(description())
    await user.type(description(), '改到一半')
    await user.keyboard('{Escape}')
    await closed()
    const stored = mockTasks.find((task) => task.id === draft.id)
    expect(stored?.description).toBe('改到一半')

    await user.click(await screen.findByRole('button', { name: '不保留' }))
    expect(await screen.findByText('已恢复修改前的内容')).toBeVisible()
    expect(stored?.description).toBe('复刻参考片的运镜')
  })
})

describe('参考视频', () => {
  it('上传时显示进度、不能保存；传完能播放，保存时带存储地址', async () => {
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
    await pickStyle(user)
    await user.upload(within(dialog()).getByLabelText('上传参考视频'), video('通勤.mp4'))

    expect(
      await within(references()).findByRole('progressbar', { name: '通勤.mp4 上传进度' }),
    ).toBeVisible()
    expect(within(dialog()).getByText('视频上传中')).toBeVisible()
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled()

    release()
    await user.click(await within(references()).findByRole('button', { name: '播放参考视频 1' }))
    await user.click(
      within(await screen.findByRole('dialog', { name: '参考视频 1' })).getByRole('button', {
        name: '关闭',
      }),
    )
    await saveDraft(user)
    await closed()
    expect(await bodyOf(sent, 0)).toMatchObject({
      referenceUrls: [expect.stringMatching(/^http:\/\/localhost\/mock-oss\//)],
    })
  })

  it('拖进来的视频直接上传，不是视频的不收；上传失败写出原因，移除后才能保存', async () => {
    server.use(
      http.put('*/mock-oss/:uploadId', () => new HttpResponse(null, { status: 403 }), {
        once: true,
      }),
    )
    const user = await setup()
    await pickStyle(user)
    fireEvent.drop(description(), {
      dataTransfer: {
        files: [video('通勤.mp4'), video('封面.png', 'image/png')],
        items: [],
        types: ['Files'],
      },
    })

    expect(await screen.findByText('参考视频只支持视频文件')).toBeVisible()
    expect(await within(dialog()).findByText('请移除上传失败的视频')).toBeVisible()
    expect(within(references()).getByRole('group', { name: /^参考视频 1：./ })).toBeVisible()
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeDisabled()
    await user.click(within(references()).getByRole('button', { name: '移除参考视频 1' }))
    expect(screen.getByRole('button', { name: '保存草稿' })).toBeEnabled()
  })

  it('弹层里粘贴的链接回车加入，不合格或重复的不加并说明；描述框里粘贴链接也算参考视频，别的照常粘贴', async () => {
    const sent = recordWrites()
    const user = await setup()
    await pickStyle(user)
    await user.click(within(references()).getByRole('button', { name: '添加参考视频' }))
    const link = await screen.findByRole('textbox', { name: '参考视频链接' })
    await user.type(link, 'ftp://example.com/a.mp4{Enter}')
    expect(screen.getByText('请填写 http 或 https 开头的链接')).toBeVisible()
    await user.clear(link)
    await user.type(link, 'https://www.tiktok.com/@a/video/1{Enter}')
    expect(within(references()).getByRole('group', { name: '参考视频 1：TikTok' })).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('textbox', { name: '参考视频链接' })).toBeNull())

    await user.click(description())
    await user.paste('https://www.tiktok.com/@a/video/1 https://example.com/b')
    expect(
      within(references()).getByRole('group', { name: '参考视频 2：example.com' }),
    ).toBeVisible()
    expect(within(references()).queryByRole('group', { name: /^参考视频 3/ })).toBeNull()
    await user.paste('照着 https://example.com/c 拍')
    expect(description()).toHaveValue('照着 https://example.com/c 拍')

    await saveDraft(user)
    await closed()
    expect(await bodyOf(sent, 0)).toMatchObject({
      referenceUrls: ['https://www.tiktok.com/@a/video/1', 'https://example.com/b'],
    })
  })
})

describe('复制为新单', () => {
  it('参考项照带：已转存的能播放并传回存储地址，链接照旧，转存失败的写出原因；交付日要重选', async () => {
    const original = addMockTask('原单', {
      referenceUrls: [
        'https://www.tiktok.com/@a/video/1',
        'https://example.com/ref',
        'https://www.instagram.com/reel/x',
      ],
    })
    setMockTransfer(original, 'https://www.tiktok.com/@a/video/1', {
      durationMs: 15000,
      error: null,
      sizeBytes: 1024,
      status: 'ready',
      storedUrl: 'https://oss.test/ref-1.mp4',
    })
    setMockTransfer(original, 'https://www.instagram.com/reel/x', {
      durationMs: null,
      error: '视频已被删除',
      sizeBytes: null,
      status: 'failed',
      storedUrl: '',
    })
    const sent = recordWrites()
    const user = await setup(undefined, mockTaskOutput(original))

    expect(within(references()).getByRole('button', { name: '播放参考视频 1' })).toBeVisible()
    expect(
      within(references()).getByRole('group', { name: '参考视频 2：example.com' }),
    ).toBeVisible()
    expect(
      within(references()).getByRole('group', { name: '参考视频 3：视频已被删除' }),
    ).toBeVisible()
    await saveDraft(user)

    await closed()
    expect(callsOf(sent)).toEqual(['POST /api/tasks'])
    expect(await bodyOf(sent, 0)).toMatchObject({
      deadline: null,
      referenceUrls: [
        'https://oss.test/ref-1.mp4',
        'https://example.com/ref',
        'https://www.instagram.com/reel/x',
      ],
    })
  })
})

describe('继续编辑草稿', () => {
  it('各项预填，不常用的值写在「更多」的位置；保存走整体替换，颜色、产品图与参考链接原样带回', async () => {
    const draft = draftOf()
    const sent = recordWrites()
    const user = await setup(draft)
    expect(dialog()).toHaveAccessibleName(`编辑草稿 #${draft.number}`)

    // 已存的 Black 对上商品库的 BLACK
    expect(await within(dialog()).findByRole('checkbox', { name: 'BLACK' })).toBeChecked()
    expect(description()).toHaveValue('复刻参考片的运镜')
    expect(choice('平台', 'TikTok')).toBeChecked()
    expect(choice('时长', '15 秒')).toBeChecked()
    expect(choice('业务线', 'AMZ')).toBeChecked()
    expect(choice('交付类型', '混剪')).toBeChecked()
    expect(choice('制作方式', '实拍')).toBeChecked()
    expect(within(dialog()).getByRole('button', { name: '自选日期：03/01' })).toBeVisible()
    expect(within(dialog()).getByRole('button', { name: '更多国家：英国' })).toBeVisible()
    expect(
      within(references()).getByRole('group', { name: '参考视频 1：example.com' }),
    ).toBeVisible()
    expect(
      await within(dialog()).findByText(`_TikTok_${draft.number}_GB`, { exact: false }),
    ).toBeVisible()

    await user.click(choice('时长', '20 秒'))
    // 再点一次取消平台
    await user.click(choice('平台', 'TikTok'))
    await saveDraft(user)

    await closed()
    expect(callsOf(sent)).toEqual([`PUT /api/tasks/${draft.id}`])
    expect(await bodyOf(sent, 0)).toMatchObject({
      businessLine: 'amz',
      country: 'GB',
      deadline: '2099-03-01',
      deliveryType: 'remix',
      durationSeconds: 20,
      platform: null,
      productionMethod: 'live',
      products: [{ color: 'Black', imageUrls: ['https://cdn.test/a.png'], styleNo: 'SDKB2307W' }],
      referenceUrls: ['https://example.com/ref'],
    })
  })

  it('草稿已在别处保存过：保存被拒，填的内容留着并就地提示；再点保存以弹窗里的内容为准', async () => {
    const draft = draftOf()
    const sent = recordWrites()
    const user = await setup(draft)
    await user.clear(description())
    await user.type(description(), '改成实拍开场')
    const stored = mockTasks.find((task) => task.id === draft.id)
    if (stored === undefined) throw new Error('缺草稿')
    // 别处保存过：更新时间带微秒，原样传回才对得上
    const elsewhere = '2099-01-01T00:00:00.123456Z'
    Object.assign(stored, { description: '别处改过的描述', updatedAt: elsewhere })

    await saveDraft(user)
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(
      '草稿内容已在其他位置更新，请重新核对后保存',
    )
    expect(description()).toHaveValue('改成实拍开场')
    expect(stored.description).toBe('别处改过的描述')

    await saveDraft(user)
    await closed()
    expect(callsOf(sent)).toEqual([`PUT /api/tasks/${draft.id}`, `PUT /api/tasks/${draft.id}`])
    expect(await bodyOf(sent, 0)).toMatchObject({ expectedUpdatedAt: draft.updatedAt })
    expect(await bodyOf(sent, 1)).toMatchObject({ expectedUpdatedAt: elsewhere })
    expect(stored.description).toBe('改成实拍开场')
  })
})
