import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from '@/shared/ui/toast'
import { workspaceQueryKeys } from '@/shared/workbench'
import { pasteFilesIntoComposer } from '@/testing/editor'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { openAddImage } from '@/testing/storyboard'
import {
  STORYBOARD_CONVERSATION_ID as CONVERSATION_ID,
  deferred,
  STORYBOARD_DOC as document,
  editorOf,
  EMPTY_STORYBOARD_DOC as emptyDocument,
  findTakes,
  groupPill,
  imageFile,
  STORYBOARD_JOBS as jobs,
  openShot,
  openVideoModelMenu,
  patchShot1,
  STORYBOARD_PATH as PATH,
  pickVideoModel,
  provideStoryboard as provide,
  renderStoryboardReader as renderReader,
  replaceText,
  STORYBOARD_RUNNING_JOB as runningJob,
  segmentOf,
  takeCard,
  videoModelButton,
} from '@/testing/storyboard-reader'
import { VIDEO_CLIP_MODELS, VIDEO_MODELS } from '@/testing/video-models'
import { SUBMIT_HOLD_MS } from '../use-submit-lock'
import { StoryboardReader } from './storyboard-reader'

const bar = () => screen.getByRole('group', { name: '出片工具栏' })
const shot1 = () => screen.findByRole('region', { name: '镜头组 1' })
const btn = (root: HTMLElement, name: string | RegExp) => within(root).getByRole('button', { name })
const resolutions = () => within(within(bar()).getByRole('radiogroup', { name: '分辨率' }))
const resolutionTexts = () =>
  resolutions()
    .getAllByRole('radio')
    .map((r) => r.textContent)
const recordVideoPosts = () => {
  const posted: Record<string, unknown>[] = []
  server.use(
    http.post('*/api/generations/video', async ({ request }) => {
      posted.push((await request.json()) as Record<string, unknown>)
      return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
    }),
  )
  return posted
}

describe('StoryboardReader · 阅读、编辑与出片', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('导航与摘要：共用帧切帧留镜、缩略图跳转、未引用与无帧、键盘切组、摘要折叠', async () => {
    provide()
    const user = userEvent.setup()
    const { router } = await renderReader('/?shot=1&content=scene:1&frame=2')
    const page = await shot1()

    expect(within(page).queryByRole('button', { name: '上一帧' })).toBeNull()
    await user.click(btn(page, '下一帧'))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:1', frame: 1 }),
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(within(page).queryByRole('button', { name: '下一帧' })).toBeNull()

    const second = segmentOf(page, '镜头 2')
    expect(
      within(second)
        .getAllByRole('button', { name: /^在舞台查看 @\d+$/ })
        .map((el) => el.getAttribute('aria-label')),
    ).toEqual(['在舞台查看 @2', '在舞台查看 @1'])
    await user.click(btn(second, '在舞台查看 @1'))
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:2', frame: 1 }),
    )
    await user.click(btn(page, '上一帧'))
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toBeVisible()
    await user.click(btn(second, '查看第 2 帧'))
    expect(second).toHaveAttribute('aria-current', 'true')
    expect(segmentOf(page, '镜头 1')).toHaveAttribute('aria-current', 'false')

    const clamped = () =>
      ['全局设定', '镜头 1', '镜头 2', '镜头 3'].map(
        (n) => segmentOf(page, n).getAttribute('data-clamped') === 'true',
      )
    await user.click(btn(page, '收起为摘要'))
    expect(clamped()).toEqual([true, true, false, true])
    await user.click(btn(segmentOf(page, '全局设定'), '展开'))
    expect(clamped()).toEqual([false, true, false, true])
    await user.click(btn(page, '显示全文'))
    expect(clamped()).toEqual([false, false, false, false])

    await user.click(btn(page, '镜头 3'))
    expect(within(page).queryByRole('button', { name: '打开原图' })).toBeNull()
    await act(() => router.navigate({ href: '/?shot=1&content=unreferenced' }))
    expect(within(page).getByRole('img', { name: '镜头组 1 第 3 帧' })).toHaveAttribute(
      'src',
      'https://example.com/unassigned.png',
    )
    for (const seg of within(page).getAllByRole('group', { name: /^(全局设定|镜头 \d)$/ }))
      expect(seg).toHaveAttribute('aria-current', 'false')

    editorOf(page, '镜头 1 的描述').focus()
    await user.keyboard('{ArrowDown}')
    expect(router.state.location.search).toMatchObject({ shot: 1 })
    groupPill().focus()
    await user.keyboard('{ArrowDown}')
    await waitFor(() => expect(router.state.location.search).toEqual({ shot: 2 }))
    expect(segmentOf(screen.getByRole('region', { name: '镜头组 2' }), '全局设定')).toHaveAttribute(
      'aria-current',
      'true',
    )
    await user.keyboard('{ArrowUp}')
    await waitFor(() => expect(router.state.location.search).toEqual({ shot: 1 }))
  })

  it('刷新保留所选镜头并回退失效帧；文件内容无效时提示读取错误', async () => {
    const state = provide()
    const first = await renderReader()
    const page = await shot1()
    await userEvent.click(btn(segmentOf(page, '镜头 2'), '查看第 2 帧'))
    state.mutateRemote((doc) =>
      patchShot1(doc, (s) => ({
        ...s,
        prompt: {
          ...s.prompt,
          timeline: s.prompt.timeline.map((t, i) =>
            i === 1 ? { ...t, prompt: '改用首图 @Image1。', image_indexes: [1] } : t,
          ),
        },
      })),
    )
    await act(() =>
      first.queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.file(CONVERSATION_ID, PATH),
      }),
    )
    await waitFor(() =>
      expect(within(page).getByRole('img', { name: '镜头组 1 第 1 帧' })).toHaveAttribute(
        'src',
        'https://example.com/one.png',
      ),
    )
    first.unmount()

    provide('{ invalid JSON')
    await renderWithProviders(
      <StoryboardReader
        artifact={{
          id: `file:${PATH}`,
          source: { kind: 'file', path: PATH, version: 1 },
          title: '分镜',
          type: 'storyboard',
        }}
        conversationId={CONVERSATION_ID}
        readOnly={false}
      />,
      { initialPath: '/?shot=1&content=scene:1' },
    )
    expect(await screen.findByText('文件格式不正确，镜头组读取失败')).toBeVisible()
    expect(screen.queryByRole('region', { name: /镜头组 \d/ })).toBeNull()
  })

  it('编辑全局设定与多段镜头：派生引用重算、支持撤销、复制段与整组全文、校验非法引用', async () => {
    const user = userEvent.setup()
    const copied = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    const files = provide()
    const first = await renderReader('/?shot=1&content=scene:1&frame=2')
    const page = await shot1()

    await user.click(btn(segmentOf(page, '镜头 1'), '复制镜头 1'))
    expect(copied).toHaveBeenLastCalledWith(document.shots[0]?.prompt.timeline[0]?.prompt)

    const settings = '  新设定 @Image01。\n\n保留换行。  '
    await replaceText(editorOf(page, '全局设定'), settings)
    const scene2 = editorOf(page, '镜头 2 的描述')
    await replaceText(scene2, '新的无图正文。')
    expect(within(page).queryByRole('button', { name: '打开原图' })).toBeNull()
    await replaceText(editorOf(page, '镜头 3 的描述'), '改后的第三镜 @Image1。')
    await screen.findByText('已保存')

    const saved = files.snapshot()
    expect(saved.shots[0]?.prompt.global_settings).toBe(settings)
    expect(saved.shots[0]?.prompt.timeline[1]).toEqual({
      timestamps: [3.25, 5],
      prompt: '新的无图正文。',
      image_indexes: [],
    })
    expect(saved.shots[0]?.prompt.timeline[2]?.image_indexes).toEqual([1])
    expect(saved.shots[1]).toEqual(document.shots[1])

    await user.click(screen.getByRole('button', { name: '复制完整提示词' }))
    expect(copied).toHaveBeenLastCalledWith(expect.stringContaining(`${settings}\n\n镜头：\n`))
    scene2.focus()
    await user.keyboard('{Control>}z{/Control}')
    expect(scene2).toHaveTextContent('共用同一帧继续动作')
    first.unmount()

    const emptyFiles = provide(emptyDocument)
    await renderReader()
    const p2 = await shot1()
    const ed = editorOf(p2, '镜头 1 的描述')
    await replaceText(ed, '暂时输入 @Image9。')
    expect(await screen.findByRole('alert')).toHaveTextContent('本组暂无图片')
    expect(emptyFiles.writes).toEqual([])
    await replaceText(ed, '已修正的正文。')
    await screen.findByText('已保存')
    expect(emptyFiles.snapshot().shots[0]?.prompt.timeline[0]?.prompt).toBe('已修正的正文。')
  })

  it('生成前自动落盘并锁定编辑与换图，合并远端画幅，并发保存与迟到旧读不覆盖草稿', async () => {
    const files = provide()
    const posted = recordVideoPosts()
    const save = deferred()
    let uploadSigns = 0
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/uploads/sign')) uploadSigns += 1
    })

    const first = await renderReader('/?shot=1&content=scene:1', false, 600)
    const page = await shot1()
    const globalEd = editorOf(page, '全局设定')
    const replaceInput = within(page).getByLabelText('选择替换图片')
    files.delaySave(save.promise)
    await replaceText(globalEd, '准备生成的设定 @Image1。')
    await replaceText(editorOf(page, '镜头 2 的描述'), '展示者转动产品。')
    await userEvent.click(btn(bar(), '生成第 1 组'))

    await waitFor(() => expect(files.writes).toHaveLength(1))
    expect(posted).toEqual([])
    expect(globalEd).toHaveAttribute('contenteditable', 'false')
    act(() => globalEd.focus())
    await userEvent.keyboard('@')
    expect(screen.queryByRole('listbox', { name: '插入参考图' })).toBeNull()
    pasteFilesIntoComposer(globalEd, [imageFile()])
    expect(btn(page, '替换图片')).toBeDisabled()
    fireEvent.change(replaceInput, { target: { files: [imageFile()] } })

    files.delaySave(undefined)
    save.release()
    await waitFor(() => expect(posted).toHaveLength(1))
    expect(uploadSigns).toBe(0)
    expect(posted[0]).toMatchObject({ shot: files.snapshot().shots[0]?.prompt, shot_index: 1 })
    await waitFor(() => expect(globalEd).toHaveAttribute('contenteditable', 'true'))
    expect(await openAddImage(globalEd)).toBeVisible()
    await userEvent.keyboard('{Escape}')
    first.unmount()

    const files2 = provide()
    const posted2 = recordVideoPosts()
    const { queryClient } = await renderReader('/?shot=1')
    const staleRead = deferred()
    files2.delayRead(staleRead.promise)
    void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.file(CONVERSATION_ID, PATH) })
    await waitFor(() => expect(files2.reads).toEqual([1, 1]))

    const concurrent = deferred()
    files2.delaySave(concurrent.promise)
    const scene1 = await screen.findByRole('textbox', { name: '镜头 1 的描述' })
    await replaceText(scene1, '第一次并发修改。')
    await waitFor(() => expect(files2.writes).toHaveLength(1))
    await replaceText(screen.getByRole('textbox', { name: '镜头 2 的描述' }), '保存期间的修改。')
    files2.delaySave(undefined)
    concurrent.release()
    await waitFor(() => expect(files2.writes.map((w) => w.expectedVersion)).toEqual([1, 2]))

    files2.delayRead(undefined)
    staleRead.release()
    await waitFor(() => expect(scene1).toHaveTextContent('第一次并发修改。'))

    files2.mutateRemote((doc) => ({ ...doc, aspect_ratio: '16:9' }))
    await replaceText(scene1, '合并远端画幅。')
    await userEvent.click(btn(bar(), '生成第 1 组'))
    await waitFor(() => expect(posted2[0]).toMatchObject({ aspect_ratio: '16:9' }))
    expect(files2.snapshot().aspect_ratio).toBe('16:9')
  })

  it('保存失败阻止生成并可重试；远端同组冲突支持保留我的修改或采用最新版本', async () => {
    const files = provide()
    const posted = recordVideoPosts()
    files.failSave('写入暂时不可用')
    await renderReader('/?shot=1')
    const scene1 = await screen.findByRole('textbox', { name: '镜头 1 的描述' })
    await replaceText(scene1, '未保存的动作。')
    await userEvent.click(btn(bar(), '生成第 1 组'))
    expect(await screen.findByRole('button', { name: '重试保存' })).toBeVisible()
    expect(posted).toEqual([])

    const mutateGlobal = (text: string) =>
      files.mutateRemote((doc) =>
        patchShot1(doc, (s) => ({ ...s, prompt: { ...s.prompt, global_settings: text } })),
      )
    files.failSave(undefined)
    mutateGlobal('远端改动 @Image1。')
    await userEvent.click(screen.getByRole('button', { name: '重试保存' }))
    await userEvent.click(
      btn(await screen.findByRole('dialog', { name: '分镜版本冲突' }), '保留我的修改'),
    )
    await waitFor(() =>
      expect(files.snapshot().shots[0]?.prompt.timeline[0]?.prompt).toBe('未保存的动作。'),
    )

    const hold = deferred()
    files.delaySave(hold.promise)
    await replaceText(scene1, '本地第一组。')
    await openShot(2)
    await replaceText(await screen.findByRole('textbox', { name: '镜头 1 的描述' }), '本地第二组。')
    mutateGlobal('远端最新 @Image1。')
    files.delaySave(undefined)
    hold.release()
    await userEvent.click(
      btn(await screen.findByRole('dialog', { name: '分镜版本冲突' }), '采用最新版本'),
    )
    await waitFor(() =>
      expect(files.snapshot().shots[1]?.prompt.timeline[0]?.prompt).toBe('本地第二组。'),
    )
    expect(files.snapshot().shots[0]?.prompt.global_settings).toBe('远端最新 @Image1。')
  })

  it('视频模型菜单的排序与说明、按模型给分辨率、画幅与模型互相限制、自定义画幅与键盘操作', async () => {
    const sd26 = {
      id: 'mmt-seedance-2-6',
      maxReferenceImages: 30,
      image: { minSeconds: 4, maxSeconds: 30, defaultSeconds: 5 },
      edit: { minSeconds: 4, maxSeconds: 30 },
    }
    const withSd26 = (draftModels: string[]) =>
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({
          ...VIDEO_MODELS,
          clipModels: [...VIDEO_CLIP_MODELS, sd26],
          draftModels,
          items: [...VIDEO_MODELS.items, sd26.id],
        }),
      )
    server.use(withSd26(VIDEO_MODELS.draftModels))
    const files = provide()
    const posted = recordVideoPosts()
    const user = userEvent.setup()
    const first = await renderReader()
    await waitFor(() => expect(videoModelButton()).toHaveAttribute('title', 'SD2.5'))
    const menu = within(await openVideoModelMenu())
    const rows = menu.getAllByRole('menuitemradio')
    expect(rows.map((row) => row.textContent)).toEqual([
      'HappyWan最长 45 秒 · 最高 1080p',
      'Wan3最长 30 秒 · 最高 1080p',
      'SD2.5 Flash最长 30 秒 · 最高 720p',
      'SD2.5最长 30 秒 · 最高 720p · 可出样片',
      'SD2.6最长 30 秒 · 最高 720p',
    ])
    expect(rows.map((row) => row.title)).toEqual([
      'happywan',
      'wan3.0-video-prime',
      'vendor-a-seedance-2-5-flash',
      'vendor-a-seedance-2-5',
      'mmt-seedance-2-6',
    ])
    expect(rows[3]).toBeChecked()
    expect(menu.queryByRole('separator')).toBeNull()
    await user.keyboard('{Escape}')

    expect(resolutionTexts()).toEqual(['480p', '720p', '样片'])
    await user.click(resolutions().getByRole('radio', { name: '样片' }))
    expect(resolutions().getByRole('radio', { name: '样片' })).toBeChecked()
    await pickVideoModel('wan3.0-video-prime')
    expect(videoModelButton()).toHaveAttribute('title', 'Wan3')
    expect(resolutionTexts()).toEqual(['480p', '720p', '1080p'])
    expect(resolutions().getByRole('radio', { name: '720p' })).toBeChecked()
    await user.click(btn(bar(), '画幅'))
    expect(
      within(await screen.findByRole('menu', { name: '画幅' }))
        .getAllByRole('menuitemradio')
        .map((r) => r.textContent),
    ).toEqual(['1:1', '3:4', '4:3', '9:16', '16:9'])
    await user.keyboard('{Escape}')

    await pickVideoModel('happywan')
    expect(resolutionTexts()).toEqual(['480p', '720p', '1080p'])
    await user.click(resolutions().getByRole('radio', { name: '1080p' }))
    await user.click(btn(bar(), '画幅'))
    const ratioMenu = await screen.findByRole('menu', { name: '画幅' })
    expect(
      within(ratioMenu)
        .getAllByRole('menuitemradio')
        .map((r) => r.textContent),
    ).toEqual(['1:1', '3:4', '4:3', '9:16', '16:9', '21:9'])
    await user.click(within(ratioMenu).getByRole('menuitemradio', { name: '21:9' }))
    await waitFor(() => expect(files.writes).toHaveLength(1))
    const wan3 = within(await openVideoModelMenu()).getByTitle('wan3.0-video-prime')
    expect(wan3).toHaveAttribute('aria-disabled', 'true')
    expect(wan3).toHaveTextContent('Wan3不支持 21:9 画幅')
    await user.click(wan3)
    await user.keyboard('{Escape}')
    expect(videoModelButton()).toHaveAttribute('title', 'HappyWan')
    await user.click(btn(bar(), '生成第 1 组'))
    await waitFor(() =>
      expect(posted[0]).toMatchObject({
        aspect_ratio: '21:9',
        model: 'happywan',
        resolution: '1080p',
      }),
    )
    expect(posted[0]).not.toHaveProperty('provider_options')
    await pickVideoModel('vendor-a-seedance-2-5-flash')
    expect(resolutionTexts()).toEqual(['480p', '720p', '样片'])
    expect(resolutions().getByRole('radio', { name: '720p' })).toBeChecked()
    await pickVideoModel('happywan')
    await user.click(resolutions().getByRole('radio', { name: '1080p' }))
    await pickVideoModel('vendor-a-seedance-2-5')
    expect(resolutionTexts()).toEqual(['480p', '720p', '样片'])
    expect(resolutions().getByRole('radio', { name: '720p' })).toBeChecked()
    await user.click(resolutions().getByRole('radio', { name: '480p' }))
    await pickVideoModel('mmt-seedance-2-6')
    expect(videoModelButton()).toHaveAttribute('title', 'SD2.6')
    expect(resolutionTexts()).toEqual(['720p', '样片'])
    expect(resolutions().getByRole('radio', { name: '720p' })).toBeChecked()
    await user.click(resolutions().getByRole('radio', { name: '样片' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('该模型不支持样片')
    expect(resolutions().getByRole('radio', { name: '720p' })).toBeChecked()
    await pickVideoModel('happywan')
    await user.click(resolutions().getByRole('radio', { name: '1080p' }))
    await pickVideoModel('mmt-seedance-2-6')
    expect(resolutions().getByRole('radio', { name: '720p' })).toBeChecked()
    first.unmount()

    const customFiles = provide({ ...document, aspect_ratio: '2.39:1' })
    const second = await renderReader()
    act(() => btn(bar(), '画幅').focus())
    await user.keyboard('{Enter}')
    const items = within(await screen.findByRole('menu', { name: '画幅' })).getAllByRole(
      'menuitemradio',
    )
    expect(items[0]).toHaveAccessibleName('2.39:1')
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(customFiles.snapshot().aspect_ratio).toBe('1:1'))
    act(() => videoModelButton().focus())
    await user.keyboard('{Enter}')
    await screen.findByRole('menu', { name: '视频模型' })
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(videoModelButton()).toHaveAttribute('title', 'SD2.5 Flash')
    second.unmount()

    // 外部带进来的冲突（Wan3 遇到 21:9 的分镜）：不替用户换模型，状态行报错，仍可提交
    provide({ ...document, aspect_ratio: '21:9' })
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ ...VIDEO_MODELS, default: 'wan3.0-video-prime' }),
      ),
    )
    const conflictPosts = recordVideoPosts()
    const third = await renderReader()
    await waitFor(() => expect(videoModelButton()).toHaveAttribute('title', 'Wan3'))
    expect(await within(bar()).findByRole('alert', { name: 'Wan3 不支持 21:9 画幅' })).toBeVisible()
    const selected = within(await openVideoModelMenu()).getByTitle('wan3.0-video-prime')
    expect(selected).toBeChecked()
    expect(selected).not.toHaveAttribute('aria-disabled')
    expect(selected).toHaveTextContent('Wan3不支持 21:9 画幅')
    await user.keyboard('{Escape}')
    await user.click(btn(bar(), '画幅'))
    expect(
      within(await screen.findByRole('menu', { name: '画幅' }))
        .getAllByRole('menuitemradio')
        .map((r) => r.textContent),
    ).toEqual(['21:9', '1:1', '3:4', '4:3', '9:16', '16:9'])
    await user.keyboard('{Escape}')
    await user.click(btn(bar(), '生成第 1 组'))
    await waitFor(() =>
      expect(conflictPosts[0]).toMatchObject({
        aspect_ratio: '21:9',
        model: 'wan3.0-video-prime',
      }),
    )
    third.unmount()

    provide()
    server.use(withSd26([]))
    await renderReader()
    await waitFor(() => expect(videoModelButton()).toHaveAttribute('title', 'SD2.5'))
    await pickVideoModel('mmt-seedance-2-6')
    expect(resolutionTexts()).toEqual(['720p'])
  })

  it('所在组还没有分配视频模型：状态行写明原因，模型键与生成锁定，分辨率只剩 480p / 720p', async () => {
    const reason = '所在组还没有分配视频模型，请联系管理员'
    loginAs(mockAuthUser, { modelGroup: 'ecom' })
    provide()
    await renderReader()
    await shot1()
    const generate = btn(bar(), '生成第 1 组')
    await waitFor(() => expect(generate).toHaveAccessibleDescription(reason))
    expect(generate).toHaveAttribute('aria-disabled', 'true')
    expect(within(bar()).getByText(reason)).toBeVisible()
    expect(videoModelButton()).toBeDisabled()
    expect(videoModelButton()).toHaveTextContent('无可用模型')
    expect(resolutionTexts()).toEqual(['480p', '720p'])
  })

  it('提交出片过程锁与 1.5 秒停留、422 拒收可重试、模型读取失败与只读模式锁定', async () => {
    provide()
    const hold = deferred()
    let reads = 0
    let posts = 0
    server.use(
      http.get('*/api/generations', () => (++reads, HttpResponse.json({ items: jobs }))),
      http.post('*/api/generations/video', async () => {
        if (++posts === 1) await hold.promise
        return HttpResponse.json({ task_id: runningJob.id }, { status: 202 })
      }),
    )
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const first = await renderReader()
    await waitFor(() => expect(videoModelButton()).toBeEnabled())
    const controls = [
      btn(bar(), '画幅'),
      videoModelButton(),
      btn(bar(), '生成音频'),
      ...within(bar()).getAllByRole('radio'),
    ]
    const generate = btn(bar(), '生成第 1 组')
    const readsBefore = reads

    await user.click(generate)
    expect(await within(bar()).findByRole('button', { name: '提交中…' })).toBeVisible()
    for (const c of controls) expect(c).toBeEnabled()
    hold.release()
    expect(await within(bar()).findByRole('button', { name: '已提交' })).toBe(generate)
    await waitFor(() => expect(reads).toBeGreaterThan(readsBefore))
    await user.click(generate)
    act(() => {
      vi.advanceTimersByTime(SUBMIT_HOLD_MS - 500)
    })
    await user.click(generate)
    expect(posts).toBe(1)
    act(() => {
      vi.advanceTimersByTime(500)
    })
    await waitFor(() => expect(generate).toHaveAccessibleName('生成第 1 组'))
    await user.click(generate)
    await waitFor(() => expect(posts).toBe(2))
    vi.useRealTimers()
    first.unmount()

    provide()
    let rejectPosts = 0
    server.use(
      http.post(
        '*/api/generations/video',
        () => (
          ++rejectPosts,
          HttpResponse.json({ detail: '视频生成仅支持模型 sd2.5' }, { status: 422 })
        ),
      ),
    )
    const second = await renderReader()
    const g2 = btn(bar(), '生成第 1 组')
    await waitFor(() => expect(g2).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(g2)
    expect(await within(bar()).findByRole('alert', { name: /视频生成仅支持模型/ })).toBeVisible()
    await userEvent.click(g2)
    await waitFor(() => expect(rejectPosts).toBe(2))
    second.unmount()

    provide()
    server.use(
      http.get('*/api/generations/video-models', () =>
        HttpResponse.json({ detail: '配置没加载' }, { status: 503 }),
      ),
    )
    const third = await renderReader()
    await waitFor(() =>
      expect(btn(bar(), '生成第 1 组')).toHaveAccessibleDescription('视频模型读取失败'),
    )
    third.unmount()

    const roFiles = provide()
    await renderReader('/?shot=1&content=scene:2', true)
    const page = await shot1()
    expect(btn(bar(), '生成第 1 组')).toHaveAttribute('aria-disabled', 'true')
    for (const name of ['全局设定', '镜头 1 的描述', '镜头 2 的描述', '镜头 3 的描述'])
      expect(editorOf(page, name)).toHaveAttribute('contenteditable', 'false')
    act(() => editorOf(page, '镜头 2 的描述').focus())
    await userEvent.keyboard('@')
    expect(screen.queryByRole('listbox', { name: '插入参考图' })).toBeNull()
    const [take] = await findTakes()
    if (take === undefined) throw new Error('素材片区缺记录')
    await userEvent.click(takeCard(take))
    expect(btn(page, '下载视频')).not.toHaveAttribute('aria-disabled')
    expect(within(page).queryByRole('button', { name: '回填提示词' })).toBeNull()
    expect(within(page).queryByRole('button', { name: '编辑视频' })).toBeNull()
    expect(roFiles.writes).toEqual([])
  })
})
