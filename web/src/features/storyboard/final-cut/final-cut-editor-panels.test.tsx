import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pasteTextIntoComposer } from '@/testing/editor'
import { audio, mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  WRITE_URL,
  editorRoot,
  keepRealSaveDelay,
  openEditor,
  progress,
  savedClips,
  savedFilm,
  setUpEditorCase,
  shot,
  takes,
  tearDownEditorCase,
  twoVideos,
  undoButton,
  waitSaved,
} from '@/testing/final-cut-editor'
import { files, sounds } from '@/testing/final-cut-media'
import { makeGenerationJob } from '@/testing/generation-job'
import { makeMediaUpload } from '@/testing/media-upload'
import { seedMockFilm } from '@/testing/mocks/film'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import type { GenerationJob } from '../storyboard.api'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

beforeEach(() => {
  window.localStorage.clear()
  setUpEditorCase()
})
afterEach(tearDownEditorCase)

const side = () => screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
const tab = (name: string | RegExp) => within(side()).getByRole('tab', { name })
const row = (number = 1) => screen.getByRole('group', { name: `画面 ${String(number)}` })
const itemCard = (name: RegExp) =>
  within(within(side()).getByRole('list')).getByRole('group', { name })
const savedItems = () => savedFilm().match(/<div [^>]*class="clip component"[^>]*>/g) ?? []

describe('final-cut 编辑器 · 右栏页签与元素', () => {
  it('连点「加到播放头」只加一个元素并可撤销', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()

    // 播放头移到末尾加元素并撤销；连点加到播放头防重入只加一个
    progress().focus()
    await user.keyboard('{End}')
    await user.click(tab('元素'))
    const addBtn = within(itemCard(/^测试叠加/)).getByRole('button', { name: '加到播放头' })
    fireEvent.click(addBtn)
    fireEvent.click(addBtn)
    await waitSaved(() => expect(savedItems()).toHaveLength(1))
    expect(savedItems()[0]).toContain('data-start="3.5" data-duration="4"')
    await user.click(undoButton())
    await waitSaved(() => expect(savedItems()).toHaveLength(0))
  })

  it('选中片段自动切「属性」，点空白/撤销删片回到原目录并恢复筛选；卡片按 ] 选中后可 Delete', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    const clip = (name: RegExp) => within(row()).getByRole('button', { name })

    // 模板页签加过滤条件后选中时间线片段自动切属性
    await user.click(tab('模板'))
    await user.type(within(side()).getByRole('searchbox', { name: '搜索模板' }), '画面')
    await user.click(within(itemCard(/^测试画面/)).getByRole('button', { name: '加到播放头' }))
    const added = await within(row(2)).findByRole('button', { name: /^选中：测试画面，/ })
    await user.click(added)
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')

    // 撤销删掉选中片段回到模板页签并保留搜索词
    await user.click(undoButton())
    await waitFor(() => expect(screen.queryByRole('group', { name: '画面 2' })).toBeNull())
    expect(tab('模板')).toHaveAttribute('aria-selected', 'true')
    expect(within(side()).getByRole('searchbox', { name: '搜索模板' })).toHaveValue('画面')

    // 点空白取消选中回到原目录；目录卡片聚焦按 ] 选中后焦点交还编辑器根，Delete 正常删除
    await user.click(tab('元素'))
    await user.click(clip(/2\.0 秒$/))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')
    await user.click(row())
    expect(tab('元素')).toHaveAttribute('aria-selected', 'true')

    within(itemCard(/^测试叠加/))
      .getByRole('button', { name: '加到播放头' })
      .focus()
    await user.keyboard(']')
    expect(editorRoot()).toHaveFocus()
    await user.keyboard('{Delete}')
    await waitSaved(() => expect(savedClips()).toHaveLength(0))
  })
})

describe('final-cut 编辑器 · 配乐页签（音频库、本对话、上传与生成音乐）', () => {
  const GUITAR_URL = 'https://media.test/audio/guitar.m4a'
  const NIGHT_URL = 'https://media.test/audio/night.m4a'
  const UPLOAD_URL = 'https://media.test/audio/upload.mp3'
  files.set(UPLOAD_URL, { keyframes: [], duration: 12.4 })
  sounds.add(UPLOAD_URL)

  const musicJob = (overrides: Partial<GenerationJob> = {}) =>
    makeGenerationJob({ kind: 'audio', request: { prompt: '轻快电子节奏' }, ...overrides })
  const guitar = musicJob({
    id: '11111111-1111-4111-8111-111111111111',
    request: { prompt: '轻快原声吉他' },
    outputUrl: GUITAR_URL,
    durationMs: 30_000,
    createdAt: '2026-09-01T12:00:00Z',
  })
  const night = musicJob({
    id: '22222222-2222-4222-8222-222222222222',
    request: { prompt: '城市夜景氛围' },
    outputUrl: NIGHT_URL,
    durationMs: 168_000,
    createdAt: '2026-09-01T14:00:00Z',
  })

  it('音频库右键「加到播放头」落盘配乐', async () => {
    putMockProjectMain(CONVERSATION, twoVideos())
    const user = userEvent.setup()
    await openEditor()
    await user.click(tab('配乐'))
    await user.click(within(side()).getByRole('radio', { name: '音频库' }))
    const item = await within(
      await within(side()).findByRole('list', { name: '音频库' }),
    ).findByRole('button', { name: '轻快原声吉他' })

    // 右键加到播放头落盘配乐片段
    fireEvent.contextMenu(item)
    await user.click(await screen.findByRole('menuitem', { name: '加到播放头' }))
    await waitSaved(() => expect(savedFilm()).toContain('library=guitar'))
  })

  it('本对话音频列表排序搜索、未完成态禁加、已用项点击定位、互斥试听与切页签停播，以及上传音频读时长入轨', async () => {
    const played: string[] = []
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (
      this: HTMLMediaElement,
    ) {
      played.push(this.getAttribute('src') ?? '')
      return Promise.resolve()
    })
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
    const confirms: unknown[] = []
    server.use(
      http.get('*/api/conversations/:conversationId/uploads', () =>
        HttpResponse.json({
          items: [
            makeMediaUpload({
              contentType: 'audio/mpeg',
              durationMs: null,
              height: null,
              kind: 'audio',
              url: UPLOAD_URL,
              width: null,
              createdAt: '2026-09-01T13:00:00Z',
            }),
          ],
        }),
      ),
      http.post('*/api/uploads/:uploadId/confirm', async ({ request }) => {
        confirms.push(await request.clone().json())
        return undefined
      }),
    )
    putMockProjectMain(
      CONVERSATION,
      mainFile([
        video({ src: URL_A }),
        audio({ id: 'used-guitar', src: GUITAR_URL, start: 1_000 }),
      ]),
    )
    const user = userEvent.setup()
    await openEditor([
      ...takes,
      guitar,
      night,
      musicJob({ status: 'submitted', request: { prompt: '生成中曲目' } }),
    ])
    await user.click(tab(/^配乐/))

    const list = () => within(side()).getByRole('list', { name: '音频' })
    await within(side()).findByRole('list', { name: '音频' })
    // 未完成项不可试听也不能加入
    expect(within(list()).queryByRole('button', { name: '试听：生成中曲目' })).toBeNull()
    // 上传音频探测出时长 0:12
    expect(await within(list()).findByText('0:12')).toBeVisible()

    // 搜索过滤
    const search = within(side()).getByRole('searchbox', { name: '搜索音频' })
    await user.type(search, '夜景')
    expect(within(list()).getAllByRole('listitem')).toHaveLength(1)
    await user.clear(search)

    // 互斥试听与切页签停播
    await user.click(within(list()).getByRole('button', { name: '试听：轻快原声吉他' }))
    await user.click(within(list()).getByRole('button', { name: '试听：城市夜景氛围' }))
    expect(played).toEqual([GUITAR_URL, NIGHT_URL])
    await user.click(tab('镜头'))
    expect(pause).toHaveBeenCalled()
    await user.click(tab(/^配乐/))

    // 点击已用项选中时间线对应片段（不新增）；点未用项加入轨道；导入文件确认上传
    await user.click(within(list()).getByRole('button', { name: '轻快原声吉他，已用' }))
    expect(tab('属性')).toHaveAttribute('aria-selected', 'true')
    await user.click(tab(/^配乐/))
    await user.click(within(list()).getByRole('button', { name: '城市夜景氛围' }))
    await waitSaved(() => expect(savedFilm()).toContain(NIGHT_URL))

    const wav = new File(['wav'], '配乐.wav', { type: 'audio/wav' })
    await user.upload(within(side()).getByLabelText('选择音频文件'), wav)
    await waitFor(() => expect(confirms).toEqual([{ conversationId: CONVERSATION }]))
  })

  it('生成音乐弹窗支持剧本配乐预填、快捷描述、超 3000 字禁提、提交入列与失败重试沿用原描述', async () => {
    const records: GenerationJob[] = [
      musicJob({
        status: 'failed',
        errorMessage: '音频生成服务暂不可用',
        request: { prompt: '失败曲目' },
      }),
    ]
    const bodies: unknown[] = []
    const user = userEvent.setup()
    await openEditor(takes)
    server.use(
      http.get('*/api/generations', ({ request }) =>
        new URL(request.url).searchParams.get('kind') === 'audio'
          ? HttpResponse.json({ items: records })
          : HttpResponse.json({ items: takes }),
      ),
      http.post('*/api/generations/music', async ({ request }) => {
        const body = (await request.clone().json()) as { prompt: string }
        bodies.push(body)
        records.unshift(musicJob({ status: 'submitted', request: { prompt: body.prompt } }))
        return undefined
      }),
    )
    seedMockFilm(CONVERSATION, { musicDescription: '极简氛围钢琴' })
    await user.click(tab('配乐'))
    await within(side()).findByRole('list', { name: '音频' })

    // 打开生成音乐：预填剧本配乐、超长禁提、点快捷描述替换并提交
    await user.click(within(side()).getByRole('button', { name: '生成音乐' }))
    const popover = await screen.findByRole('dialog', { name: '生成音乐' })
    const editor = within(popover).getByRole('textbox', { name: '音乐描述' })
    const submit = within(popover).getByRole('button', { name: '生成音乐' })
    await waitFor(() => expect(editor).toHaveTextContent('极简氛围钢琴'))

    pasteTextIntoComposer(editor, '钢'.repeat(3001))
    await waitFor(() => expect(submit).toBeDisabled())

    await user.click(
      within(within(popover).getByRole('group', { name: '快捷描述' })).getByRole('button', {
        name: '都市轻快',
      }),
    )
    await waitFor(() => expect(submit).toBeEnabled())
    act(() => editor.focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(popover).not.toBeInTheDocument())
    expect(bodies[0]).toEqual({
      conversationId: CONVERSATION,
      prompt: '松弛都市轻节奏，柔和电钢琴',
      taskId: null,
    })

    // 失败项查看失败原因并点击重新生成沿用原描述
    await user.click(within(side()).getByRole('button', { name: '查看失败原因：失败曲目' }))
    expect(await screen.findByText('音频生成服务暂不可用')).toBeVisible()
    await user.keyboard('{Escape}')
    await user.click(within(side()).getByRole('button', { name: '重新生成：失败曲目' }))
    const retryPop = await screen.findByRole('dialog', { name: '生成音乐' })
    expect(within(retryPop).getByRole('textbox', { name: '音乐描述' })).toHaveTextContent(
      '失败曲目',
    )
    await user.click(within(retryPop).getByRole('button', { name: '生成音乐' }))
    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toEqual({ conversationId: CONVERSATION, prompt: '失败曲目', taskId: null })
  })
})

describe('final-cut 编辑器 · 切走再切回保存排空', () => {
  it('多次编辑在途保存未完即切走再切回：等待全部保存完成后再读取主文件，不丢改动不冲突', async () => {
    keepRealSaveDelay()
    putMockProjectMain(
      CONVERSATION,
      mainFile(
        [
          video({ label: '甲', src: URL_A, duration: 2_000 }),
          video({ id: 'clip-2', label: '乙', src: URL_B, start: 2_000 }),
        ],
        { width: 720, height: 1280 },
      ),
    )
    const waiting: (() => void)[] = []
    let held = 0
    server.use(
      http.put(WRITE_URL, async () => {
        if (held >= 2) return undefined
        held += 1
        await new Promise<void>((resolve) => waiting.push(resolve))
        return undefined
      }),
    )
    const user = userEvent.setup()
    const { close, reopen } = await openEditor()
    await user.click(within(row()).getByRole('button', { name: /^选中：甲，/ }))
    await user.keyboard('{Delete}')
    await waitFor(() => expect(held).toBe(1), { timeout: 4000 })
    await user.click(await shot(/^出片 A 镜头 1，/))
    await user.keyboard('{Enter}')

    close()
    await new Promise((resolve) => setTimeout(resolve, 50))
    reopen()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(screen.queryByRole('toolbar', { name: '剪辑工具' })).toBeNull()

    waiting.shift()?.()
    await waitFor(() => expect(held).toBe(2))
    expect(screen.queryByRole('toolbar', { name: '剪辑工具' })).toBeNull()
    waiting.shift()?.()

    await screen.findByRole('toolbar', { name: '剪辑工具' })
    const labels = within(row())
      .getAllByRole('button', { name: /^选中：/ })
      .map((button) => /^选中：(.+?)，/.exec(button.getAttribute('aria-label') ?? '')?.[1])
    expect(labels).toEqual(['乙', 'A · 镜头 1'])
    expect(savedClips()).toHaveLength(2)
    expect(screen.queryByText(/已在别处修改/)).toBeNull()
  })
})
