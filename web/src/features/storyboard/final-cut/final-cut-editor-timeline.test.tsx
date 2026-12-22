import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mainFile, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  TAKE_A,
  URL_A,
  URL_SILENT,
  URL_UNREADABLE,
  WRITE_URL,
  openEditor,
  quietTakes,
  savedClips,
  serveGenerations,
  setUpEditorCase,
  shot,
  takes,
  tearDownEditorCase,
  twoVideos,
  waitSaved,
} from '@/testing/final-cut-editor'
import { files } from '@/testing/final-cut-media'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { putMockProjectMain } from '@/testing/mocks/whole-film'
import { renderWithProviders } from '@/testing/render'
import { FinalCutEditor } from './final-cut-editor'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

describe('final-cut 编辑器 · 素材加入与镜头页签', () => {
  it('素材有声探测决定是否静音；读写主文件失败支持重试恢复', async () => {
    // 1. 读主文件失败点击重试打开
    const user = userEvent.setup()
    putMockProjectMain(CONVERSATION, twoVideos())
    server.use(
      http.get(WRITE_URL, () => HttpResponse.json({ detail: '服务暂时不可用' }, { status: 503 }), {
        once: true,
      }),
    )
    serveGenerations([...takes, ...quietTakes])
    await renderWithProviders(<FinalCutEditor conversationId={CONVERSATION} saveDelayMs={10} />)
    expect(await screen.findByText(/服务暂时不可用/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('toolbar', { name: '剪辑工具' })

    // 2. 保存被拒后点重新保存成功，同时验证有声/无声/不可读素材标记
    server.use(
      http.put(
        WRITE_URL,
        () => HttpResponse.json({ detail: '工作区暂时写不进去' }, { status: 503 }),
        { once: true },
      ),
    )
    await user.click(await shot(/^出片 C 镜头 1，/))
    await user.keyboard('{Enter}')
    expect(await screen.findByText(/工作区暂时写不进去/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '重新保存' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))

    await user.click(await shot(/^出片 D 镜头 1，/))
    await user.keyboard('{Enter}')
    await waitSaved(() => expect(savedClips()).toHaveLength(4))
    const clipOf = (url: string) => savedClips().find((item) => item.includes(`src="${url}"`))
    expect(clipOf(URL_A)).not.toContain('muted')
    for (const url of [URL_SILENT, URL_UNREADABLE]) {
      expect(clipOf(url)).toContain(' muted="true"')
      expect(clipOf(url)).not.toContain('data-has-audio')
    }
  })

  it('镜头页签支持版本切换与整条加入轨道', async () => {
    const URL_A_EDIT = 'https://media.test/take-a-edit.mp4'
    files.set(URL_A_EDIT, { keyframes: [0, 1.5], duration: 3 })
    const records = [
      ...takes,
      makeGenerationJob({
        operation: 'compose',
        createdAt: '2026-09-01T10:10:00Z',
        outputUrl: URL_A_EDIT,
        shotIndex: 1,
        rootJobId: TAKE_A,
        sourceJobId: TAKE_A,
        durationMs: 3000,
      }),
    ]
    putMockProjectMain(CONVERSATION, mainFile([video({ src: URL_A, duration: 2_000 })]))
    const user = userEvent.setup()
    await openEditor(records)
    await shot(/^出片 A 镜头 1，0\.0–1\.5 秒/)

    const card = (take: string) =>
      within(screen.getByRole('group', { name: '镜头组 1' })).getByRole('article', {
        name: `出片 ${take}`,
      })

    // 版本切换 V2 → V1 显示已用与 6.0s
    const versions = within(card('A')).getByRole('radiogroup', { name: '出片 A 的版本' })
    await user.click(within(versions).getByRole('radio', { name: 'V1 原片，已用' }))
    expect(await shot(/^出片 A 镜头 3，4\.5–6\.0 秒/)).toBeVisible()

    // 卡片「+」把出片 B 整条接在末尾（保留别处选区）
    await user.click(await shot(/^出片 A 镜头 1，0\.0–2\.0 秒/))
    await user.click(within(card('B')).getByRole('button', { name: '整条加入轨道' }))
    await waitSaved(() => expect(savedClips()).toHaveLength(3))
    expect(screen.getByRole('group', { name: '已选 1 段 · 2.0s' })).toBeVisible()
  })
})
