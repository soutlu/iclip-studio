import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { pasteTextIntoComposer } from '@/testing/editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import type { GenerationJob } from '../storyboard.api'
import { SUBMIT_HOLD_MS } from '../use-submit-lock'
import { FrameImageEditor } from './frame-image-editor'
import { editDraftKey } from './image-edit-draft'
import type { EditDraftPart, FrameEditDraft, StoryboardFrameTarget } from './image-edit-types'

const target: StoryboardFrameTarget = {
  conversationId: 'ff2c1c0e-6c4f-4f0e-9a2b-0f2f3a4b5c6d',
  shotIndex: 1,
  frameNumber: 1,
}
const BASE = 'https://example.com/original.png'
const FRAME_2 = 'https://example.com/frame-2.png'
const RESULT = 'https://example.com/old-result.png'
const draft: FrameEditDraft = {
  annotations: [],
  parts: [{ kind: 'text', text: '将衣服改成蓝色' }],
}
const job = (over: Partial<GenerationJob> = {}): GenerationJob =>
  makeGenerationJob({
    metadata: { frame: 1, shot: 1 },
    sourceUrl: BASE,
    kind: 'image',
    status: 'pending',
    createdAt: '2026-09-07T12:00:00Z',
    request: { prompt: '将衣服改成蓝色', referenceImageUrls: [BASE] },
    ...over,
  })

function EditorPage({
  regenerate,
}: {
  regenerate?: ComponentProps<typeof FrameImageEditor>['regenerate']
}) {
  const [open, setOpen] = useState(true)
  const [frames, setFrames] = useState([BASE, FRAME_2])
  return (
    <>
      {open && (
        <FrameImageEditor
          target={target}
          currentUrl={frames[0]}
          subtitle={`镜头组 ${target.shotIndex} · 帧 @${target.frameNumber}`}
          frames={frames.map((url, index) => ({ name: `帧 @${index + 1}`, url }))}
          aspectRatio="9:16"
          regenerate={regenerate}
          onClose={() => setOpen(false)}
          onApply={async (_previous, url) => {
            if (url !== null) setFrames([url, FRAME_2])
          }}
        />
      )}
      <Toaster />
    </>
  )
}

describe('图片编辑器 · 受理后的停留', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn().mockResolvedValue({ close: vi.fn(), height: 1200, width: 800 }),
    )
    sessionStorage.clear()
    sessionStorage.setItem(editDraftKey(target), JSON.stringify({ [BASE]: draft }))
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
    toast.dismiss()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const advance = (ms: number) => {
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  }
  const recordSubmissions = () => {
    const submissions: Record<string, unknown>[] = []
    server.use(
      http.post('*/api/generations/image', async ({ request }) => {
        submissions.push((await request.json()) as Record<string, unknown>)
        return HttpResponse.json({ generation: job() }, { status: 202 })
      }),
    )
    return submissions
  }
  const openRegenerate = async (editor: HTMLElement, user: ReturnType<typeof userEvent.setup>) => {
    const strip = await within(editor).findByRole('group', { name: '该帧的图片' })
    await user.click(within(strip).getByRole('button', { name: '再生成' }))
    const send = within(editor)
      .getAllByRole('button', { name: '再生成' })
      .find((button) => !strip.contains(button))
    if (send === undefined) throw new Error('输入卡没有「再生成」按钮')
    await waitFor(() => expect(send).toBeEnabled())
    return send
  }
  const regeneratePrompt: EditDraftPart[] = [{ kind: 'text', text: '金发女生的脚部特写' }]

  it.each(['改图', '再生成'] as const)(
    '%s：受理后按钮和回车都不再提交，停留过后恢复',
    async (mode) => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const submissions = recordSubmissions()
      const submit = vi.fn(async () => {})
      await renderWithProviders(
        mode === '再生成' ? (
          <EditorPage regenerate={{ parts: regeneratePrompt, submit }} />
        ) : (
          <EditorPage />
        ),
      )
      const editor = await screen.findByRole('dialog')
      const send =
        mode === '再生成'
          ? await openRegenerate(editor, user)
          : within(editor).getByRole('button', { name: '生成图片' })
      const label = mode === '再生成' ? '再生成' : '生成图片'
      const calls = () => (mode === '再生成' ? submit.mock.calls.length : submissions.length)
      await waitFor(() => expect(send).toBeEnabled())

      await user.click(send)
      expect(await within(editor).findByRole('button', { name: '已提交' })).toBe(send)
      expect(send).toBeDisabled()
      fireEvent.keyDown(within(editor).getByRole('textbox', { name: '修改要求' }), {
        key: 'Enter',
      })
      await user.click(send)
      advance(SUBMIT_HOLD_MS - 500)
      expect(send).toHaveAccessibleName('已提交')
      expect(calls()).toBe(1)

      advance(500)
      await waitFor(() => expect(send).toHaveAccessibleName(label))
      await waitFor(() => expect(send).toBeEnabled())
      await user.click(send)
      await waitFor(() => expect(calls()).toBe(2))
    },
  )

  it.each(['改图', '再生成'] as const)('%s：提交失败不打勾，立刻能重试', async (mode) => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    let attempts = 0
    server.use(
      http.post('*/api/generations/image', () => {
        attempts += 1
        return HttpResponse.json({ detail: '图片额度已用完' }, { status: 422 })
      }),
    )
    const submit = vi.fn(async () => {
      throw new Error('再生成被拒')
    })
    await renderWithProviders(
      mode === '再生成' ? (
        <EditorPage regenerate={{ parts: regeneratePrompt, submit }} />
      ) : (
        <EditorPage />
      ),
    )
    const editor = await screen.findByRole('dialog')
    const send =
      mode === '再生成'
        ? await openRegenerate(editor, user)
        : within(editor).getByRole('button', { name: '生成图片' })
    await waitFor(() => expect(send).toBeEnabled())

    await user.click(send)
    expect(
      await within(editor).findByText(mode === '再生成' ? '再生成提交失败' : /图片额度已用完/),
    ).toBeVisible()
    await waitFor(() => expect(send).toBeEnabled())
    expect(send).toHaveAccessibleName(mode === '再生成' ? '再生成' : '生成图片')
    await user.click(send)
    await waitFor(() => expect(mode === '再生成' ? submit.mock.calls.length : attempts).toBe(2))
  })

  it('停留中换底图：输入卡换 key 重挂，锁还在，过后按新底图提交', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const completed = job({ status: 'completed', outputUrl: RESULT })
    server.use(http.get('*/api/generations', () => HttpResponse.json({ items: [completed] })))
    const submissions = recordSubmissions()
    await renderWithProviders(<EditorPage />)
    const editor = await screen.findByRole('dialog')
    const strip = await within(editor).findByRole('group', { name: '该帧的图片' })
    const result = await within(strip).findByRole('button', { name: /^结果 · / })
    const original = within(editor).getByRole('textbox', { name: '修改要求' })
    const generate = within(editor).getByRole('button', { name: '生成图片' })
    await waitFor(() => expect(generate).toBeEnabled())

    await user.click(generate)
    await within(editor).findByRole('button', { name: '已提交' })
    await user.click(result)
    expect(original).not.toBeInTheDocument()

    const textbox = within(editor).getByRole('textbox', { name: '修改要求' })
    pasteTextIntoComposer(textbox, '换成红色')
    const held = within(editor).getByRole('button', { name: '已提交' })
    expect(held).toBeDisabled()
    fireEvent.keyDown(textbox, { key: 'Enter' })
    await user.click(held)
    expect(submissions).toHaveLength(1)

    advance(SUBMIT_HOLD_MS)
    await waitFor(() => expect(held).toHaveAccessibleName('生成图片'))
    await waitFor(() => expect(held).toBeEnabled())
    await user.click(held)
    await waitFor(() => expect(submissions).toHaveLength(2))
    expect(submissions[1]?.['sourceUrl']).toBe(RESULT)
  })
})
