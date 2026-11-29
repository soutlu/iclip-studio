import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useFileDropTarget, useWindowFileDrop } from './file-drop'

function DropPage(p: {
  blocked?: boolean
  onDirectory?: (f: File[]) => void
  onFallbackFiles?: (f: File[]) => void
  onFiles?: (f: File[]) => void
}) {
  const zone = useFileDropTarget({
    blocked: p.blocked ?? false,
    onDirectory: p.onDirectory ?? (() => {}),
    onFiles: p.onFiles ?? (() => {}),
  })
  const composerRef = useRef<HTMLDivElement>(null)
  const fallbackOver = useWindowFileDrop({
    enabled: true,
    onFiles: p.onFallbackFiles ?? (() => {}),
    ownRef: composerRef,
  })
  return (
    <>
      <div aria-label="拖放区" role="group" {...zone.dragHandlers}>
        <button type="button">已有素材</button>
        {zone.dragOver ? <p>松开添加素材</p> : null}
      </div>
      <div aria-label="聊天框" ref={composerRef} role="group" />
      {fallbackOver ? <p data-testid="composer-drop-overlay">松开鼠标添加附件</p> : null}
    </>
  )
}

const image = new File(['png'], '商品.png', { type: 'image/png' })
const dir = new File([], '素材夹')
const drag = (entries: { file: File; directory?: boolean }[] = [{ file: image }]) => ({
  dropEffect: '',
  files: entries.map((e) => e.file),
  items: entries.map((e) => ({
    kind: 'file',
    webkitGetAsEntry: () => ({ isDirectory: e.directory === true }),
  })),
  types: ['Files'],
})
const zone = () => screen.getByRole('group', { name: '拖放区' })
const hint = () => screen.queryByText('松开添加素材')
const overlay = () => screen.queryByTestId('composer-drop-overlay')

describe('useFileDropTarget 与 useWindowFileDrop', () => {
  it('局部拖放：子元素进出不闪、标 copy 交付文件、含目录走 onDirectory；锁定拒收且别处由 window 兜底', () => {
    const [onFiles, onDirectory, onFallback] = [vi.fn(), vi.fn(), vi.fn()]
    const { rerender } = render(
      <DropPage onDirectory={onDirectory} onFallbackFiles={onFallback} onFiles={onFiles} />,
    )
    const child = screen.getByRole('button', { name: '已有素材' })

    fireEvent.dragEnter(zone(), { dataTransfer: drag() })
    fireEvent.dragEnter(child, { dataTransfer: drag() })
    fireEvent.dragLeave(zone(), { dataTransfer: drag() })
    expect(hint()).toBeInTheDocument()
    const dt = drag()
    fireEvent.dragOver(child, { dataTransfer: dt })
    expect([dt.dropEffect, overlay()]).toEqual(['copy', null])
    fireEvent.dragLeave(child, { dataTransfer: drag() })
    expect(hint()).not.toBeInTheDocument()

    fireEvent.drop(zone(), { dataTransfer: drag() })
    expect(onFiles).toHaveBeenCalledWith([image])
    expect(onFallback).not.toHaveBeenCalled()

    onFiles.mockClear()
    fireEvent.drop(zone(), {
      dataTransfer: drag([{ file: image }, { directory: true, file: dir }]),
    })
    expect(onDirectory).toHaveBeenCalledExactlyOnceWith([image])
    expect(onFiles).not.toHaveBeenCalled()

    rerender(<DropPage blocked onFallbackFiles={onFallback} onFiles={onFiles} />)
    const textOver = createEvent.dragOver(zone(), {
      dataTransfer: { dropEffect: '', types: ['text/plain'] },
    })
    fireEvent(zone(), textOver)
    expect(textOver.defaultPrevented).toBe(false)

    const blockedDt = drag()
    fireEvent.dragOver(zone(), { dataTransfer: blockedDt })
    expect(blockedDt.dropEffect).toBe('none')
    const drop = createEvent.drop(zone(), { dataTransfer: drag() })
    fireEvent(zone(), drop)
    expect([drop.defaultPrevented, onFiles.mock.calls.length]).toEqual([true, 0])

    fireEvent.dragEnter(document.body, { dataTransfer: drag() })
    expect(overlay()).toBeInTheDocument()
    fireEvent.drop(document.body, {
      dataTransfer: drag([{ file: image }, { directory: true, file: dir }]),
    })
    expect(onFallback).toHaveBeenCalledWith([image])
    expect(overlay()).not.toBeInTheDocument()
  })
})
