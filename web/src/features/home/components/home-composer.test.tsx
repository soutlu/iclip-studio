import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import apparelImage from '@/testing/mocks/assets/apparel.webp'
import backpackImage from '@/testing/mocks/assets/backpack.webp'
import loafersImage from '@/testing/mocks/assets/loafers.webp'
import { MOCK_FAILING_STYLE_NO } from '@/testing/mocks/catalog-images'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { HomeComposer } from './home-composer'

type User = ReturnType<typeof userEvent.setup>

const editor = () => screen.getByRole('textbox', { name: '输入消息' })
const picker = () => screen.findByRole('dialog', { name: '添加图片' })
const tile = (name: string) => screen.getByRole('button', { name })
const chip = (name: string) => within(editor()).queryByText(name)
const uploading = () => within(editor()).queryByRole('progressbar', { name: '上传中' })

const setup = async () => {
  const user = userEvent.setup()
  await renderWithProviders(<HomeComposer attachmentsEnabled />)
  return user
}

const search = async (user: User, styleNo: string) => {
  const input = screen.getByRole('textbox', { name: '款号' })
  await user.clear(input)
  await user.type(input, `${styleNo}{Enter}`)
}

const holdImports = () => {
  let release = () => {}
  const held = new Promise<void>((resolve) => void (release = resolve))
  server.use(
    http.post(
      /\/api\/catalog-images:import$/,
      async () => {
        await held
        return undefined
      },
      { once: true },
    ),
  )
  return () => release()
}

describe('首页输入框按款号选商品图', () => {
  it('点图插入上传中的 chip，转存完成后打 ✓；再点格子删掉 chip，✓ 跟着消失', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: '添加附件' }))
    await picker()
    await search(user, ' DEMO-01 ')

    await screen.findByRole('group', { name: '商品图' })
    expect(screen.queryByRole('radiogroup', { name: '颜色' })).not.toBeInTheDocument()
    for (const name of ['DEMO-01-1', 'DEMO-01-2', 'DEMO-01-3', 'DEMO-01-4']) {
      expect(tile(name)).toHaveAttribute('aria-pressed', 'false')
    }

    const release = holdImports()
    await user.click(tile('DEMO-01-2'))
    expect(chip('DEMO-01-2')).toBeInTheDocument()
    expect(uploading()).toBeInTheDocument()
    expect(tile('DEMO-01-2')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('textbox', { name: '款号' })).toHaveFocus()

    release()
    await waitFor(() => expect(uploading()).not.toBeInTheDocument())
    expect(chip('DEMO-01-2')).toBeInTheDocument()

    await user.click(tile('DEMO-01-2'))
    expect(chip('DEMO-01-2')).not.toBeInTheDocument()
    expect(tile('DEMO-01-2')).toHaveAttribute('aria-pressed', 'false')
    expect(await picker()).toBeInTheDocument()
  })

  it('在输入框里删掉 chip，重新打开弹层时 ✓ 已消失，款号与结果都还在', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: '添加附件' }))
    await picker()
    await search(user, 'DEMO-01')
    await user.click(await screen.findByRole('button', { name: 'DEMO-01-1' }))
    await waitFor(() => expect(uploading()).not.toBeInTheDocument())

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: '添加附件' })).toHaveFocus()

    editor().focus()
    fireEvent.keyDown(editor(), { key: 'ArrowLeft', keyCode: 37 })
    await user.keyboard('{Backspace}')
    await waitFor(() => expect(chip('DEMO-01-1')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: '添加附件' }))
    await picker()
    expect(screen.getByRole('textbox', { name: '款号' })).toHaveValue('DEMO-01')
    expect(tile('DEMO-01-1')).toHaveAttribute('aria-pressed', 'false')
  })

  it('款号为空不查；查不到给出提示；读取失败可重试', async () => {
    const reads: string[] = []
    server.events.on('request:start', ({ request }) => {
      const url = new URL(request.url)
      if (url.pathname === '/api/catalog-images') reads.push(url.searchParams.get('styleNo') ?? '')
    })
    const user = await setup()
    await user.click(screen.getByRole('button', { name: '添加附件' }))
    await picker()

    await search(user, '   ')
    expect(reads).toEqual([])

    await search(user, 'NONE-1')
    expect(await screen.findByText('暂无该款号的商品图')).toBeInTheDocument()

    await search(user, MOCK_FAILING_STYLE_NO)
    expect(await screen.findByRole('alert')).toHaveTextContent('商品图读取失败')
    server.use(
      http.get(
        '*/api/catalog-images',
        () =>
          HttpResponse.json({
            images: [{ colorName: 'BLACK', path: '/catalog-images/x.webp', url: '/x.webp' }],
          }),
        { once: true },
      ),
    )
    await user.click(screen.getByRole('button', { name: '重试' }))
    const retried = await screen.findByRole('button', { name: `${MOCK_FAILING_STYLE_NO}-1` })
    expect(retried).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(reads).toEqual(['NONE-1', MOCK_FAILING_STYLE_NO, MOCK_FAILING_STYLE_NO])
  })

  it('结果有两种及以上颜色时按颜色单选，序号按整个结果里的位置算', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: '添加附件' }))
    await picker()
    await search(user, 'DEMO-02')

    const colors = await screen.findByRole('radiogroup', { name: '颜色' })
    const names = within(colors)
      .getAllByRole('radio')
      .map((radio) => radio.getAttribute('aria-label'))
    expect(names).toEqual(['Black', 'Khaki', 'Navy'])
    expect(within(colors).getByRole('radio', { name: 'Black' })).toBeChecked()
    const shown = () =>
      within(screen.getByRole('group', { name: '商品图' }))
        .getAllByRole('button')
        .map((button) => button.getAttribute('aria-label'))
    expect(shown()).toEqual(['DEMO-02-1', 'DEMO-02-2'])

    await user.click(within(colors).getByRole('radio', { name: 'Khaki' }))
    expect(within(colors).getByRole('radio', { name: 'Khaki' })).toBeChecked()
    expect(shown()).toEqual(['DEMO-02-3'])
  })

  it('每个颜色的色卡显示该颜色的第一张图', async () => {
    const user = await setup()
    await user.click(screen.getByRole('button', { name: '添加附件' }))
    await picker()
    await search(user, 'DEMO-02')

    const colors = await screen.findByRole('radiogroup', { name: '颜色' })
    const swatch = (name: string) =>
      within(within(colors).getByRole('radio', { name })).getByRole('presentation')
    expect(swatch('Black')).toHaveAttribute('src', apparelImage)
    expect(swatch('Khaki')).toHaveAttribute('src', backpackImage)
    expect(swatch('Navy')).toHaveAttribute('src', loafersImage)
  })
})
