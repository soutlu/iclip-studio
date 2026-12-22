import { fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Toaster, toast } from '@/shared/ui/toast'
import { renderWithProviders } from '@/testing/render'
import { MAX_ANNOTATIONS } from '../generation-limits'
import { AnnotationCanvas } from './annotation-canvas'
import { TOO_MANY_ANNOTATIONS } from './image-edit-draft'
import type { ImageAnnotation } from './image-edit-types'

const mark = (number: number): ImageAnnotation => ({
  id: `m-${number}`,
  number,
  kind: 'point',
  points: [{ x: 0.1, y: 0.1 }],
})

function Editor({ initial, disabled = false }: { initial: ImageAnnotation[]; disabled?: boolean }) {
  const [list, setList] = useState(initial)
  const [selected, setSelected] = useState<string | null>(null)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  return (
    <>
      <AnnotationCanvas
        annotations={list}
        disabled={disabled}
        onChange={setList}
        onSelect={setSelected}
        selectedId={selected}
        toolbarHost={host}
        url="/frame.png"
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
  })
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
  it('达到上限时提示、不再添加；禁用时不能选中和删除；图片加载失败时收起画布', async () => {
    const marks = Array.from({ length: MAX_ANNOTATIONS }, (_, i) => mark(i + 1))
    const full = await renderWithProviders(<Editor initial={marks} />)
    const canvas = loadImage()
    fireEvent.pointerDown(canvas, { clientX: 400, clientY: 600, button: 0 })
    fireEvent.pointerUp(canvas, { clientX: 400, clientY: 600 })
    expect(await screen.findByText(TOO_MANY_ANNOTATIONS)).toBeVisible()
    expect(screen.queryByRole('button', { name: `标注 ${MAX_ANNOTATIONS + 1}` })).toBeNull()
    full.unmount()

    await renderWithProviders(<Editor disabled initial={[mark(1)]} />)
    const locked = loadImage()
    const first = screen.getByRole('button', { name: '标注 1' })
    expect(screen.getByRole('button', { name: '矩形标注' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    fireEvent.keyDown(first, { key: 'Enter' })
    fireEvent.keyDown(locked, { key: 'Delete' })
    expect(first).toHaveAttribute('aria-pressed', 'false')

    fireEvent.error(screen.getByRole('img', { name: '当前编辑帧' }))
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '图片标注画布' })).toBeNull()
  })
})
