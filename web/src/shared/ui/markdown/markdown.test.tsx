import { fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderWithTooltip } from '@/testing/render'
import { Markdown } from './markdown'

const IMG = 'https://img.test'
const VID = 'https://vid.test'

describe('Markdown', () => {
  it('代码块可复制', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    renderWithTooltip(<Markdown text={'```json\n{"shots":3}\n```'} />)
    expect(screen.getByText('json')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '复制代码' }))
    expect(writeText).toHaveBeenCalledWith('{"shots":3}\n')
  })

  it('图片/裸图片地址缩略图放大进灯箱，链接与非图片保留链接，加载失败退回链接', async () => {
    const user = userEvent.setup()
    renderWithTooltip(
      <Markdown
        text={[
          `![商品主图](${IMG}/a.png)`,
          `[![参考](${IMG}/b.png)](https://e.test/b)`,
          `主图 ${IMG}/c.JPG 与 <${IMG}/d.webp?x=1#top>`,
          `[看图](${IMG}/e.jpg) 与 https://e.test/r.pdf`,
          `${IMG}/missing.png`,
          `| 角色 | 素材 |\n| :--- | :--- |\n| 猫 | ${IMG}/1.jpg ；另见 ${IMG}/2.png |`,
        ].join('\n\n')}
      />,
    )

    await user.click(screen.getByRole('button', { name: '放大图片：商品主图' }))
    expect(
      within(screen.getByRole('dialog', { name: '商品主图' })).getByRole('img'),
    ).toHaveAttribute('src', `${IMG}/a.png`)
    await user.keyboard('{Escape}')

    expect(screen.getByRole('link', { name: '参考' })).toHaveAttribute('href', 'https://e.test/b')
    expect(screen.getByRole('link', { name: '看图' })).toHaveAttribute('href', `${IMG}/e.jpg`)
    expect(screen.getByRole('link', { name: 'https://e.test/r.pdf' })).toBeInTheDocument()

    const bare = screen.getAllByRole('button', { name: '放大图片' })
    expect(bare.map((b) => within(b).getByRole('presentation').getAttribute('src'))).toEqual([
      `${IMG}/c.JPG`,
      `${IMG}/d.webp?x=1#top`,
      `${IMG}/missing.png`,
      `${IMG}/1.jpg`,
      `${IMG}/2.png`,
    ])
    expect(screen.getAllByRole('cell')[1]).toHaveTextContent('；另见')

    await user.click(bare[0] as HTMLElement)
    expect(within(screen.getByRole('dialog', { name: '图片' })).getByRole('img')).toHaveAttribute(
      'src',
      `${IMG}/c.JPG`,
    )
    await user.keyboard('{Escape}')

    fireEvent.error(within(bare[2] as HTMLElement).getByRole('presentation'))
    expect(screen.getByRole('link', { name: `${IMG}/missing.png` })).toBeInTheDocument()
  })

  it('正文视频（src 与 source）使用共享播放器并可放大进灯箱', async () => {
    const user = userEvent.setup()
    renderWithTooltip(
      <Markdown
        text={`<video src="${VID}/a.mp4" controls muted></video>\n\n<video><source src="${VID}/b.mp4" type="video/mp4"></video>\n`}
      />,
    )
    const [inline, fromSource] = screen.getAllByLabelText<HTMLVideoElement>('视频', {
      selector: 'video',
    })
    expect(inline).toHaveAttribute('src', `${VID}/a.mp4`)
    expect(inline?.controls).toBe(false)
    expect(inline?.muted).toBe(false)
    expect(fromSource).toHaveAttribute('src', `${VID}/b.mp4`)

    await user.click(screen.getAllByRole('button', { name: '放大' })[0] as HTMLElement)
    expect(
      within(screen.getByRole('dialog', { name: '视频' })).getByLabelText('视频', {
        selector: 'video',
      }),
    ).toHaveAttribute('src', `${VID}/a.mp4`)
  })
})
