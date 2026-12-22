import { screen, within } from '@testing-library/react'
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
})
