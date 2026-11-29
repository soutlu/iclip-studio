import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSION } from '@/shared/auth'
import { toast } from '@/shared/ui/toast'
import { workspaceQueryKeys } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { openAddImage } from '@/testing/storyboard'
import {
  STORYBOARD_CONVERSATION_ID as CONVERSATION_ID,
  countSigns,
  delayedUpload,
  STORYBOARD_DOC as document,
  editorOf,
  EMPTY_STORYBOARD_DOC as emptyDocument,
  fileTransfer,
  findChip,
  imageFile,
  openShot,
  pasteImage,
  STORYBOARD_PATH as PATH,
  provideStoryboard as provide,
  renderStoryboardReader as renderReader,
  retryChip,
  segmentOf,
} from '@/testing/storyboard-reader'
import type { ShotsDocument } from '../shot-document'

describe('StoryboardReader · 图片与上传', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('关联本组已有图片只插入引用，不追加地址，编号顺序由正文重新计算', async () => {
    const files = provide()
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    const picker = await openAddImage(editorOf(page, '镜头 1 的描述'))
    await userEvent.click(within(picker).getByRole('button', { name: '关联第 3 张图片' }))
    await waitFor(
      () =>
        expect(files.snapshot().shots[0]?.prompt.timeline[0]).toEqual({
          timestamps: [0, 2.5],
          prompt: '@Image3' + document.shots[0]?.prompt.timeline[0]?.prompt,
          image_indexes: [3, 2, 1],
        }),
      { timeout: 3000 },
    )
    const saved = files.snapshot().shots[0]
    expect(saved?.image_urls).toEqual(document.shots[0]?.image_urls)
    expect(within(page).getByRole('img', { name: '镜头组 1 第 3 帧' })).toHaveAttribute(
      'src',
      'https://example.com/unassigned.png',
    )
  })

  it('无图镜头从选择器上传首图：@ 换成上传中的 chip，期间照常编辑，传好换成 @1 与地址一起保存', async () => {
    const files = provide(emptyDocument)
    const release = delayedUpload()
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    const editor = editorOf(page, '镜头 1 的描述')
    const picker = await openAddImage(editor)
    await userEvent.upload(within(picker).getByLabelText('选择要上传的图片'), imageFile())
    await findChip(page, '镜头 1 的描述')
    expect(within(editor).getByRole('progressbar', { name: '上传中' })).toBeInTheDocument()
    expect(editor).toHaveTextContent(/^新帧\.png无图镜头一。$/)
    pasteTextIntoComposer(editor, '上传时补的字，')
    await screen.findByText('已保存', undefined, { timeout: 3000 })
    await act(async () => {
      release()
    })
    await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(1), {
      timeout: 3000,
    })
    const saved = files.snapshot().shots[0]
    expect(saved?.prompt.timeline[0]).toEqual({
      timestamps: [0, 3],
      prompt: '@Image1上传时补的字，无图镜头一。',
      image_indexes: [1],
    })
    expect(saved?.prompt.timeline[1]).toEqual(emptyDocument.shots[0]?.prompt.timeline[1])
    expect(within(editor).queryByText('新帧.png')).not.toBeInTheDocument()
    expect(within(editor).getByRole('button', { name: '查看第 1 帧' })).toBeVisible()
    expect(within(page).getByRole('img', { name: '镜头组 1 第 1 帧' })).toHaveAttribute(
      'src',
      saved?.image_urls[0],
    )
  })

  it('新增上传期间切换镜头组：整页卸载，chip 随之丢掉，迟到结果不回填也不保存', async () => {
    const files = provide()
    const release = delayedUpload()
    let registered = 0
    server.events.on('response:mocked', ({ request }) => {
      if (request.method === 'POST' && request.url.endsWith('/confirm')) registered += 1
    })
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    pasteImage(page, '镜头 1 的描述')
    await findChip(page, '镜头 1 的描述')
    await openShot(2)
    await act(async () => {
      release()
    })
    await waitFor(() => expect(registered).toBe(1))
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
    expect(files.writes).toEqual([])
    expect(files.snapshot()).toEqual(document)
  })

  it.each(['镜头', '图片'])(
    '新增上传期间切换%s：图归发起的那段，传好照旧落回 chip 所在处',
    async (target) => {
      const files = provide()
      const release = delayedUpload()
      await renderReader()
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(page, '镜头 1 的描述')
      await findChip(page, '镜头 1 的描述')
      if (target === '镜头')
        await userEvent.click(within(page).getByRole('button', { name: '镜头 2' }))
      else await userEvent.click(within(page).getByRole('button', { name: '下一帧' }))
      await act(async () => {
        release()
      })
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(4), {
        timeout: 3000,
      })
      expect(files.snapshot().shots[0]?.prompt.timeline[0]?.prompt).toBe(
        `@Image4${document.shots[0]?.prompt.timeline[0]?.prompt ?? ''}`,
      )
      expect(files.snapshot().shots[0]?.prompt.timeline[1]).toEqual(
        document.shots[0]?.prompt.timeline[1],
      )
      if (target === '镜头')
        expect(segmentOf(page, '镜头 2')).toHaveAttribute('aria-current', 'true')
      else expect(await within(page).findByRole('img', { name: '镜头组 1 第 4 帧' })).toBeVisible()
    },
  )

  it('替换上传期间切换镜头组，上传失败仍然提示且不保存', async () => {
    const files = provide()
    const release = delayedUpload(503)
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
    await within(page).findByRole('status')
    await openShot(2)
    await act(async () => {
      release()
    })
    expect(await screen.findByText('上传失败')).toBeVisible()
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
    expect(files.writes).toEqual([])
    expect(files.snapshot()).toEqual(document)
  })

  it('替换共享编号只改该地址，保存失败保留新图草稿，重试不重新上传', async () => {
    const files = provide()
    files.failSave('服务暂时不可用')
    let uploads = 0
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/uploads/sign')) uploads += 1
    })
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
    const retry = await screen.findByRole('button', { name: '重试保存' }, { timeout: 3000 })
    expect(screen.getByRole('alert')).toHaveTextContent('已上传图片，分镜保存失败：服务暂时不可用')
    const replacement = within(page)
      .getByRole('img', { name: '镜头组 1 第 2 帧' })
      .getAttribute('src')
    expect(replacement).toContain('/mock-oss/')
    expect(files.snapshot()).toEqual(document)
    files.failSave(undefined)
    await userEvent.click(retry)
    await screen.findByText('已保存', undefined, { timeout: 3000 })
    expect(uploads).toBe(1)
    expect(files.snapshot().shots[0]?.image_urls).toEqual([
      'https://example.com/one.png',
      replacement,
      'https://example.com/unassigned.png',
    ])
    expect(files.snapshot().shots[0]?.prompt).toEqual(document.shots[0]?.prompt)
    await userEvent.click(within(page).getByRole('button', { name: '镜头 2' }))
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toHaveAttribute(
      'src',
      replacement,
    )
    files.failSave('后续正文暂时无法保存')
    const editor = within(page).getByRole('textbox', { name: '镜头 2 的描述' })
    editor.focus()
    pasteTextIntoComposer(editor, '后续文字。')
    expect(await screen.findByRole('alert', undefined, { timeout: 3000 })).toHaveTextContent(
      '分镜保存失败：后续正文暂时无法保存',
    )
    expect(screen.queryByText(/已上传图片/)).not.toBeInTheDocument()
  })

  it('新增上传后保存失败，提示图片已上传、分镜未保存', async () => {
    const files = provide()
    files.failSave('服务暂时不可用')
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    pasteImage(page, '镜头 1 的描述')
    await screen.findByRole('button', { name: '重试保存' }, { timeout: 3000 })
    expect(screen.getByRole('alert')).toHaveTextContent('已上传图片，分镜保存失败：服务暂时不可用')
    expect(files.snapshot()).toEqual(document)
  })

  it('帧计数弹层里的共用说明按本组编号统计，不把相同 URL 的另一编号算进来', async () => {
    const shared: ShotsDocument = {
      ...document,
      shots: document.shots.map((shot) =>
        shot.index === 1
          ? {
              ...shot,
              image_urls: [
                'https://example.com/one.png',
                'https://example.com/two.png',
                'https://example.com/two.png',
              ],
              prompt: {
                ...shot.prompt,
                timeline: shot.prompt.timeline.map((item, index) =>
                  index === 2
                    ? { ...item, prompt: '第三镜只用另一编号 @Image3。', image_indexes: [3] }
                    : item,
                ),
              },
            }
          : shot,
      ),
    }
    provide(shared)
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.click(within(page).getByRole('button', { name: /查看本组全部图片/ }))
    const gallery = await screen.findByRole('dialog', { name: '本组全部图片' })
    expect(within(gallery).getByRole('button', { name: '第 2 帧' })).toHaveAccessibleDescription(
      '@2 · 镜头 1、镜头 2 共用',
    )
    expect(within(gallery).getByRole('button', { name: '第 3 帧' })).toHaveAccessibleDescription(
      '@3 · 镜头 3',
    )
  })

  it('关联已有图片保存失败不会误报为上传成功', async () => {
    const files = provide()
    files.failSave('保存失败')
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    const picker = await openAddImage(editorOf(page, '镜头 1 的描述'))
    await userEvent.click(within(picker).getByRole('button', { name: '关联第 3 张图片' }))
    expect(await screen.findByRole('alert', undefined, { timeout: 3000 })).toHaveTextContent(
      '分镜保存失败',
    )
    expect(screen.queryByText(/已上传图片/)).not.toBeInTheDocument()
  })

  it.each(['新增', '替换'])('%s上传失败保留原文件和图片，不安排分镜保存', async (mode) => {
    const files = provide()
    server.use(http.put('*/mock-oss/:uploadId', () => new HttpResponse(null, { status: 503 })))
    await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    if (mode === '新增') pasteImage(page, '镜头 1 的描述')
    else await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
    if (mode === '新增') {
      const editor = editorOf(page, '镜头 1 的描述')
      await within(editor).findByRole('img', { name: '上传失败' })
      fireEvent.click(within(editor).getByText('新帧.png'))
      const card = await screen.findByRole('dialog', { name: '新帧.png上传失败' })
      expect(card).toHaveTextContent('上传失败')
      expect(card).not.toHaveTextContent('503')
    } else expect(await screen.findByText('上传失败')).toBeVisible()
    expect(files.writes).toEqual([])
    expect(files.snapshot()).toEqual(document)
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toHaveAttribute(
      'src',
      'https://example.com/two.png',
    )
    expect(screen.queryByText(/已上传图片/)).not.toBeInTheDocument()
  })

  it('替换上传期间服务器换掉目标地址，迟到上传不覆盖服务器新图', async () => {
    const files = provide()
    const release = delayedUpload()
    let registered = 0
    server.events.on('response:mocked', ({ request }) => {
      if (request.method === 'POST' && request.url.endsWith('/confirm')) registered += 1
    })
    const { queryClient } = await renderReader()
    const page = await screen.findByRole('region', { name: '镜头组 1' })
    await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
    await within(page).findByRole('status')
    const latest: ShotsDocument = {
      ...document,
      shots: document.shots.map((shot) =>
        shot.index === 1
          ? {
              ...shot,
              image_urls: shot.image_urls.map((url, index) =>
                index === 1 ? 'https://example.com/server.png' : url,
              ),
            }
          : shot,
      ),
    }
    const remote = provide(latest, 2)
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: workspaceQueryKeys.file(CONVERSATION_ID, PATH),
      })
    })
    await waitFor(() =>
      expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toHaveAttribute(
        'src',
        'https://example.com/server.png',
      ),
    )
    await act(async () => {
      release()
    })
    await waitFor(() => expect(registered).toBe(1))
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
    expect(files.writes).toEqual([])
    expect(remote.writes).toEqual([])
    expect(remote.snapshot()).toEqual(latest)
    expect(within(page).getByRole('img', { name: '镜头组 1 第 2 帧' })).toHaveAttribute(
      'src',
      'https://example.com/server.png',
    )
  })

  describe('拖到舞台上替换当前帧', () => {
    it('拖到叠在画面上的切帧箭头上照样亮提示，落下换掉当前帧', async () => {
      const files = provide()
      const { router } = await renderReader('/?shot=1&content=scene:1&frame=2')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const arrow = within(page).getByRole('button', { name: '下一帧' })
      fireEvent.dragEnter(arrow, { dataTransfer: fileTransfer([imageFile()]) })
      expect(within(page).getByText('松开可替换当前图片')).toBeVisible()
      fireEvent.drop(arrow, { dataTransfer: fileTransfer([imageFile()]) })
      await waitFor(
        () => expect(files.snapshot().shots[0]?.image_urls[1]).toContain('/mock-oss/'),
        { timeout: 3000 },
      )
      expect(files.snapshot().shots[0]?.image_urls).toHaveLength(3)
      expect(router.state.location.search).toEqual({ shot: 1, content: 'scene:1', frame: 2 })
    })

    it('一次拖入多张不替换，提示只能一张', async () => {
      const files = provide()
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1&frame=2')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      fireEvent.drop(within(page).getByRole('group', { name: '当前帧图片' }), {
        dataTransfer: fileTransfer([imageFile(), imageFile()]),
      })
      expect(await screen.findByText('已选择多个文件，无法替换；请仅选择一张图片')).toBeVisible()
      expect(counter.signs).toBe(0)
      expect(files.writes).toEqual([])
    })

    it.each(['只读', '正在替换'])('%s时拖入不亮提示、不上传', async (lock) => {
      const files = provide()
      const counter = countSigns()
      if (lock === '正在替换') delayedUpload()
      await renderReader('/?shot=1&content=scene:1&frame=2', lock === '只读')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      if (lock === '正在替换') {
        await userEvent.upload(within(page).getByLabelText('选择替换图片'), imageFile())
        await within(page).findByText('正在上传…')
      }
      const before = counter.signs
      const target = within(page).getByRole('group', { name: '当前帧图片' })
      fireEvent.dragEnter(target, { dataTransfer: fileTransfer([imageFile()]) })
      expect(within(page).queryByText('松开可替换当前图片')).not.toBeInTheDocument()
      fireEvent.drop(target, { dataTransfer: fileTransfer([imageFile()]) })
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(counter.signs).toBe(before)
      expect(files.writes).toEqual([])
    })
  })

  describe('往段里添加图片：粘贴、拖放与重试', () => {
    it('在舞台上粘贴图片不添加：不上传、不提示、不写入', async () => {
      const files = provide()
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const stage = within(page).getByRole('group', { name: '当前帧图片' })
      act(() => within(stage).getByRole('button', { name: '打开原图' }).focus())
      pasteFilesIntoComposer(stage, [imageFile()])
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(counter.signs).toBe(0)
      expect(files.writes).toEqual([])
      expect(screen.queryByRole('progressbar', { name: '上传中' })).not.toBeInTheDocument()
      const notifications = screen.getByRole('region', { name: /Notifications/ })
      expect(within(notifications).queryAllByRole('listitem')).toHaveLength(0)
    })

    const fullDocument: ShotsDocument = {
      ...document,
      shots: document.shots.map((shot) =>
        shot.index === 1
          ? {
              ...shot,
              image_urls: Array.from(
                { length: 30 },
                (_, index) => shot.image_urls[index] ?? `https://example.com/${index + 1}.png`,
              ),
            }
          : shot,
      ),
    }

    it('达到 30 张时粘贴图片在段里就地提示，不上传、不写入', async () => {
      const files = provide(fullDocument)
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(page, '镜头 1 的描述')
      expect(
        await within(segmentOf(page, '镜头 1')).findByText(
          '每组最多使用 30 张参考图，本次有 1 张未添加',
        ),
      ).toBeVisible()
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(counter.signs).toBe(0)
      expect(files.writes).toEqual([])
      expect(within(editorOf(page, '镜头 1 的描述')).queryByText('新帧.png')).toBeNull()
    })

    it('在途的图也占名额：还差 1 张满时一次粘贴两张，只收下 1 张', async () => {
      const almostFull: ShotsDocument = {
        ...fullDocument,
        shots: fullDocument.shots.map((shot) =>
          shot.index === 1 ? { ...shot, image_urls: shot.image_urls.slice(0, 29) } : shot,
        ),
      }
      const files = provide(almostFull)
      const release = delayedUpload()
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteFilesIntoComposer(editorOf(page, '镜头 1 的描述'), [
        new File(['a'], '甲.png', { type: 'image/png' }),
        new File(['b'], '乙.png', { type: 'image/png' }),
      ])
      await findChip(page, '镜头 1 的描述', '甲.png')
      expect(
        within(segmentOf(page, '镜头 1')).getByText('每组最多使用 30 张参考图，本次有 1 张未添加'),
      ).toBeVisible()
      pasteImage(page, '镜头 2 的描述')
      expect(
        await within(segmentOf(page, '镜头 2')).findByText(
          '每组最多使用 30 张参考图，本次有 1 张未添加',
        ),
      ).toBeVisible()
      expect(counter.signs).toBe(1)
      await act(async () => {
        release()
      })
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(30), {
        timeout: 3000,
      })
    })

    it('只读时在正文里粘贴图片不收：不上传、不写入', async () => {
      const files = provide()
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1', true)
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(page, '镜头 1 的描述')
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(counter.signs).toBe(0)
      expect(files.writes).toEqual([])
      expect(within(editorOf(page, '镜头 1 的描述')).queryByText('新帧.png')).toBeNull()
    })

    it('没有上传权限时正文不收图片：粘贴不上传，拖到段卡上不亮提示，选择器里不能上传', async () => {
      loginAs(mockAuthUser, {
        permissions: mockAuthUser.permissions.filter((item) => item !== PERMISSION.uploadsWrite),
      })
      const files = provide()
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(page, '镜头 1 的描述')
      const segment = segmentOf(page, '镜头 2')
      fireEvent.dragEnter(segment, { dataTransfer: fileTransfer([imageFile()]) })
      expect(within(segment).queryByText('松开可添加到镜头 2')).not.toBeInTheDocument()
      fireEvent.drop(segment, { dataTransfer: fileTransfer([imageFile()]) })
      const picker = await openAddImage(editorOf(page, '镜头 1 的描述'))
      expect(within(picker).getByRole('button', { name: '上传图片' })).toBeDisabled()
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(counter.signs).toBe(0)
      expect(files.snapshot().shots[0]?.image_urls).toEqual(document.shots[0]?.image_urls)
    })

    it('可以同时传几张：上传期间再粘贴照样收下，各自传好各自换成引用', async () => {
      const files = provide()
      const release = delayedUpload()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(page, '镜头 1 的描述', new File(['a'], '甲.png', { type: 'image/png' }))
      await findChip(page, '镜头 1 的描述', '甲.png')
      pasteImage(page, '镜头 2 的描述', new File(['b'], '乙.png', { type: 'image/png' }))
      await findChip(page, '镜头 2 的描述', '乙.png')
      expect(within(page).getAllByRole('progressbar', { name: '上传中' })).toHaveLength(2)
      await act(async () => {
        release()
      })
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(5), {
        timeout: 3000,
      })
      const [first, second] = files.snapshot().shots[0]?.prompt.timeline ?? []
      expect([first?.image_indexes[0], second?.image_indexes[0]].toSorted()).toEqual([4, 5])
      expect(first?.prompt).toMatch(/^@Image[45] {2}模特走出门厅/)
      expect(second?.prompt).toMatch(/^@Image[45]共用同一帧/)
    })

    it('图传好换成引用后撤销一次回到粘贴前：不留 chip、在途名额还回来；重做回到引用', async () => {
      const nearlyFull: ShotsDocument = {
        ...fullDocument,
        shots: fullDocument.shots.map((shot) =>
          shot.index === 1 ? { ...shot, image_urls: shot.image_urls.slice(0, 28) } : shot,
        ),
      }
      const before = nearlyFull.shots[0]?.prompt.timeline[0]?.prompt ?? ''
      const files = provide(nearlyFull)
      const release = delayedUpload()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const editor = editorOf(page, '镜头 1 的描述')
      const savedPrompt = () => files.snapshot().shots[0]?.prompt.timeline[0]?.prompt
      pasteImage(page, '镜头 1 的描述')
      await findChip(page, '镜头 1 的描述')
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 600)))
      await act(async () => {
        release()
      })
      await waitFor(() => expect(savedPrompt()).toBe(`@Image29${before}`), { timeout: 3000 })

      editor.focus()
      await userEvent.keyboard('{Control>}z{/Control}')
      expect(within(editor).queryByText('新帧.png')).not.toBeInTheDocument()
      await waitFor(() => expect(savedPrompt()).toBe(before), { timeout: 3000 })
      expect(files.snapshot().shots[0]?.image_urls).toHaveLength(29)

      await userEvent.keyboard('{Control>}y{/Control}')
      await waitFor(() => expect(savedPrompt()).toBe(`@Image29${before}`), { timeout: 3000 })

      pasteImage(page, '镜头 1 的描述', new File(['c'], '丙.png', { type: 'image/png' }))
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(30), {
        timeout: 3000,
      })
      expect(within(segmentOf(page, '镜头 1')).queryByText(/每组最多使用 30 张参考图/)).toBeNull()
    })

    it('上传中撤销掉 chip、传好后再重做：chip 回来照常换成引用，图只追加一次', async () => {
      const files = provide(emptyDocument)
      const release = delayedUpload()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const editor = editorOf(page, '镜头 1 的描述')
      pasteImage(page, '镜头 1 的描述')
      await findChip(page, '镜头 1 的描述')

      editor.focus()
      await userEvent.keyboard('{Control>}z{/Control}')
      expect(within(editor).queryByText('新帧.png')).not.toBeInTheDocument()
      expect(editor).toHaveTextContent(/^无图镜头一。$/)
      await act(async () => {
        release()
      })
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(files.writes).toEqual([])

      await userEvent.keyboard('{Control>}y{/Control}')
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(1), {
        timeout: 3000,
      })
      expect(files.snapshot().shots[0]?.prompt.timeline[0]).toEqual({
        timestamps: [0, 3],
        prompt: '@Image1无图镜头一。',
        image_indexes: [1],
      })
      expect(within(editor).queryByText('新帧.png')).not.toBeInTheDocument()
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
      expect(files.snapshot().shots[0]?.image_urls).toHaveLength(1)
    })

    it('拖进来的是文件夹：段里就地提示，不上传', async () => {
      const files = provide()
      const counter = countSigns()
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      const segment = segmentOf(page, '镜头 2')
      fireEvent.drop(segment, {
        dataTransfer: {
          files: [imageFile()],
          items: [{ kind: 'file', type: '', webkitGetAsEntry: () => ({ isDirectory: true }) }],
          types: ['Files'],
        },
      })
      expect(await within(segment).findByText('无法添加文件夹')).toBeVisible()
      expect(counter.signs).toBe(0)
      expect(files.writes).toEqual([])
    })

    it('上传失败后点开 chip 重试，用同一个文件再传一次并加进这段', async () => {
      const files = provide()
      const signed: string[] = []
      server.events.on('request:start', async ({ request }) => {
        if (request.method === 'POST' && request.url.includes('/uploads/sign'))
          signed.push(((await request.clone().json()) as { contentType: string }).contentType)
      })
      server.use(
        http.put('*/mock-oss/:uploadId', () => new HttpResponse(null, { status: 503 }), {
          once: true,
        }),
      )
      await renderReader('/?shot=1&content=scene:1')
      const page = await screen.findByRole('region', { name: '镜头组 1' })
      pasteImage(
        page,
        '镜头 1 的描述',
        new File(['webp bytes'], '新帧.webp', { type: 'image/webp' }),
      )
      await within(editorOf(page, '镜头 1 的描述')).findByRole('img', { name: '上传失败' })
      expect(files.writes).toEqual([])

      await retryChip(page, '镜头 1 的描述', '新帧.webp')
      await waitFor(() => expect(files.snapshot().shots[0]?.image_urls).toHaveLength(4), {
        timeout: 3000,
      })
      expect(signed).toEqual(['image/webp', 'image/webp'])
      expect(files.snapshot().shots[0]?.prompt.timeline[0]?.image_indexes).toEqual([4, 2, 1])
      expect(within(editorOf(page, '镜头 1 的描述')).queryByText('新帧.webp')).toBeNull()
    })
  })
})
