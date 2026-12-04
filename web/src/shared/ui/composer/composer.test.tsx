import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { EditorView } from 'prosemirror-view'
import { createRef, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serializePromptContent } from '@/shared/lib/prompt-clipboard'
import { DialogRoot, DialogSurface, DialogTitle } from '@/shared/ui/dialog'
import {
  dropFilesIntoWindow,
  pasteFilesIntoComposer,
  pasteTextIntoComposer,
} from '@/testing/editor'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { Composer, type ComposerHandle, type ComposerMention } from './composer'
import type { ComposerNodeSpec } from './composer-node'
import { type ComposerSubmission, readyAttachment } from './use-composer-attachments'

type TagNode = { name: 'tag'; attrs: { id: string } }
type Item = { label: string; pick: 'tag' | 'frame' | 'blocked' }
const tag = (id: string) => ({ kind: 'node', node: { attrs: { id }, name: 'tag' } }) as const
const FRAME_URL = 'https://e.test/frame-2.png'
const frameMedia = readyAttachment({ kind: 'image', name: '帧 @2', url: FRAME_URL })
const NODES: readonly ComposerNodeSpec<TagNode>[] = [
  {
    attrNames: ['id'],
    leafText: (n) => `#${n.attrs.id}`,
    name: 'tag',
    render: (n) => <span>标签 {n.attrs.id}</span>,
  },
]
const ITEMS: readonly Item[] = [
  { label: '标签 a', pick: 'tag' },
  { label: '帧 @2', pick: 'frame' },
  { label: '满了', pick: 'blocked' },
]
const mention: ComposerMention<Item, TagNode> = {
  items: (q) => ITEMS.filter((i) => i.label.includes(q)),
  partsOf: (i) =>
    i.pick === 'tag'
      ? [tag('a')]
      : i.pick === 'frame'
        ? [{ kind: 'media', media: frameMedia }]
        : undefined,
  render: (m) => (
    <div aria-label="插入引用" ref={m.listRef} role="listbox">
      {m.items.map((it, i) => (
        <button
          aria-selected={i === m.active}
          key={it.label}
          onClick={() => m.onPick(i)}
          onMouseDown={(e) => e.preventDefault()}
          role="option"
          tabIndex={-1}
          type="button"
        >
          {it.label}
        </button>
      ))}
    </div>
  ),
}

const ed = (name = '输入消息') => screen.getByLabelText(name)
const btn = (name: string, root?: HTMLElement) =>
  (root ? within(root) : screen).getByRole('button', { name })
const sendBtn = () => btn('发送')
const dlg = (name: string) => screen.findByRole('dialog', { name })
const img = (name = '截图.png', type = 'image/png') => new File(['fake-png-bytes'], name, { type })
const vid = (name = '样片.mp4') => new File(['fake-mp4-bytes'], name, { type: 'video/mp4' })
const enter = (el = ed(), init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(el, { key: 'Enter', ...init })
const fileDrag = (files: File[]) => ({
  files,
  getData: () => '',
  items: files.map((f) => ({ kind: 'file', type: f.type, webkitGetAsEntry: () => null })),
  types: ['Files'],
})
const pill = (name: string, el = ed()) => {
  const h = within(el).getByText(name).parentElement
  if (!h) throw new Error(name)
  return h
}
const linesOf = (el = ed()) =>
  [...el.querySelectorAll('p')].map((p) =>
    [...p.childNodes]
      .map((n) =>
        n instanceof HTMLElement
          ? n.dataset['attachmentName']
            ? `[${n.dataset['attachmentName']}]`
            : ''
          : (n.textContent ?? ''),
      )
      .join(''),
  )
const inDialog = (children: ReactNode, onOpenChange?: (open: boolean) => void) => (
  <DialogRoot {...(onOpenChange ? { onOpenChange } : {})} open>
    <DialogSurface aria-describedby={undefined}>
      <DialogTitle>编辑</DialogTitle>
      {children}
    </DialogSurface>
  </DialogRoot>
)

describe('Composer', () => {
  beforeEach(() =>
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 })),
  )
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('输入、换行、IME 拦截、submitAction 与忙碌排队，以及多行附件回填', async () => {
    const user = userEvent.setup()
    const ref = createRef<ComposerHandle>()
    const onSubmit = vi.fn()
    const onStop = vi.fn()
    const { rerender } = await renderWithProviders(
      <Composer attachmentsEnabled onSubmit={onSubmit} ref={ref} />,
    )

    expect(sendBtn()).toBeDisabled()
    enter(ed(), { shiftKey: true })
    pasteTextIntoComposer(ed(), '产品宣传片')
    expect(linesOf()).toEqual(['', '产品宣传片'])
    enter(ed(), { isComposing: true })
    expect(onSubmit).not.toHaveBeenCalled()
    enter()
    expect(onSubmit).toHaveBeenLastCalledWith({
      media: [],
      parts: [{ kind: 'text', text: '产品宣传片' }],
      text: '产品宣传片',
    })

    onSubmit.mockClear()
    rerender(
      <Composer
        onSubmit={onSubmit}
        submitAction={{
          disabled: true,
          emphasis: 'primary',
          icon: 'video',
          label: '生成视频',
          pendingLabel: '生成中…',
        }}
      />,
    )
    expect(btn('生成视频')).toBeDisabled()
    enter()
    expect(onSubmit).not.toHaveBeenCalled()

    rerender(<Composer busy onStop={onStop} onSubmit={onSubmit} />)
    expect(btn('停止')).toBeInTheDocument()
    await user.click(sendBtn())
    expect([onSubmit.mock.calls.length, onStop.mock.calls.length]).toEqual([1, 0])

    rerender(<Composer attachmentsEnabled onSubmit={onSubmit} ref={ref} />)
    act(() => {
      ref.current?.clear()
      ed().focus()
    })
    pasteTextIntoComposer(ed(), '鞋')
    pasteFilesIntoComposer(ed(), [img()])
    enter(ed(), { shiftKey: true })
    enter(ed(), { shiftKey: true })
    pasteTextIntoComposer(ed(), '三行')
    await waitFor(() => expect(sendBtn()).toBeEnabled())
    const written = linesOf()
    expect(written).toEqual(['鞋[截图.png]', '', '三行'])
    enter()
    const sub = onSubmit.mock.lastCall?.[0] as ComposerSubmission
    expect(sub.text).toBe('鞋\n\n三行')
    act(() => {
      ref.current?.clear()
      ref.current?.restore(sub)
    })
    expect(linesOf()).toEqual(written)
  })

  it('粘贴上传与失败卡片：进度拦截、复用 URL、键盘/Esc/重试/移除与焦点归还', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    let release = () => {}
    let pngSigns = 0
    let failWebp = true
    server.use(
      http.post('*/api/uploads/sign', async ({ request }) => {
        const { contentType } = (await request.clone().json()) as { contentType: string }
        if (contentType === 'image/png') {
          pngSigns += 1
          await new Promise<void>((r) => void (release = r))
          return undefined
        }
        return failWebp ? HttpResponse.json({ detail: '签名不可用' }, { status: 503 }) : undefined
      }),
    )
    await renderWithProviders(<Composer attachmentsEnabled onSubmit={onSubmit} />)

    pasteFilesIntoComposer(ed(), [img()])
    expect(
      within(await waitFor(() => pill('截图.png'))).getByRole('progressbar', { name: '上传中' }),
    ).not.toHaveAttribute('aria-valuenow')
    expect(sendBtn()).toBeDisabled()
    enter()
    expect(onSubmit).not.toHaveBeenCalled()
    release()
    await waitFor(() => expect(sendBtn()).toBeEnabled())

    const url = 'https://e.test/u/S6-1.jpg'
    pasteTextIntoComposer(
      ed(),
      serializePromptContent([
        { text: '照这条：', type: 'text' },
        { source: { kind: 'url', url }, type: 'image' },
      ]),
    )
    expect(pngSigns).toBe(1)
    await user.click(sendBtn())
    expect((onSubmit.mock.lastCall?.[0] as ComposerSubmission).media.map((m) => m.url)).toEqual([
      expect.stringContaining('/mock-oss/'),
      url,
    ])

    pasteFilesIntoComposer(ed(), [img('纹理.webp', 'image/webp')])
    await within(pill('纹理.webp')).findByRole('img', { name: '上传失败' })
    expect(sendBtn()).toBeDisabled()
    fireEvent.keyDown(ed(), { key: 'ArrowLeft', keyCode: 37 })
    enter()
    const card = await dlg('纹理.webp上传失败')
    expect(within(card).getByText(/签名不可用/)).toBeInTheDocument()
    await waitFor(() => expect(btn('重试', card)).toHaveFocus())
    await user.keyboard('{Escape}')
    await waitFor(() => expect(ed()).toHaveFocus())

    failWebp = false
    fireEvent.click(pill('纹理.webp'))
    await user.click(btn('重试', await dlg('纹理.webp上传失败')))
    await waitFor(() => expect(sendBtn()).toBeEnabled())

    failWebp = true
    pasteFilesIntoComposer(ed(), [img('坏图.webp', 'image/webp')])
    await within(pill('坏图.webp')).findByRole('img', { name: '上传失败' })
    fireEvent.click(pill('坏图.webp'))
    await user.click(btn('移除', await dlg('坏图.webp上传失败')))
    expect(within(ed()).queryByText('坏图.webp')).not.toBeInTheDocument()
    expect(ed()).toHaveFocus()
    expect(sendBtn()).toBeEnabled()
  })

  it('上传中退格删附件：附件不再出现、上传完成后释放本地预览，撤销/重做与清空/append 历史边界', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const user = userEvent.setup()
    const ref = createRef<ComposerHandle>()
    const revoke = vi.fn()
    let release = () => {}
    const held = new Promise<void>((r) => void (release = r))
    server.use(
      http.post(
        '*/api/uploads/sign',
        async () => {
          await held
          return undefined
        },
        { once: true },
      ),
    )
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL = () => 'blob:m1'
        static override revokeObjectURL = revoke
      },
    )
    await renderWithProviders(
      <Composer attachmentsEnabled onSubmit={() => ref.current?.clear()} ref={ref} />,
    )

    pasteFilesIntoComposer(ed(), [img()])
    // 用方向键选中附件：点击在 jsdom 里要等 selectionchange 读回选区，会和粘贴聚焦后的选区回写抢先后
    fireEvent.keyDown(ed(), { key: 'ArrowLeft', keyCode: 37 })
    await user.keyboard('{Backspace}')
    await waitFor(() => expect(within(ed()).queryByText('截图.png')).not.toBeInTheDocument())
    release()
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:m1'))
    expect(within(ed()).queryByText('截图.png')).not.toBeInTheDocument()

    pasteTextIntoComposer(ed(), '参考')
    pasteFilesIntoComposer(ed(), [img('二.png')])
    await waitFor(() => expect(sendBtn()).toBeEnabled())
    await user.keyboard('{Control>}z{/Control}')
    expect(within(ed()).queryByText('二.png')).not.toBeInTheDocument()
    await user.keyboard('{Control>}y{/Control}')
    expect(await within(ed()).findByText('二.png')).toBeInTheDocument()

    vi.setSystemTime(Date.now() + 600)
    pasteTextIntoComposer(ed(), '，竖版')
    enter()
    await waitFor(() => expect(within(ed()).queryByText('二.png')).not.toBeInTheDocument())
    await user.keyboard('{Control>}z{/Control}')
    expect(ed()).toHaveTextContent('，竖版')
    act(() => ref.current?.append([{ kind: 'text', text: '\n转身' }]))
    await user.keyboard('{Control>}z{/Control}')
    expect(within(ed()).getByText('二.png')).toBeInTheDocument()
    expect(ed().textContent).not.toContain('转身')
  })

  it('拖放接入、灯箱与自定义 attachmentPreview（裁切自动弹卡且拖拽不关）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    let signs = 0
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname === '/api/uploads/sign') signs += 1
    })
    const v1 = await renderWithProviders(<Composer attachmentsEnabled onSubmit={onSubmit} />)
    pasteTextIntoComposer(ed(), '正文')
    vi.spyOn(EditorView.prototype, 'posAtCoords').mockReturnValue({ inside: 0, pos: 1 })
    const drag = fileDrag([img()])
    fireEvent.dragEnter(window, { dataTransfer: drag })
    expect(screen.getByTestId('composer-drop-overlay')).toBeInTheDocument()
    fireEvent.drop(ed(), { clientX: 10, clientY: 10, dataTransfer: drag })
    await waitFor(() => expect(sendBtn()).toBeEnabled())
    expect(signs).toBe(1)
    enter()
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        parts: [expect.objectContaining({ kind: 'media' }), { kind: 'text', text: '正文' }],
      }),
    )

    v1.rerender(<Composer onSubmit={onSubmit} />)
    expect(screen.queryByRole('button', { name: '添加附件' })).not.toBeInTheDocument()
    dropFilesIntoWindow([img('忽略.png')])
    expect(screen.queryByText('忽略.png')).not.toBeInTheDocument()
    v1.unmount()

    const crop = {
      aspect: 3 / 4,
      onChange: () => {},
      value: { height: 100, unit: '%' as const, width: 50, x: 25, y: 0 },
    }
    await renderWithProviders(
      <Composer
        attachmentPreview={(a) =>
          a.status !== 'ready' ? undefined : { crop, details: '首帧 · 3:4' }
        }
        attachmentsEnabled
        onSubmit={vi.fn()}
      />,
    )
    pasteFilesIntoComposer(ed(), [img('裁1.png')])
    const tip = await screen.findByRole('tooltip')
    expect(within(tip).getByText('首帧 · 3:4')).toBeInTheDocument()
    expect(within(pill('裁1.png')).getByRole('img', { name: '已裁切' })).toBeInTheDocument()
    fireEvent.mouseEnter(tip)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.pointerDown(within(tip).getByRole('group', { name: '拖动选择保留的部分' }))
    fireEvent.pointerMove(document)
    fireEvent.mouseLeave(tip)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.getByRole('tooltip')).toBe(tip)
    fireEvent.pointerUp(document)
    act(() => {
      vi.advanceTimersByTime(200)
    })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    vi.useRealTimers()

    ed().focus()
    fireEvent.click(pill('裁1.png'))
    expect(await dlg('裁1.png')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(ed()).toHaveFocus())
  })

  it('扩展点：自定义节点、静默恢复、addControl、accept/上限与 @ 菜单', async () => {
    const user = userEvent.setup()
    const ref = createRef<ComposerHandle<TagNode>>()
    const onChange = vi.fn()
    const onSubmit = vi.fn()
    const onOpenChange = vi.fn()
    let remaining = 1
    await renderWithProviders(
      inDialog(
        <Composer<TagNode, Item>
          accept="image"
          addControl={(open) => (
            <button onClick={open} type="button">
              插入参考图
            </button>
          )}
          ariaLabel="修改要求"
          attachmentLimit={{ notice: (d) => `最多 2 张，丢弃 ${d} 张`, remaining: () => remaining }}
          attachmentsEnabled
          dropScope="card"
          mention={mention}
          nodes={NODES}
          onChange={onChange}
          onSubmit={onSubmit}
          ref={ref}
        />,
        onOpenChange,
      ),
    )
    await waitFor(() => expect(ref.current).not.toBeNull())
    const extEd = ed('修改要求')
    expect(btn('插入参考图')).toBeInTheDocument()

    const parts = [
      { kind: 'text', text: '把 ' },
      tag('a'),
      { kind: 'media', media: frameMedia },
    ] as const
    act(() => ref.current?.insert(parts))
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith([...parts]))
    enter(extEd)
    expect(onSubmit).toHaveBeenCalledWith({ media: [frameMedia], parts: [...parts], text: '把' })

    onChange.mockClear()
    act(() =>
      ref.current?.restore({
        media: [],
        parts: [tag('a'), { kind: 'text', text: '旧' }],
        text: '',
      }),
    )
    expect(onChange).not.toHaveBeenCalled()
    pasteTextIntoComposer(extEd, '新')
    await waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith([tag('a'), { kind: 'text', text: '旧新' }]),
    )

    pasteFilesIntoComposer(extEd, [img('一.png'), img('二.png')])
    expect(screen.getByTestId('composer-notice')).toHaveTextContent('最多 2 张，丢弃 1 张')
    remaining = 1
    pasteFilesIntoComposer(extEd, [vid()])
    fireEvent.click(pill('样片.mp4', extEd))
    expect(within(await dlg('样片.mp4上传失败')).getByText(/不是图片/)).toBeInTheDocument()

    act(() => ref.current?.clear())
    onSubmit.mockClear()
    act(() => extEd.focus())
    await user.keyboard('@满')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('listbox', { name: '插入引用' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: '插入引用' })).not.toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()

    await user.keyboard('，看@帧')
    await user.keyboard('{Enter}')
    expect(onSubmit).not.toHaveBeenCalled()
    await user.keyboard('@')
    await user.click(screen.getByRole('option', { name: '标签 a' }))
    await user.keyboard('{Enter}')
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        parts: [
          { kind: 'text', text: '@满，看' },
          { kind: 'media', media: expect.objectContaining({ url: FRAME_URL }) },
          tag('a'),
        ],
      }),
    )
  })
})
