import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pasteTextIntoComposer } from '@/testing/editor'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import {
  block,
  buttonNames,
  card,
  composite,
  COMPOSITE_ID,
  composeButton,
  CONVERSATION,
  controls,
  downloaded,
  draftNames,
  draftTrack,
  EDIT_ID,
  EDITED_URL,
  editSegment,
  editTrack,
  failureNotice,
  generateButton,
  openCard,
  originalTrack,
  partEye,
  playButton,
  playhead,
  renderEditor,
  requestBox,
  ROOT_ID,
  ROOT_URL,
  SECOND_EDIT_ID,
  serveChain,
  serveJobs,
  setupVideoEditorEnv,
  shot,
  shotEye,
  smallCard,
  storeWholeEdit,
  videoFile,
  viewButton,
  watchDownloads,
} from '@/testing/video-editor'
import type { GenerationJob } from '../storyboard.api'
import { draftStorageKey } from './use-draft'

const files = vi.hoisted(() => new Map<string, { keyframes: number[]; duration: number }>())

vi.mock('mediabunny', async () => {
  const { createMediaReaderMock } = await import('@/testing/media-reader')
  return createMediaReaderMock(files)
})

beforeEach(() => setupVideoEditorEnv(files))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  files.clear()
})

describe('草稿与编辑轨', () => {
  const PART_1 = '镜头 3–4 的编辑片段 · 第 1 段 · 1.0 秒'
  const shotsOnly = (nos: readonly number[]) => nos.map((no) => `镜头 ${no} · 1.0 秒 · 原片`)
  const parts = (segs: readonly number[]) =>
    segs.map((seg) => `镜头 3–4 的编辑片段 · 第 ${seg} 段 · 1.0 秒 · 已选用`)
  const smallCardOf = (title: string) => screen.queryByRole('region', { name: title })

  it('点编辑轨上完成的一段：选用并选中它在草稿里那块，覆盖的镜头默认关；再点取消', async () => {
    serveChain([editSegment({ id: EDIT_ID })])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(await within(editTrack()).findByRole('button', { name: PART_1 }))

    expect(draftNames()).toEqual([...shotsOnly([1, 2]), ...parts([1]), ...shotsOnly([5, 6, 7, 8])])
    expect(shotEye(3)).toHaveAccessibleName('开启镜头 3')
    expect(shotEye(4)).toHaveAttribute('aria-pressed', 'false')
    expect(partEye(PART_1)).toHaveAccessibleName('取消选用该片段')
    expect(within(draftTrack()).getByRole('button', { name: /第 1 段/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(
      within(smallCard('镜头 3–4 的编辑片段')).getByText('第 1 段 · 1.0 秒 · 已选用'),
    ).toBeVisible()
    expect(playhead()).toHaveValue('2')
    expect(controls()).toHaveTextContent('共 7.0 秒 · 比原片短 1.0 秒')
    expect(screen.getByRole('slider', { name: '裁剪结尾' })).toBeVisible()
    const stored = JSON.parse(
      window.localStorage.getItem(draftStorageKey(CONVERSATION, ROOT_ID)) ?? '{}',
    ) as { entries: { kind: string }[] }
    expect(stored.entries.map((entry) => entry.kind)).toEqual([
      'shot',
      'shot',
      'edit',
      'shot',
      'shot',
      'shot',
      'shot',
    ])

    await user.click(block(PART_1))
    expect(draftNames()).toEqual(shotsOnly([1, 2, 3, 4, 5, 6, 7, 8]))
    expect(smallCardOf('镜头 3–4 的编辑片段')).toBeNull()
    expect(shotEye(3)).toHaveAccessibleName('关闭镜头 3')
  })

  const selectPart = async () => {
    await originalTrack()
    await userEvent.click(await within(editTrack()).findByRole('button', { name: PART_1 }))
    return within(smallCard('镜头 3–4 的编辑片段')).getByRole('button', { name: '下载视频' })
  }

  it('小卡下载编辑段：下的是生成的整个文件，保存后按这条编辑段记一次下载', async () => {
    const calls = watchDownloads()
    serveChain([editSegment({ id: EDIT_ID })])
    await renderEditor()

    await userEvent.click(await selectPart())

    await waitFor(() => expect(calls).toEqual([EDITED_URL, downloaded(EDIT_ID)]))
  })

  it('小卡下载失败时提示且不记下载，重试成功才记一次', async () => {
    let attempts = 0
    const calls = watchDownloads(() =>
      (attempts += 1) === 1 ? new HttpResponse(null, { status: 503 }) : videoFile(),
    )
    serveChain([editSegment({ id: EDIT_ID })])
    await renderEditor()

    const download = await selectPart()
    await userEvent.click(download)
    expect(await screen.findByText('视频下载失败，请重试')).toBeVisible()
    await waitFor(() => expect(download).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(download)

    await waitFor(() => expect(calls).toEqual([EDITED_URL, EDITED_URL, downloaded(EDIT_ID)]))
  })

  it('小卡下载不动选中、选用和播放', async () => {
    const calls = watchDownloads()
    serveChain([editSegment({ id: EDIT_ID })])
    await renderEditor()
    const download = await selectPart()
    const namesBefore = draftNames()
    const storedBefore = window.localStorage.getItem(draftStorageKey(CONVERSATION, ROOT_ID))

    await userEvent.click(download)
    await waitFor(() => expect(calls).toHaveLength(2))

    expect(smallCard('镜头 3–4 的编辑片段')).toBeVisible()
    expect(within(draftTrack()).getByRole('button', { name: /第 1 段/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(draftNames()).toEqual(namesBefore)
    expect(partEye(PART_1)).toHaveAccessibleName('取消选用该片段')
    expect(window.localStorage.getItem(draftStorageKey(CONVERSATION, ROOT_ID))).toBe(storedBefore)
    expect(playButton()).toBeVisible()
    expect(playhead()).toHaveValue('2')
  })

  it('镜头和还在生成的编辑片段的小卡没有下载入口', async () => {
    serveChain([
      editSegment({ id: EDIT_ID, status: 'submitted', outputUrl: null, durationMs: null }),
    ])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()

    await user.click(within(draftTrack()).getByRole('button', { name: '镜头 2 · 1.0 秒 · 原片' }))
    expect(buttonNames(smallCard('镜头 2'))).toEqual(['关闭'])

    await user.click(await within(editTrack()).findByRole('button', { name: '镜头 3–4 · 生成中' }))
    expect(buttonNames(smallCard('镜头 3–4 · 正在生成'))).toEqual(['关闭'])
  })

  it('小眼睛只开关、不改选中；重新打开的镜头排在同一位置已有的编辑段后面', async () => {
    serveChain([editSegment({ id: EDIT_ID })])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await within(editTrack()).findByRole('button', { name: PART_1 })
    for (const seg of [1, 2, 3]) await user.click(partEye(new RegExp(`第 ${seg} 段`)))
    expect(draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1, 2, 3]),
      ...shotsOnly([5, 6, 7, 8]),
    ])
    expect(controls()).toHaveTextContent('共 9.0 秒 · 比原片长 1.0 秒')
    expect(smallCardOf('镜头 3–4 的编辑片段')).toBeNull()

    await user.click(shotEye(4))
    expect(draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1, 2, 3]),
      ...shotsOnly([4, 5, 6, 7, 8]),
    ])
    expect(card()).toBeNull()
  })

  it('选中草稿里一块出把手与小卡；键盘修剪后后面的块跟着移、播放头跟到结尾；Delete 拿掉它，再打开是整个镜头', async () => {
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(within(draftTrack()).getByRole('button', { name: '镜头 2 · 1.0 秒 · 原片' }))
    expect(within(smallCard('镜头 2')).getByText('1.0 秒 · 原片')).toBeVisible()
    expect(playhead()).toHaveValue('1')

    act(() => screen.getByRole('slider', { name: '裁剪结尾' }).focus())
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    expect(within(smallCard('镜头 2')).getByText('0.5 秒（该镜头 1.0 秒）· 原片')).toBeVisible()
    expect(screen.getByRole('slider', { name: '裁剪结尾' })).toHaveFocus()
    expect(controls()).toHaveTextContent('共 7.5 秒 · 比原片短 0.5 秒')
    await waitFor(() => expect(playhead()).toHaveValue('1.5'))

    await user.keyboard('{Delete}')
    expect(shotEye(2)).toHaveAccessibleName('开启镜头 2')
    expect(smallCardOf('镜头 2')).toBeNull()
    expect(controls()).toHaveTextContent('共 7.0 秒')

    await user.click(shotEye(2))
    expect(draftNames()).toEqual(shotsOnly([1, 2, 3, 4, 5, 6, 7, 8]))
  })

  it('选中草稿里一块按 Alt+方向键挪一格：选中、焦点和播放头都跟着它，到头不再动；合成按新的先后提交', async () => {
    serveChain([])
    let segments: unknown
    server.use(
      http.post('*/api/generations/video-composites', async ({ request }) => {
        segments = ((await request.clone().json()) as { segments: unknown }).segments
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    const shot2 = () => within(draftTrack()).getByRole('button', { name: '镜头 2 · 1.0 秒 · 原片' })
    await user.click(shot2())
    expect(composeButton()).toBeDisabled()

    await user.keyboard('{Alt>}{ArrowRight}{/Alt}')
    expect(draftNames()).toEqual(shotsOnly([1, 3, 2, 4, 5, 6, 7, 8]))
    expect(shot2()).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(shot2()).toHaveFocus())
    await waitFor(() => expect(playhead()).toHaveValue('2'))
    expect(controls()).toHaveTextContent('共 8.0 秒')

    await user.keyboard('{Alt>}{ArrowLeft}{ArrowLeft}{ArrowLeft}{/Alt}')
    expect(draftNames()).toEqual(shotsOnly([2, 1, 3, 4, 5, 6, 7, 8]))
    await waitFor(() => expect(shot2()).toHaveFocus())

    await user.click(composeButton())
    await waitFor(() =>
      expect(segments).toEqual([
        { sourceJobId: ROOT_ID, start: 1, end: 2 },
        { sourceJobId: ROOT_ID, start: 0, end: 1 },
        { sourceJobId: ROOT_ID, start: 2, end: 8 },
      ]),
    )
  })

  it('拖草稿块的左、右把手：拖动中草稿不存，松手或丢失捕获都只保存一次并更新总长', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 200 }),
    )
    serveChain([])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(within(draftTrack()).getByRole('button', { name: '镜头 2 · 1.0 秒 · 原片' }))
    const key = draftStorageKey(CONVERSATION, ROOT_ID)
    const writes = vi.spyOn(Storage.prototype, 'setItem')
    const draftWrites = () => writes.mock.calls.filter(([written]) => written === key)

    const start = Object.assign(screen.getByRole('slider', { name: '裁剪开头' }), {
      setPointerCapture: () => undefined,
      hasPointerCapture: () => true,
      releasePointerCapture: () => undefined,
    })
    fireEvent.pointerDown(start, { pointerId: 1, button: 0, clientX: 100 })
    fireEvent.pointerMove(start, { pointerId: 1, clientX: 140 })
    await waitFor(() => expect(controls()).toHaveTextContent('00:01.40 / 00:08.00'))
    expect(playhead()).toHaveValue('1.4')
    expect(controls()).toHaveTextContent('共 8.0 秒')
    expect(draftWrites()).toEqual([])

    fireEvent.pointerUp(start, { pointerId: 1 })
    await waitFor(() => expect(controls()).toHaveTextContent('00:01.00 / 00:07.60'))
    expect(playhead()).toHaveValue('1')
    expect(controls()).toHaveTextContent('共 7.6 秒 · 比原片短 0.4 秒')
    expect(draftWrites()).toHaveLength(1)
    expect(within(smallCard('镜头 2')).getByText('0.6 秒（该镜头 1.0 秒）· 原片')).toBeVisible()

    const end = Object.assign(screen.getByRole('slider', { name: '裁剪结尾' }), {
      setPointerCapture: () => undefined,
      hasPointerCapture: () => true,
      releasePointerCapture: () => undefined,
    })
    fireEvent.pointerDown(end, { pointerId: 2, button: 0, clientX: 160 })
    fireEvent.pointerMove(end, { pointerId: 2, clientX: 150 })
    await waitFor(() => expect(controls()).toHaveTextContent('00:01.50 / 00:07.60'))
    expect(playhead()).toHaveValue('1.5')
    expect(controls()).toHaveTextContent('共 7.6 秒')
    expect(draftWrites()).toHaveLength(1)

    fireEvent.lostPointerCapture(end, { pointerId: 2 })
    await waitFor(() => expect(controls()).toHaveTextContent('共 7.5 秒'))
    fireEvent.pointerUp(window, { pointerId: 2 })
    expect(draftWrites()).toHaveLength(2)
  })

  it('往右拉长草稿块：舞台按拖动中的草稿停在这块的结尾，不是后面那一块', async () => {
    storeWholeEdit()
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 850, height: 200 }),
    )
    serveChain([editSegment({ id: EDIT_ID })])
    const user = userEvent.setup()
    await renderEditor()
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    await user.click(within(draftTrack()).getByRole('button', { name: /第 3 段/ }))
    act(() => screen.getByRole('slider', { name: '裁剪结尾' }).focus())
    await user.keyboard('{Shift>}{ArrowLeft}{/Shift}')
    await waitFor(() => expect(controls()).toHaveTextContent('共 8.5 秒'))

    const end = Object.assign(screen.getByRole('slider', { name: '裁剪结尾' }), {
      setPointerCapture: () => undefined,
      hasPointerCapture: () => true,
      releasePointerCapture: () => undefined,
    })
    fireEvent.pointerDown(end, { pointerId: 1, button: 0, clientX: 450 })
    fireEvent.pointerMove(end, { pointerId: 1, clientX: 490 })
    await waitFor(() => expect(controls()).toHaveTextContent('00:04.90 / 00:08.50'))
    expect(screen.getByLabelText('视频播放器')).toHaveAttribute('src', EDITED_URL)
    expect(playhead()).toHaveValue('4.9')
    expect(controls()).toHaveTextContent('共 8.5 秒')

    fireEvent.pointerUp(end, { pointerId: 1 })
    await waitFor(() => expect(controls()).toHaveTextContent('共 8.9 秒'))
    expect(controls()).toHaveTextContent('00:04.90 / 00:08.90')
    expect(screen.getByLabelText('视频播放器')).toHaveAttribute('src', EDITED_URL)
  })

  it('关键帧读不出的编辑段写「无法读取」，不能选用', async () => {
    files.delete(EDITED_URL)
    serveChain([editSegment({ id: EDIT_ID })])
    await renderEditor()
    await originalTrack()
    expect(await within(editTrack()).findByText('镜头 3–4 · 无法读取')).toBeVisible()
    expect(controls()).toHaveTextContent('共 8.0 秒')
  })

  it('选着一条在跑的编辑片段，小卡写进度；它完成后不再选着，也不自动选用', async () => {
    let chain = [
      editSegment({ id: EDIT_ID, status: 'submitted', outputUrl: null, durationMs: null }),
    ]
    serveJobs(() => chain)
    const user = userEvent.setup()
    const view = await renderEditor()
    await originalTrack()
    await user.click(await within(editTrack()).findByRole('button', { name: '镜头 3–4 · 生成中' }))
    expect(within(smallCard('镜头 3–4 · 正在生成')).getByText('完成后显示在编辑轨')).toBeVisible()

    chain = [editSegment({ id: EDIT_ID })]
    await act(() => view.queryClient.invalidateQueries())
    await waitFor(() => expect(smallCardOf('镜头 3–4 · 正在生成')).toBeNull())
    expect(await within(editTrack()).findByRole('button', { name: PART_1 })).toBeVisible()
    expect(partEye(PART_1)).toHaveAccessibleName('选用该片段')
  })

  it('存着的草稿对得上就照它恢复', async () => {
    storeWholeEdit()
    serveChain([editSegment({ id: EDIT_ID })])
    await renderEditor()
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    expect(draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1, 2, 3]),
      ...shotsOnly([5, 6, 7, 8]),
    ])
  })

  it('编辑记录还没读回来时草稿不能改：时间线不出现、不能合成，存着的草稿不被覆盖；读回来后照它恢复', async () => {
    storeWholeEdit()
    const key = draftStorageKey(CONVERSATION, ROOT_ID)
    const stored = window.localStorage.getItem(key)
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get('*/api/generations', async ({ request }) => {
        if (new URL(request.url).searchParams.get('rootJobId') !== null) await held
        return HttpResponse.json({ items: [editSegment({ id: EDIT_ID })] })
      }),
    )
    await renderEditor()
    expect(await screen.findByText('正在读取分段…')).toBeVisible()
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
    expect(screen.queryByRole('region', { name: '视频编辑时间线' })).toBeNull()
    expect(composeButton()).toBeDisabled()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Delete' })
    expect(window.localStorage.getItem(key)).toBe(stored)

    act(() => release())
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    expect(draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1, 2, 3]),
      ...shotsOnly([5, 6, 7, 8]),
    ])
    expect(window.localStorage.getItem(key)).toBe(stored)
  })

  it('存着的草稿对不上时从最近一次合成还原；和它一样就不能再合成', async () => {
    window.localStorage.setItem(
      draftStorageKey(CONVERSATION, ROOT_ID),
      JSON.stringify({
        entries: [{ kind: 'edit', editId: 'gone', seg: 1, t0: 0, t1: 1 }],
        closed: [],
      }),
    )
    serveChain([
      editSegment({ id: EDIT_ID }),
      composite({
        id: COMPOSITE_ID,
        request: {
          segments: [
            { sourceJobId: ROOT_ID, start: 0, end: 2, url: ROOT_URL },
            { sourceJobId: EDIT_ID, start: 0, end: null, url: EDITED_URL },
            { sourceJobId: ROOT_ID, start: 4, end: 8, url: ROOT_URL },
          ],
        },
      }),
    ])
    await renderEditor()
    await waitFor(() => expect(controls()).toHaveTextContent('共 9.0 秒'))
    expect(draftNames()).toEqual([
      ...shotsOnly([1, 2]),
      ...parts([1, 2, 3]),
      ...shotsOnly([5, 6, 7, 8]),
    ])
    expect(composeButton()).toBeDisabled()
  })

  it('存不进浏览器时提示一次，改动照常生效', async () => {
    serveChain([])
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(shotEye(2))
    await user.click(shotEye(3))
    expect(shotEye(3)).toHaveAccessibleName('开启镜头 3')
    expect(
      await screen.findAllByText('当前浏览器无法保存草稿，关闭编辑器后草稿将丢失'),
    ).toHaveLength(1)
  })
})

describe('失败提醒', () => {
  const failedEdit = (overrides: Partial<GenerationJob>) =>
    editSegment({ status: 'failed', outputUrl: null, durationMs: null, ...overrides })

  it('失败的编辑段不占编辑轨；工具条上写最近的一条，编辑段与合成按失败先后混排，后面写另有几条', async () => {
    serveChain([
      failedEdit({ id: EDIT_ID, errorMessage: '上游失败', finishedAt: '2026-09-16T10:03:00Z' }),
      failedEdit({
        id: SECOND_EDIT_ID,
        rangeStartMs: 5000,
        rangeEndMs: 6000,
        errorMessage: '模型超时',
        createdAt: '2026-09-16T10:04:00Z',
        finishedAt: '2026-09-16T10:07:00Z',
      }),
      composite({
        id: COMPOSITE_ID,
        status: 'failed',
        outputUrl: null,
        errorMessage: '拼接失败',
        finishedAt: '2026-09-16T10:06:00Z',
      }),
    ])
    await renderEditor()
    await originalTrack()

    await waitFor(() => expect(failureNotice()).toHaveTextContent('镜头 6 生成失败：模型超时'))
    expect(controls()).toHaveTextContent('另有 2 条')
    expect(within(editTrack()).queryByRole('button', { name: /^镜头/ })).toBeNull()
    expect(within(editTrack()).getByRole('button', { name: '生成镜头 3' })).toBeVisible()
    expect(controls()).toHaveTextContent('共 8.0 秒')
  })

  it('点 ✕ 关掉最近的一条，下一条顶上；关掉的记在浏览器里，重新打开编辑器也不再出现', async () => {
    serveChain([
      failedEdit({ id: EDIT_ID, errorMessage: '上游失败', finishedAt: '2026-09-16T10:03:00Z' }),
      composite({
        id: COMPOSITE_ID,
        status: 'failed',
        outputUrl: null,
        errorMessage: '拼接失败',
        finishedAt: '2026-09-16T10:06:00Z',
      }),
    ])
    const user = userEvent.setup()
    const first = await renderEditor()
    await waitFor(() => expect(failureNotice()).toHaveTextContent('合成失败：拼接失败'))
    await user.click(within(controls()).getByRole('button', { name: '关闭提醒' }))

    expect(failureNotice()).toHaveTextContent('镜头 3–4 生成失败：上游失败')
    expect(controls()).not.toHaveTextContent('另有')
    first.unmount()

    await renderEditor()
    await waitFor(() => expect(failureNotice()).toHaveTextContent('镜头 3–4 生成失败：上游失败'))
    await user.click(within(controls()).getByRole('button', { name: '关闭提醒' }))
    expect(failureNotice()).toBeNull()
  })

  it('点编辑段的失败：回到剪辑，选中那几个镜头，生成卡写上次失败的原因；重新提交后提醒与红字都不再出现', async () => {
    loginAs(mockAuthUser)
    const chain: GenerationJob[] = [failedEdit({ id: EDIT_ID, errorMessage: '上游失败' })]
    serveJobs(() => chain)
    server.use(
      http.post('*/api/generations/video-edits', () => {
        const created = editSegment({
          id: SECOND_EDIT_ID,
          status: 'submitted',
          outputUrl: null,
          createdAt: '2026-09-16T10:09:00Z',
        })
        chain.push(created)
        return HttpResponse.json({ generation: created }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(viewButton('版本'))
    const notice = await waitFor(() => {
      const found = failureNotice()
      if (found === null) throw new Error('还没有失败提醒')
      return found
    })
    await user.click(notice)

    expect(viewButton('剪辑')).toHaveAttribute('aria-pressed', 'true')
    expect(await shot(3)).toHaveAttribute('aria-pressed', 'true')
    expect(await shot(4)).toHaveAttribute('aria-pressed', 'true')
    expect(await shot(5)).toHaveAttribute('aria-pressed', 'false')
    expect(within(openCard()).getByText('镜头 3–4 · 视频生成')).toBeVisible()
    expect(within(openCard()).getByText('上次生成失败：上游失败')).toBeVisible()

    pasteTextIntoComposer(requestBox(), '换成黄昏')
    await waitFor(() => expect(generateButton()).toBeEnabled())
    await user.click(generateButton())

    expect(
      await within(editTrack()).findByRole('button', { name: '镜头 3–4 · 生成中' }),
    ).toBeVisible()
    expect(failureNotice()).toBeNull()
    expect(within(openCard()).queryByText(/上次生成失败/)).toBeNull()
  })

  it('失败按实际区间算：碰到同样镜头、区间不同的生成不顶掉它；点提醒选区恢复成那次生成的起止', async () => {
    serveChain([
      failedEdit({ id: EDIT_ID, rangeStartMs: 2500, rangeEndMs: 4000, errorMessage: '上游失败' }),
      editSegment({
        id: SECOND_EDIT_ID,
        status: 'submitted',
        outputUrl: null,
        createdAt: '2026-09-16T10:09:00Z',
      }),
    ])
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await waitFor(() => expect(failureNotice()).toHaveTextContent('镜头 3–4 生成失败：上游失败'))

    await user.click(await shot(3))
    await user.keyboard('{Shift>}{ArrowRight}{/Shift}')
    expect(within(openCard()).getByText('镜头 3–4 · 视频生成')).toBeVisible()
    expect(within(openCard()).queryByText(/上次生成失败/)).toBeNull()

    const notice = failureNotice()
    if (notice === null) throw new Error('没有失败提醒')
    await user.click(notice)
    expect(screen.getByText('2.5 秒 · 选区 2.5–4.0')).toBeVisible()
    expect(screen.getByRole('slider', { name: '裁剪开头' })).toHaveAttribute('aria-valuenow', '2.5')
    expect(within(openCard()).getByText('上次生成失败：上游失败')).toBeVisible()
  })

  it('点合成的失败回到剪辑视图，不选中东西；之后又提交过合成就不再提醒', async () => {
    const chain: GenerationJob[] = [
      editSegment({ id: EDIT_ID }),
      composite({
        id: COMPOSITE_ID,
        status: 'failed',
        outputUrl: null,
        errorMessage: '拼接失败',
        request: { segments: [] },
      }),
    ]
    serveJobs(() => chain)
    server.use(
      http.post('*/api/generations/video-composites', () => {
        const created = composite({
          id: '4d5e6f70-4444-4444-8444-444444444444',
          status: 'submitted',
          outputUrl: null,
          createdAt: '2026-09-16T10:09:00Z',
          finishedAt: null,
        })
        chain.push(created)
        return HttpResponse.json({ generation: created }, { status: 202 })
      }),
    )
    const user = userEvent.setup()
    await renderEditor()
    await originalTrack()
    await user.click(await within(editTrack()).findByRole('button', { name: /第 1 段/ }))
    await user.click(viewButton('版本'))
    await waitFor(() => expect(failureNotice()).toHaveTextContent('合成失败：拼接失败'))
    const notice = failureNotice()
    if (notice === null) throw new Error('没有失败提醒')
    await user.click(notice)

    expect(viewButton('剪辑')).toHaveAttribute('aria-pressed', 'true')
    expect(card()).toBeNull()
    expect(screen.queryByRole('region', { name: /的编辑片段$/ })).toBeNull()
    await user.click(composeButton())
    await waitFor(() => expect(failureNotice()).toBeNull())
  })
})
