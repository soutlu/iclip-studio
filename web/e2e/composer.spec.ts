/// <reference lib="dom" />

import { expect, test, type JSHandle, type Locator, type Page } from '@playwright/test'
import { canvasPng, pauseMockResponses, releaseMockResponses } from './helpers'
import { login } from './login'

const pngFile = async (page: Page, name: string) => {
  const bytes = Array.from(await canvasPng(page, { fill: '#dfe8dd' }))
  return page.evaluateHandle(
    ({ bytes, name }) => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }))
      return transfer
    },
    { bytes, name },
  )
}

const paste = (editor: Locator, transfer: JSHandle<DataTransfer>) =>
  editor.evaluate(
    (element, clipboardData) =>
      element.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
      ),
    transfer,
  )

test('输入框：换行、粘贴图片、撤销重做、上传途中删掉、把图拖到文字前面、点开看大图，发出后还能撤销找回', async ({
  page,
}) => {
  await page.goto('/')
  await login(page)
  const editor = page.getByLabel('输入消息')
  const send = page.getByRole('button', { name: '发送', exact: true })
  const lines = editor.locator('p')
  await expect(send).toBeDisabled()

  await editor.click()
  await page.keyboard.type('第一行')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('第二行')
  await expect(lines).toHaveText(['第一行', '第二行'])

  await paste(editor, await pngFile(page, '截图.png'))
  const pastedPill = editor.getByText('截图.png', { exact: true })
  await expect(pastedPill).toBeVisible()
  await expect(send).toBeEnabled()

  await page.keyboard.press('ControlOrMeta+z')
  await expect(pastedPill).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+y')
  await expect(pastedPill).toBeVisible()
  await page.keyboard.press('Backspace')
  await expect(pastedPill).toHaveCount(0)

  // 上传途中删掉的附件，传完也不会再冒出来
  await pauseMockResponses(page, '/uploads/sign')
  await paste(editor, await pngFile(page, '传到一半.png'))
  const halfway = editor.getByText('传到一半.png', { exact: true })
  await expect(halfway).toBeVisible()
  await expect(send).toBeDisabled()
  await page.keyboard.press('Backspace')
  await expect(halfway).toHaveCount(0)
  await expect(send).toBeEnabled()
  const signed = page.waitForResponse((response) => response.url().endsWith('/uploads/sign'))
  await releaseMockResponses(page, '/uploads/sign')
  await signed
  await expect(lines).toHaveText(['第一行', '第二行'])

  // 松手的位置在第一行开头，图就插在那里
  const dropped = await pngFile(page, '拖入.png')
  await editor.dispatchEvent('dragenter', { dataTransfer: dropped })
  await expect(page.getByTestId('composer-drop-overlay')).toBeVisible()
  const start = await lines.first().evaluate((line) => {
    const range = document.createRange()
    range.selectNodeContents(line)
    const { left, top, height } = range.getBoundingClientRect()
    return { clientX: left + 1, clientY: top + height / 2 }
  })
  await editor.dispatchEvent('drop', { dataTransfer: dropped, ...start })
  await expect(page.getByTestId('composer-drop-overlay')).toBeHidden()
  const droppedPill = editor.getByText('拖入.png', { exact: true })
  await expect(lines.first()).toHaveText(/拖入\.png.*第一行/)

  await droppedPill.click()
  const lightbox = page.getByRole('dialog', { name: '拖入.png' })
  await expect(lightbox).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(lightbox).toBeHidden()
  await expect(editor).toBeFocused()

  await expect(send).toBeEnabled()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/c\//)
  await expect(page.getByText('第二行')).toBeVisible({ timeout: 15_000 })

  await editor.click()
  await page.keyboard.type('发早了')
  await page.keyboard.press('Enter')
  await expect(editor).toHaveText('')
  await page.keyboard.press('ControlOrMeta+z')
  await expect(editor).toHaveText('发早了')
})
