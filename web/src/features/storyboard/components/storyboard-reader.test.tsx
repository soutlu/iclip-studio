import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@/shared/ui/toast'
import { workspaceQueryKeys } from '@/shared/workbench'
import { makeGenerationJob } from '@/testing/generation-job'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import {
  STORYBOARD_ARTIFACT as artifact,
  STORYBOARD_CONVERSATION_ID as CONVERSATION_ID,
  STORYBOARD_DOC as document,
  EMPTY_STORYBOARD_DOC as emptyDocument,
  groupPill,
  STORYBOARD_JOBS as jobs,
  STORYBOARD_PATH as PATH,
  provideStoryboard as provide,
  renderStoryboardReader as renderReader,
  replaceText,
  STORYBOARD_RUNNING_JOB as runningJob,
  segmentOf,
} from '@/testing/storyboard-reader'
import { VIDEO_MODELS } from '@/testing/video-models'
import { sessionEnvelope } from '@/testing/ws'
import type { ShotsDocument } from '../shot-document'
import { SUBMIT_HOLD_MS } from '../use-submit-lock'
import { StoryboardReader } from './storyboard-reader'

describe('StoryboardReader', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('共用帧时明确选择第二镜，切帧、帧标记和箭头仍保留该镜头', async () => {
    provide()
    const { router } = await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.click(within(page).getByRole('button', { name: '镜头 2' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:2' }),
    )
    const second = segmentOf(page, '镜头 2')
    expect(second).toHaveAttribute('aria-current', 'true')
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toBeVisible()
    await userEvent.click(within(page).getByRole('button', { name: '下一帧' }))
    expect(within(page).getByRole('img', { name: '镜头组 1 第 1 帧' })).toBeVisible()
    expect(second).toHaveAttribute('aria-current', 'true')
    await userEvent.click(within(page).getByRole('button', { name: '上一帧' }))
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toBeVisible()
    expect(second).toHaveAttribute('aria-current', 'true')
    await userEvent.click(within(second).getByRole('button', { name: '查看第 2 帧' }))
    expect(second).toHaveAttribute('aria-current', 'true')
    expect(segmentOf(page, '镜头 1')).toHaveAttribute('aria-current', 'false')
  })

  it('无帧镜头可查看正文，未关联图片可独立预览，外部导航清除局部镜头选择', async () => {
    provide()
    const { router } = await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.click(within(page).getByRole('button', { name: '镜头 3' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:3' }),
    )
    expect(within(page).getByRole('textbox', { name: '镜头 3 的描述' })).toHaveTextContent(
      '这里保留旁白',
    )
    expect(within(page).queryByRole('button', { name: '打开原图' })).not.toBeInTheDocument()
    await act(async () => {
      await router.navigate({ href: '/?shot=1&content=unreferenced' })
    })
    expect(within(page).getByRole('img', { name: '镜头组 1 第 3 帧' })).toHaveAttribute(
      'src',
      'https://example.com/unassigned.png',
    )
    for (const segment of within(page).getAllByRole('group', { name: /^(全局设定|镜头 \d)$/ }))
      expect(segment).toHaveAttribute('aria-current', 'false')
    await act(async () => {
      await router.navigate({ href: '/?shot=1&content=scene:1&frame=1' })
    })
    expect(segmentOf(page, '镜头 1')).toHaveAttribute('aria-current', 'true')
  })

  it('帧箭头沿当前内容引用顺序导航、到头的一侧不出现、点了不开原图；↑↓ 切组、换组时默认选中全局设定，编辑器里的方向键不切组', async () => {
    provide()
    const { router } = await renderReader('/?shot=1&content=scene:1&frame=2')
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    expect(within(page).queryByRole('button', { name: '上一帧' })).not.toBeInTheDocument()
    await userEvent.click(within(page).getByRole('button', { name: '下一帧' }))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:1', frame: 1 }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(within(page).queryByRole('button', { name: '下一帧' })).not.toBeInTheDocument()
    expect(within(page).getByRole('button', { name: '上一帧' })).toBeVisible()

    within(page).getByRole('textbox', { name: '镜头 1 的描述' }).focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:1', frame: 1 })

    groupPill().focus()
    await userEvent.keyboard('{ArrowDown}')
    await waitFor(() => expect(router.state.location.search).toEqual({ shot: 2 }))
    expect(groupPill()).toHaveAccessibleName('镜头组 2 / 2，展开镜头组列表')
    expect(screen.queryByRole('menu', { name: '镜头组列表' })).not.toBeInTheDocument()
    const second = screen.getByRole('region', { name: '镜头组 2' })
    expect(segmentOf(second, '全局设定')).toHaveAttribute('aria-current', 'true')
    await userEvent.keyboard('{ArrowUp}')
    await waitFor(() => expect(router.state.location.search).toEqual({ shot: 1 }))
  })

  it('生成任务帧到了立刻重拉记录，不等轮询', async () => {
    provide()
    let served = 0
    server.use(
      http.get('*/api/generations', ({ request }) => {
        if (new URL(request.url).searchParams.get('kind') === 'image')
          return HttpResponse.json({ items: [] })
        served += 1
        const finished = {
          ...runningJob,
          outputUrl: 'https://example.com/new.mp4',
          status: 'completed',
        }
        return HttpResponse.json({ items: [served === 1 ? runningJob : finished] })
      }),
    )
    const { socket } = await renderReader()
    await screen.findByRole('region', { name: '镜头组 1' })
    const tray = await screen.findByRole('region', { name: '本组素材片' })
    expect(within(tray).getByRole('button', { name: /生成中$/ })).toBeVisible()
    expect(within(tray).queryByRole('button', { name: /的素材片$/ })).not.toBeInTheDocument()

    act(() => {
      socket.deliver({
        ...sessionEnvelope(CONVERSATION_ID),
        type: 'event.generation.changed',
        session_id: CONVERSATION_ID,
        payload: {
          id: runningJob.id,
          kind: 'video',
          operation: 'generate',
          status: 'completed',
          shot_index: 1,
        },
      })
    })

    expect(await within(tray).findByRole('button', { name: /的素材片$/ })).toBeVisible()
    expect(within(tray).queryByRole('button', { name: /生成中$/ })).not.toBeInTheDocument()
    expect(served).toBe(2)
  })

  it('参考帧的图片任务挂在帧上：先排队，推送后变成有新结果，看过编辑器就清掉', async () => {
    provide()
    const imageJob = makeGenerationJob({
      id: 'c3d4e5f6-7a8b-4c9d-8e0f-1a2b3c4d5e6f',
      createdAt: '2026-09-01T10:05:00Z',
      kind: 'image',
      metadata: { frame: 2, shot: 1 },
      request: { prompt: '换个颜色', referenceImageUrls: [] },
      status: 'pending',
    })
    let imageReads = 0
    let frameImageQuery: URLSearchParams | undefined
    server.use(
      http.get('*/api/generations', ({ request }) => {
        const query = new URL(request.url).searchParams
        if (query.get('kind') !== 'image') return HttpResponse.json({ items: jobs })
        if (imageReads === 0) frameImageQuery = query
        imageReads += 1
        const finished = {
          ...imageJob,
          outputUrl: 'https://example.com/edited.png',
          status: 'completed',
        }
        return HttpResponse.json({ items: [imageReads === 1 ? imageJob : finished] })
      }),
    )
    const { socket } = await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    expect(await within(page).findByText('排队中')).toBeVisible()
    expect(frameImageQuery?.get('operation')).toBe('generate')
    await userEvent.click(within(page).getByRole('button', { name: '下一帧' }))
    expect(within(page).getByRole('img', { name: '镜头组 1 第 1 帧' })).toBeVisible()
    expect(within(page).queryByText('排队中')).not.toBeInTheDocument()
    await userEvent.click(within(page).getByRole('button', { name: '上一帧' }))
    expect(within(page).getByText('排队中')).toBeVisible()

    act(() => {
      socket.deliver({
        ...sessionEnvelope(CONVERSATION_ID),
        type: 'event.generation.changed',
        session_id: CONVERSATION_ID,
        payload: {
          id: imageJob.id,
          kind: 'image',
          operation: 'generate',
          status: 'completed',
          metadata: { frame: 2, shot: 1 },
        },
      })
    })

    const view = await within(page).findByRole('button', { name: '有新结果 · 查看' })
    await userEvent.click(view)
    const editor = await screen.findByRole('dialog', { name: '编辑图片 镜头组 1 · 帧 @2' })
    await waitFor(() =>
      expect(
        within(within(editor).getByRole('group', { name: '该帧的图片' })).getByRole('button', {
          pressed: true,
        }),
      ).toBeVisible(),
    )
    expect(within(editor).getByRole('slider', { name: '对比分割线' })).toBeVisible()
    await userEvent.click(within(editor).getByRole('button', { name: '关闭图片编辑' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /^编辑图片/ })).not.toBeInTheDocument(),
    )

    expect(within(page).queryByRole('button', { name: '有新结果 · 查看' })).not.toBeInTheDocument()
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toBeVisible()
    await waitFor(() =>
      expect(within(page).getByRole('button', { name: '编辑图片' })).toHaveFocus(),
    )
  })

  describe('画幅与视频模型互相过滤', () => {
    const recordPosts = () => {
      const posted: { aspect_ratio?: string; model?: string }[] = []
      server.use(
        http.post('*/api/generations/video', async ({ request }) => {
          posted.push((await request.json()) as { aspect_ratio?: string; model?: string })
          return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
        }),
      )
      return posted
    }
    const bar = () => screen.getByRole('group', { name: '出片工具栏' })
    const model = (name: string) =>
      within(within(bar()).getByRole('radiogroup', { name: '视频模型' })).getByRole('radio', {
        name,
      })
    const generateOnce = async (posted: unknown[]) => {
      const generate = within(bar()).getByRole('button', { name: '生成第 1 组' })
      await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
      await userEvent.click(generate)
      await waitFor(() => expect(posted).toHaveLength(1))
    }

    it('模型分段按 wan3 · sd2.5flash · sd2.5 排列，悬停显示完整 id', async () => {
      provide()
      await renderReader()
      const models = await within(bar()).findByRole('radiogroup', { name: '视频模型' })
      expect(
        within(models)
          .getAllByRole('radio')
          .map((item) => item.textContent),
      ).toEqual(['wan3', 'sd2.5flash', 'sd2.5'])
      expect(model('sd2.5')).toBeChecked()
      expect(model('sd2.5')).toHaveAttribute('title', 'vendor-a-seedance-2-5')
    })

    it('选 wan3 时画幅菜单不列 21:9；画幅是 21:9 时 wan3 置灰、点不中并说明原因，出片发可用模型与 21:9', async () => {
      const files = provide()
      const posted = recordPosts()
      const user = userEvent.setup()
      await renderReader()
      await screen.findByRole('region', { name: '镜头组 1' })
      const aspect = within(bar()).getByRole('button', { name: '画幅' })
      const aspectMenu = async () => {
        await user.click(aspect)
        return screen.findByRole('menu', { name: '画幅' })
      }

      await user.click(await within(bar()).findByRole('radio', { name: 'wan3' }))
      expect(model('wan3')).toBeChecked()
      let menu = await aspectMenu()
      expect(
        within(menu)
          .getAllByRole('menuitemradio')
          .map((item) => item.textContent),
      ).toEqual(['1:1', '3:4', '4:3', '9:16', '16:9'])
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

      await user.click(model('sd2.5flash'))
      menu = await aspectMenu()
      await user.click(within(menu).getByRole('menuitemradio', { name: '21:9' }))
      await waitFor(() => expect(files.writes).toHaveLength(1))
      expect(files.snapshot().aspect_ratio).toBe('21:9')
      expect(aspect).toHaveTextContent('21:9')

      expect(model('wan3')).toHaveAttribute('aria-disabled', 'true')
      await user.click(model('wan3'))
      expect(await screen.findByRole('tooltip')).toHaveTextContent('该模型不支持 21:9 画幅')
      expect(model('wan3')).not.toBeChecked()
      expect(model('sd2.5flash')).toBeChecked()
      expect(within(bar()).queryByRole('alert')).toBeNull()

      await generateOnce(posted)
      expect(posted[0]).toMatchObject({
        aspect_ratio: '21:9',
        model: 'vendor-a-seedance-2-5-flash',
      })
    })

    it('分镜已是 21:9、默认模型是 wan3 时照旧选着 wan3、不置灰，状态行说明不支持，但不替用户改也不拦', async () => {
      provide({ ...document, aspect_ratio: '21:9' })
      server.use(
        http.get('*/api/generations/video-models', () =>
          HttpResponse.json({ ...VIDEO_MODELS, default: 'wan3.0-video' }),
        ),
      )
      const posted = recordPosts()
      await renderReader()
      await waitFor(() => expect(model('wan3')).toBeChecked())
      expect(model('wan3')).not.toHaveAttribute('aria-disabled')
      expect(
        await within(bar()).findByRole('alert', { name: 'wan3.0-video 不支持 21:9 画幅' }),
      ).toBeVisible()

      await generateOnce(posted)
      expect(posted[0]).toMatchObject({ aspect_ratio: '21:9', model: 'wan3.0-video' })
    })
  })

  it('画幅不在档位里时照原样显示并勾着它；选择器能只用键盘操作', async () => {
    const files = provide({ ...document, aspect_ratio: '2.39:1' })
    const user = userEvent.setup()
    await renderReader()
    await screen.findByRole('region', { name: '镜头组 1' })
    const bar = screen.getByRole('group', { name: '出片工具栏' })
    const aspect = within(bar).getByRole('button', { name: '画幅' })
    expect(aspect).toHaveTextContent('2.39:1')

    act(() => aspect.focus())
    await user.keyboard('{Enter}')
    const menu = await screen.findByRole('menu', { name: '画幅' })
    const items = within(menu).getAllByRole('menuitemradio')
    expect(items[0]).toHaveAccessibleName('2.39:1')
    expect(items[0]).toBeChecked()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(files.writes).toHaveLength(1))
    expect(files.snapshot().aspect_ratio).toBe('1:1')
    expect(aspect).toHaveTextContent('1:1')
    await waitFor(() => expect(aspect).toHaveFocus())

    const models = await within(bar).findByRole('radiogroup', { name: '视频模型' })
    const current = within(models).getByRole('radio', { name: 'sd2.5' })
    expect(current).toBeChecked()
    act(() => current.focus())
    await user.keyboard('{ArrowLeft}')
    const flash = within(models).getByRole('radio', { name: 'sd2.5flash' })
    expect(flash).toHaveFocus()
    await user.keyboard(' ')
    expect(flash).toBeChecked()
    expect(current).not.toBeChecked()
  })

  it('提交出片全程只有主按钮变化，工具条其他控件都不禁用', async () => {
    provide()
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.post('*/api/generations/video', async () => {
        await held
        return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
      }),
    )
    await renderReader()
    await screen.findByRole('region', { name: '镜头组 1' })
    const bar = screen.getByRole('group', { name: '出片工具栏' })
    await within(bar).findByRole('radiogroup', { name: '视频模型' })
    const controls = [
      within(bar).getByRole('button', { name: '画幅' }),
      within(bar).getByRole('button', { name: '生成音频' }),
      ...within(bar).getAllByRole('radio'),
    ]
    expect(controls.length).toBeGreaterThan(3)
    const expectControlsEnabled = () => {
      for (const control of controls) expect(control).toBeEnabled()
    }

    await userEvent.click(within(bar).getByRole('button', { name: '生成第 1 组' }))
    expect(await within(bar).findByRole('button', { name: '提交中…' })).toBeVisible()
    expectControlsEnabled()

    release()
    expect(await within(bar).findByRole('button', { name: '已提交' })).toBeVisible()
    expectControlsEnabled()
  })

  describe('受理后的停留', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('接口马上 202：写「已提交」，1.5 秒内再点不发第二个请求、列表已刷新，过后恢复可点', async () => {
      provide()
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      let reads = 0
      let posts = 0
      server.use(
        http.get('*/api/generations', () => {
          reads += 1
          return HttpResponse.json({ items: jobs })
        }),
        http.post('*/api/generations/video', () => {
          posts += 1
          return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
        }),
      )
      await renderReader()
      await screen.findByRole('region', { name: '镜头组 1' })
      const bar = screen.getByRole('group', { name: '出片工具栏' })
      const generate = within(bar).getByRole('button', { name: '生成第 1 组' })
      await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
      const readsBefore = reads

      await user.click(generate)
      expect(await within(bar).findByRole('button', { name: '已提交' })).toBe(generate)
      await waitFor(() => expect(reads).toBeGreaterThan(readsBefore))
      expect(generate).toHaveAccessibleName('已提交')

      await user.click(generate)
      act(() => {
        vi.advanceTimersByTime(SUBMIT_HOLD_MS - 500)
      })
      await user.click(generate)
      expect(generate).toHaveAccessibleName('已提交')
      expect(generate).toHaveAttribute('aria-disabled', 'true')
      expect(posts).toBe(1)

      act(() => {
        vi.advanceTimersByTime(500)
      })
      await waitFor(() => expect(generate).toHaveAccessibleName('生成第 1 组'))
      expect(generate).not.toHaveAttribute('aria-disabled')
      await user.click(generate)
      await waitFor(() => expect(posts).toBe(2))
    })
  })

  it('服务端拒收出片时在出片按钮旁提示原话，不弹全局提示、不刷新记录，不打勾、立刻能重试', async () => {
    provide()
    let reads = 0
    let posts = 0
    server.use(
      http.get('*/api/generations', () => {
        reads += 1
        return HttpResponse.json({ items: jobs })
      }),
      http.post('*/api/generations/video', () => {
        posts += 1
        return HttpResponse.json(
          { detail: '视频生成仅支持模型 vendor-a-seedance-2-5' },
          { status: 422 },
        )
      }),
    )
    await renderReader()
    await screen.findByRole('region', { name: '镜头组 1' })
    const generate = screen.getByRole('button', { name: '生成第 1 组' })
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
    const readsBefore = reads

    await userEvent.click(generate)

    const toolbar = screen.getByRole('group', { name: '出片工具栏' })
    expect(await within(toolbar).findByRole('alert', { name: /视频生成仅支持模型/ })).toBeVisible()
    expect(toolbar).toContainElement(generate)
    const toasts = screen.queryByRole('region', { name: /Notifications/ })
    expect(toasts === null ? null : within(toasts).queryByText(/视频生成仅支持模型/)).toBeNull()
    expect(reads).toBe(readsBefore)
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
    expect(generate).toHaveAccessibleName('生成第 1 组')
    await userEvent.click(generate)
    await waitFor(() => expect(posts).toBe(2))
  })

  it('视频模型清单读不到时说明原因，不能出片', async () => {
    provide()
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ detail: '配置没加载' }, { status: 503 }),
      ),
    )
    await renderReader()
    await screen.findByRole('region', { name: '镜头组 1' })
    const bar = screen.getByRole('group', { name: '出片工具栏' })
    await waitFor(() =>
      expect(within(bar).getByRole('group', { name: '视频模型' })).toHaveTextContent(
        '视频模型读取失败',
      ),
    )
    expect(within(bar).queryByRole('radiogroup', { name: '视频模型' })).toBeNull()
    const generate = screen.getByRole('button', { name: '生成第 1 组' })
    expect(generate).toHaveAttribute('aria-disabled', 'true')

    expect(generate).toHaveAccessibleDescription('视频模型读取失败')
    const reason = window.document.getElementById(generate.getAttribute('aria-describedby') ?? '')
    expect(screen.getByRole('group', { name: '出片工具栏' })).toContainElement(reason)
    expect(reason).toBeVisible()
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('刷新文件后保留所选镜头，失效的图片选择使用该镜头当前引用', async () => {
    provide()
    const { queryClient, router } = await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.click(
      within(segmentOf(page, '镜头 2')).getByRole('button', { name: '查看第 2 帧' }),
    )
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:2', frame: 2 }),
    )
    const latest: ShotsDocument = {
      ...document,
      shots: document.shots.map((shot) =>
        shot.index === 1
          ? {
              ...shot,
              image_urls: shot.image_urls.map((url, index) =>
                index === 1 ? 'https://example.com/new.png' : url,
              ),
              prompt: {
                ...shot.prompt,
                timeline: shot.prompt.timeline.map((item, index) =>
                  index === 1
                    ? { ...item, prompt: '第二镜改用第一张图 @Image1。', image_indexes: [1] }
                    : item,
                ),
              },
            }
          : shot,
      ),
    }
    provide(latest, 2)
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.file(CONVERSATION_ID, PATH),
      })
    })
    expect(await within(page).findByRole('textbox', { name: '镜头 2 的描述' })).toBeVisible()
    expect(within(page).getByRole('img', { name: '镜头组 1 第 1 帧' })).toHaveAttribute(
      'src',
      'https://example.com/one.png',
    )
    expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:2', frame: 2 })
  })

  it('文件内容无效时明确显示读取错误', async () => {
    provide('{ invalid JSON')
    await renderWithProviders(
      <StoryboardReader artifact={artifact} conversationId={CONVERSATION_ID} readOnly={false} />,
      { initialPath: '/?shot=1&content=scene:1' },
    )
    expect(await screen.findByText('文件格式不正确，镜头组读取失败')).toBeVisible()
    expect(screen.queryByRole('region', { name: /镜头组 \d/ })).not.toBeInTheDocument()
  })

  it('编辑当前镜头更新派生引用，删除全部引用后仍可编辑、撤销，其他字段保持原值', async () => {
    const files = provide()
    await renderReader('/?shot=1&content=scene:1&frame=2')
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.click(within(page).getByRole('button', { name: '镜头 2' }))
    const editor = within(page).getByRole('textbox', { name: '镜头 2 的描述' })
    await replaceText(editor, '新的无图正文。')
    expect(within(page).getByRole('textbox', { name: '镜头 2 的描述' })).toHaveTextContent(
      '新的无图正文。',
    )
    expect(within(page).queryByRole('button', { name: '打开原图' })).not.toBeInTheDocument()
    await screen.findByText('已保存', undefined, { timeout: 3000 })
    const saved = files.snapshot()
    expect(saved.shots[0]?.prompt.timeline[1]).toEqual({
      timestamps: [3.25, 5],
      prompt: '新的无图正文。',
      image_indexes: [],
    })
    expect(saved.shots[0]?.prompt.global_settings).toBe(document.shots[0]?.prompt.global_settings)
    expect(saved.shots[0]?.prompt.timeline[0]).toEqual(document.shots[0]?.prompt.timeline[0])
    expect(saved.shots[0]?.image_urls).toEqual(document.shots[0]?.image_urls)
    expect(saved.shots[1]).toEqual(document.shots[1])
    editor.focus()
    await userEvent.keyboard('{Control>}z{/Control}')
    expect(within(page).getByRole('textbox', { name: '镜头 2 的描述' })).toHaveTextContent(
      '共用同一帧继续动作',
    )
  })

  it('非法引用保留在当前编辑器供修正，不保存、不跳镜也不创建无效图片', async () => {
    const files = provide(emptyDocument)
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    const editor = within(page).getByRole('textbox', { name: '镜头 1 的描述' })
    await replaceText(editor, '暂时输入 @Image9。')
    expect(await screen.findByRole('alert', undefined, { timeout: 3000 })).toHaveTextContent(
      '本组暂无图片',
    )
    expect(files.writes).toEqual([])
    expect(editor).toHaveTextContent('暂时输入 @9。')
    expect(within(page).queryByRole('button', { name: '打开原图' })).not.toBeInTheDocument()
    expect(within(page).getByRole('button', { name: '查看第 9 帧' })).toBeVisible()
    await replaceText(editor, '已修正的正文。')
    await screen.findByText('已保存', undefined, { timeout: 3000 })
    expect(files.snapshot().shots[0]?.prompt.timeline[0]?.prompt).toBe('已修正的正文。')
  })

  it('顶栏复制拷走整组全文：读的是刚改完的全局设定与原始标记；段内复制只拷这一段', async () => {
    const user = userEvent.setup()
    const copied = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const files = provide()
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await user.click(within(segmentOf(page, '镜头 1')).getByRole('button', { name: '复制镜头 1' }))
    expect(copied).toHaveBeenLastCalledWith(document.shots[0]?.prompt.timeline[0]?.prompt)
    const settings = '  新设定 @Image01。\n\n保留换行。  '
    await replaceText(within(page).getByRole('textbox', { name: '全局设定' }), settings)
    await screen.findByText('已保存', undefined, { timeout: 3000 })
    expect(files.snapshot().shots[0]?.prompt.global_settings).toBe(settings)
    expect(files.snapshot().shots[0]?.prompt.timeline).toEqual(document.shots[0]?.prompt.timeline)
    await user.click(screen.getByRole('button', { name: '复制完整提示词' }))
    expect(copied).toHaveBeenLastCalledWith(
      '根据下面的全局设定要求和镜头描述生成一段写实视频。\n\n' +
        settings +
        '\n\n镜头：\n0–2.5秒   模特走出门厅 @Image2，再看向鞋面 @Image1。\n' +
        '\n3.25–5秒 共用同一帧继续动作 @Image2，再次看向 @Image1。\n' +
        '5–6秒 这里保留旁白，没有图片引用。\n' +
        '不要生成字幕，不要生成背景音乐。',
    )
  })

  it('文案列逐段编辑镜头正文，各段互不干扰且引用编号随正文重算', async () => {
    const files = provide()
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await replaceText(
      within(page).getByRole('textbox', { name: '镜头 2 的描述' }),
      '改后的第二镜 @Image1。',
    )
    await replaceText(
      within(page).getByRole('textbox', { name: '镜头 3 的描述' }),
      '改后的第三镜。',
    )
    await screen.findByText('已保存', undefined, { timeout: 3000 })
    const saved = files.snapshot().shots[0]
    expect(saved?.prompt.timeline[1]).toEqual({
      image_indexes: [1],
      prompt: '改后的第二镜 @Image1。',
      timestamps: [3.25, 5],
    })
    expect(saved?.prompt.timeline[2]?.prompt).toBe('改后的第三镜。')
    expect(saved?.prompt.timeline[0]).toEqual(document.shots[0]?.prompt.timeline[0])
    expect(saved?.prompt.global_settings).toBe(document.shots[0]?.prompt.global_settings)
    expect(within(page).getByRole('textbox', { name: '镜头 2 的描述' })).toHaveTextContent(
      '改后的第二镜 @1。',
    )
  })

  describe('正文里敲 @ 选图', () => {
    it('只读时敲 @ 不弹出选图，也不写工作区', async () => {
      const files = provide()
      await renderReader('/?shot=1&content=scene:2', true)
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const editor = within(page).getByRole('textbox', { name: '镜头 2 的描述' })
      act(() => editor.focus())
      await userEvent.keyboard('@')
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(screen.queryByRole('listbox', { name: '插入参考图' })).not.toBeInTheDocument()
      expect(files.writes).toEqual([])
    })
  })

  describe('文案列的镜头条、时间轴与摘要', () => {
    it('默认全文；收成摘要后未选中的段收起，全局设定可单独展开，选区不变', async () => {
      provide()
      const { router } = await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const names = ['全局设定', '镜头 1', '镜头 2', '镜头 3']
      const clamped = () =>
        names.map((name) => segmentOf(page, name).getAttribute('data-clamped') === 'true')
      expect(clamped()).toEqual([false, false, false, false])
      expect(within(page).queryByRole('button', { name: '展开' })).toBeNull()

      await userEvent.click(within(page).getByRole('button', { name: '收起为摘要' }))
      expect(clamped()).toEqual([true, false, true, true])
      const expand = within(segmentOf(page, '全局设定')).getByRole('button', { name: '展开' })
      expect(expand).toHaveAttribute('aria-expanded', 'false')

      await userEvent.click(expand)
      expect(within(page).getByRole('button', { name: '收起' })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      expect(clamped()).toEqual([false, false, true, true])
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:1' })

      await userEvent.click(within(page).getByRole('button', { name: '镜头 2' }))
      await waitFor(() => expect(segmentOf(page, '镜头 2')).toHaveAttribute('aria-current', 'true'))
      expect(clamped()).toEqual([false, true, false, true])

      await userEvent.click(within(page).getByRole('button', { name: '显示全文' }))
      expect(clamped()).toEqual([false, false, false, false])
      expect(within(page).queryByRole('button', { name: /^(展开|收起)$/ })).toBeNull()
    })

    it('标题行的引用帧缩略图按正文顺序排，点一张选中这一镜和这一帧', async () => {
      provide()
      const { router } = await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const second = segmentOf(page, '镜头 2')
      expect(
        within(second)
          .getAllByRole('button', { name: /^在舞台查看 @\d+$/ })
          .map((thumb) => thumb.getAttribute('aria-label')),
      ).toEqual(['在舞台查看 @2', '在舞台查看 @1'])

      await userEvent.click(within(second).getByRole('button', { name: '在舞台查看 @1' }))
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:2', frame: 1 }),
      )
      expect(second).toHaveAttribute('aria-current', 'true')
      expect(within(page).getByRole('img', { name: '镜头组 1 第 1 帧' })).toBeVisible()
      expect(
        within(segmentOf(page, '镜头 3')).queryByRole('button', { name: /^在舞台查看/ }),
      ).toBeNull()
    })
  })
})
