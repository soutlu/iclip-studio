import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderWithTooltip } from '@/testing/render'
import { type LightboxGallery, MediaLightbox } from './media-lightbox'

const IMG = 'https://images.example.test'

const GALLERY: LightboxGallery = {
  images: [1, 2, 3].map((at) => ({ name: `A1001 的商品图 ${at}`, url: `${IMG}/${at}.png` })),
  kind: 'gallery',
  name: 'A1001',
  start: 1,
}

const shownImage = () =>
  within(screen.getByRole('group', { name: 'A1001 的图片' })).getByRole('img', {
    name: /^A1001 的商品图/,
  })

describe('MediaLightbox', () => {
  it('单张图片：按名字打开，没有前后切换，点关闭或按 Esc 关闭', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithTooltip(
      <MediaLightbox
        media={{ kind: 'image', name: '商品主图', url: `${IMG}/a.png` }}
        onClose={onClose}
      />,
    )

    const dialog = screen.getByRole('dialog', { name: '商品主图' })
    expect(within(dialog).getByRole('img', { name: '商品主图' })).toHaveAttribute(
      'src',
      `${IMG}/a.png`,
    )
    expect(within(dialog).queryByRole('button', { name: '下一张' })).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('一组图片：从给定那张开始，前后按钮、方向键与缩略图切换，首尾相接', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    renderWithTooltip(<MediaLightbox media={GALLERY} onClose={onClose} />)

    const dialog = screen.getByRole('dialog', { name: 'A1001' })
    expect(dialog).toHaveTextContent('A1001 · 2 / 3')
    expect(shownImage()).toHaveAttribute('src', `${IMG}/2.png`)
    expect(within(dialog).getByRole('button', { name: '第 2 张' })).toHaveAttribute(
      'aria-current',
      'true',
    )

    await user.click(within(dialog).getByRole('button', { name: '下一张' }))
    expect(dialog).toHaveTextContent('A1001 · 3 / 3')
    await user.keyboard('{ArrowRight}')
    expect(dialog).toHaveTextContent('A1001 · 1 / 3')
    expect(shownImage()).toHaveAttribute('src', `${IMG}/1.png`)
    await user.keyboard('{ArrowLeft}')
    expect(dialog).toHaveTextContent('A1001 · 3 / 3')
    await user.click(within(dialog).getByRole('button', { name: '上一张' }))
    expect(dialog).toHaveTextContent('A1001 · 2 / 3')

    await user.click(within(dialog).getByRole('button', { name: '第 1 张' }))
    expect(shownImage()).toHaveAttribute('src', `${IMG}/1.png`)
    expect(within(dialog).getByRole('button', { name: '第 1 张' })).toHaveAttribute(
      'aria-current',
      'true',
    )

    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('一组图片：在大图上左右滑动翻页，轻微位移不算', () => {
    renderWithTooltip(<MediaLightbox media={GALLERY} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: 'A1001' })
    // 每次换图后大图是新的元素，滑动前重新取
    const swipe = (from: number, to: number) => {
      fireEvent.touchStart(shownImage(), { touches: [{ clientX: from }] })
      fireEvent.touchEnd(shownImage(), { changedTouches: [{ clientX: to }] })
    }

    swipe(200, 100)
    expect(dialog).toHaveTextContent('A1001 · 3 / 3')
    swipe(100, 200)
    expect(dialog).toHaveTextContent('A1001 · 2 / 3')
    swipe(200, 180)
    expect(dialog).toHaveTextContent('A1001 · 2 / 3')
  })
})
