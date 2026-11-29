import { fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { renderWithProviders } from '@/testing/render'
import { MAX_ANNOTATIONS } from '../generation-limits'
import { AnnotationCanvas } from './annotation-canvas'
import { TOO_MANY_ANNOTATIONS } from './image-edit-draft'
import type { ImageAnnotation } from './image-edit-types'

const pt = (x: number, y: number) => ({ x, y })
const mk = (
  id: string,
  number: number,
  kind: ImageAnnotation['kind'],
  points: { x: number; y: number }[],
): ImageAnnotation => ({ id, number, kind, points })
const rect = mk('jacket', 1, 'rectangle', [pt(0.2, 0.3), pt(0.6, 0.8)])
const boot = mk('boot', 2, 'point', [pt(0.8, 0.2)])
const btn = (name: string) => screen.getByRole('button', { name })
const qbtn = (name: string) => screen.queryByRole('button', { name })

function Editor(p: {
  initial?: ImageAnnotation[]
  disabled?: boolean
  onRef?: (id: string) => void
  onChange?: (n: ImageAnnotation[]) => void
}) {
  const [list, setList] = useState(p.initial ?? [])
  const [sel, setSel] = useState<string | null>(null)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  return (
    <>
      <AnnotationCanvas
        url="/frame.png"
        annotations={list}
        onChange={(next) => (setList(next), p.onChange?.(next))}
        selectedId={sel}
        onSelect={setSel}
        disabled={p.disabled ?? false}
        toolbarHost={host}
        {...(p.onRef ? { onInsertReference: p.onRef } : {})}
      />
      <div ref={setHost} />
      <Toaster />
    </>
  )
}

function loadImage() {
  const img = screen.getByRole('img', { name: '当前编辑帧' })
  Object.defineProperties(img, { naturalWidth: { value: 400 }, naturalHeight: { value: 800 } })
  fireEvent.load(img)
  return Object.assign(screen.getByRole('group', { name: '图片标注画布' }), {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 800 }),
    setPointerCapture: () => {},
    hasPointerCapture: () => false,
    releasePointerCapture: () => {},
  })
}

const ptr = (el: Element, x: number, y: number, up = el, move?: [number, number]) => {
  fireEvent.pointerDown(el, { clientX: x, clientY: y, button: 0 })
  if (move) fireEvent.pointerMove(up, { clientX: move[0], clientY: move[1] })
  fireEvent.pointerUp(up, { clientX: move?.[0] ?? x, clientY: move?.[1] ?? y })
}

beforeEach(() => {
  type Cb = (e: { contentRect: { width: number; height: number } }[]) => void
  vi.stubGlobal(
    'ResizeObserver',
    class {
      cb: Cb
      constructor(cb: Cb) {
        this.cb = cb
      }
      observe() {
        this.cb([{ contentRect: { width: 800, height: 800 } }])
      }
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'PointerEvent',
    class extends MouseEvent {
      pointerId = 1
    },
  )
})
afterEach(() => (toast.dismiss(), vi.unstubAllGlobals()))

describe('AnnotationCanvas', () => {
  it('点标注连续落点与消选、忽略留白、取消画笔与上限提示', async () => {
    const user = userEvent.setup()
    const changed = vi.fn()
    const view = await renderWithProviders(<Editor onChange={changed} />)
    const canvas = loadImage()
    ptr(canvas, 20, 20)
    expect([qbtn('选择标注'), qbtn('标注 1')]).toEqual([null, null])
    ptr(canvas, 400, 400)
    expect(changed).toHaveBeenLastCalledWith([
      expect.objectContaining({ number: 1, kind: 'point', points: [pt(0.5, 0.5)] }),
    ])
    ptr(canvas, 440, 480)
    ptr(btn('标注 1'), 400, 400, canvas)
    expect(btn('标注 1')).toHaveAttribute('aria-pressed', 'true')
    ptr(canvas, 560, 600)
    expect([btn('标注 1').getAttribute('aria-pressed'), qbtn('标注 3')]).toEqual(['false', null])
    ptr(canvas, 560, 600)
    expect(btn('标注 3')).toBeInTheDocument()
    await user.click(btn('自由画笔'))
    fireEvent.pointerDown(canvas, { clientX: 300, clientY: 300, button: 0 })
    fireEvent.pointerCancel(canvas)
    expect(qbtn('标注 4')).toBeNull()
    view.unmount()

    const marks = Array.from({ length: MAX_ANNOTATIONS }, (_, i) =>
      mk(`m-${i}`, i + 1, 'point', [pt(0.1, 0.1)]),
    )
    await renderWithProviders(<Editor initial={marks} />)
    ptr(loadImage(), 400, 600)
    expect(await screen.findByText(TOO_MANY_ANNOTATIONS)).toBeVisible()
    expect(qbtn(`标注 ${MAX_ANNOTATIONS + 1}`)).toBeNull()
  })

  it('拖拽移动/缩放、撤销重做、上下文条引用/单删/清空与禁用/图裂保护', async () => {
    const user = userEvent.setup()
    const [changed, insert] = [vi.fn(), vi.fn()]
    const v1 = await renderWithProviders(
      <Editor initial={[rect, boot]} onChange={changed} onRef={insert} />,
    )
    const canvas = loadImage()
    const mark = btn('标注 1')
    ptr(mark, 300, 300, canvas, [340, 380])
    const afterMove = changed.mock.lastCall?.[0] as ImageAnnotation[]
    const handle = mark.querySelector('[data-handle="2"]')
    if (!handle) throw new Error('missing handle')
    ptr(handle, 480, 720, canvas, [560, 760])
    fireEvent.keyDown(canvas, { key: 'z', metaKey: true })
    expect(changed).toHaveBeenLastCalledWith(afterMove)

    await user.click(btn('引用选中标注'))
    expect(insert).toHaveBeenCalledWith('jacket')
    await user.click(btn('删除此标注'))
    expect(qbtn('标注 1')).toBeNull()
    fireEvent.keyDown(canvas, { key: 'z', ctrlKey: true })
    expect(btn('标注 1')).toBeInTheDocument()
    await user.click(btn('清空标注'))
    expect(qbtn('标注 2')).toBeNull()
    await user.click(btn('撤销标注'))
    expect(btn('标注 2')).toBeInTheDocument()
    await user.click(btn('重做标注'))
    expect(qbtn('标注 2')).toBeNull()
    v1.unmount()

    await renderWithProviders(<Editor initial={[rect]} disabled />)
    const locked = loadImage()
    expect(btn('矩形标注')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.keyDown(btn('标注 1'), { key: 'Enter' })
    fireEvent.keyDown(locked, { key: 'Delete' })
    expect(btn('标注 1')).toBeInTheDocument()
    fireEvent.error(screen.getByRole('img', { name: '当前编辑帧' }))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '图片标注画布' })).toBeNull()
  })
})
