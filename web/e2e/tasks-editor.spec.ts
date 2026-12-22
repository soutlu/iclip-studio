import { expect, test } from '@playwright/test'
import { login } from './login'
import { rowOf, panelOf } from './tasks'

test('新建需求：一次加入多款，拖入参考视频；关闭自动存成草稿，再打开内容都在，也可以不保留', async ({
  page,
}) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  const drafts = page.getByRole('button', { name: /^草稿箱/ })
  await expect(drafts).toContainText(/\d/)
  const before = Number((await drafts.innerText()).replace(/\D/g, ''))
  const editor = page.getByRole('dialog', { name: '新建需求' })
  const styles = editor.getByRole('group', { name: '商品' })
  const references = editor.getByRole('list', { name: '参考视频' })

  await test.step('选两款，其中一款点最近用过的', async () => {
    await page.getByRole('button', { name: '新建需求' }).click()
    await editor.getByRole('textbox', { name: '款号' }).fill('DEMO-01')
    await editor.getByRole('textbox', { name: '款号' }).press('Enter')
    // 单色款直接选上那个颜色
    await expect(styles.getByRole('button', { name: 'DEMO-01 BLACK' })).toBeVisible()
    await editor.getByRole('button', { name: '再加一款' }).click()
    await editor
      .getByRole('group', { name: '最近用过' })
      .getByRole('button', { name: 'SDLS26012W' })
      .click()
    await editor
      .getByRole('group', { name: 'SDLS26012W 的颜色，可多选' })
      .getByRole('checkbox', { name: 'OLIVE' })
      .click()
  })

  await test.step('描述里粘贴链接、整个窗口拖入视频，都成为参考视频', async () => {
    const description = editor.getByRole('textbox', { name: '需求描述' })
    await description.evaluate((box) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text', 'https://www.tiktok.com/@a/video/99')
      box.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
      )
    })
    await expect(references.getByRole('group', { name: '参考视频 1：TikTok' })).toBeVisible()
    await expect(description).toHaveValue('')
    const dataTransfer = await page.evaluateHandle(() => {
      const transfer = new DataTransfer()
      transfer.items.add(new File(['clip'], '通勤.mp4', { type: 'video/mp4' }))
      return transfer
    })
    await styles.dispatchEvent('drop', { dataTransfer })
    await expect(references.getByRole('button', { name: '播放参考视频 2' })).toBeVisible()
  })

  await test.step('按 Esc 关闭，自动存进草稿箱，再打开都在', async () => {
    await page.keyboard.press('Escape')
    await expect(editor).toBeHidden()
    await expect(page.getByText('已保存草稿')).toBeVisible()
    await expect(drafts).toContainText(String(before + 1))
    await drafts.click()
    // 新存的在最上面
    const row = page.getByRole('list', { name: '需求单' }).getByRole('listitem').first()
    await expect(row).toContainText('DEMO-01')
    const name = await row.getByRole('button', { name: /^#\d+ 草稿$/ }).getAttribute('aria-label')
    const number = /\d+/.exec(name ?? '')?.[0] ?? ''
    await rowOf(page, number).click()
    await panelOf(page).getByRole('button', { name: '编辑' }).click()
    const saved = page.getByRole('dialog', { name: `编辑草稿 #${number}` })
    await saved
      .getByRole('group', { name: '商品' })
      .getByRole('button', { name: 'SDLS26012W OLIVE' })
      .click()
    await expect(
      saved
        .getByRole('group', { name: 'SDLS26012W 的颜色，可多选' })
        .getByRole('checkbox', { checked: true }),
    ).toHaveCount(1)
    await expect(saved.getByRole('list', { name: '参考视频' }).getByRole('listitem')).toHaveCount(3)
    // 没再改过，直接关掉
    await saved.getByRole('button', { name: '关闭' }).click()
    await expect(saved).toBeHidden()
  })

  await test.step('关闭时点「不保留」，草稿箱不多出一张', async () => {
    await page.getByRole('button', { name: '新建需求' }).click()
    await editor.getByRole('textbox', { name: '款号' }).fill('DEMO-01')
    await editor.getByRole('textbox', { name: '款号' }).press('Enter')
    await expect(styles).toBeVisible()
    await editor.getByRole('button', { name: '关闭' }).click()
    await expect(drafts).toContainText(String(before + 2))
    // 上一条提示可能还在，新的排在最前
    await page.getByRole('button', { name: '不保留' }).first().click()
    await expect(page.getByText('已删除草稿')).toBeVisible()
    await expect(drafts).toContainText(String(before + 1))
  })
})
