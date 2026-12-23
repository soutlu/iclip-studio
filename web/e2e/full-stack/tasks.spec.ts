import { expect, test, type Browser } from '@playwright/test'
import { login } from '../login'
import {
  deliverVideo,
  deliveryOf,
  expectStage,
  feedbackOf,
  openScope,
  panelOf,
  playButtonOf,
  rowOf,
  stepsOf,
} from '../tasks'

const STYLE_NO = 'DEMO24001W'
const COLOR = 'Wine Red'
const FEEDBACK = '片头节奏偏慢，鞋的特写再靠前一点。'

/** 用自己的浏览器会话登录一个账号并打开需求单页；账号由 server/tests/helpers/full_stack.py 放好。 */
const openTasksAs = async (browser: Browser, username: 'requester' | 'producer') => {
  const page = await (await browser.newContext()).newPage()
  await page.goto('/')
  await login(page, username, 'password-123')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  return page
}

test('需求单全链路：下单、认领、交付、提修改意见、再交付、验收，刷新后都还在', async ({
  browser,
}) => {
  test.setTimeout(60_000)
  const requester = await openTasksAs(browser, 'requester')
  const producer = await openTasksAs(browser, 'producer')

  const number = await test.step('下单人提交需求', async () => {
    await requester.getByRole('button', { name: '新建需求' }).click()
    const editor = requester.getByRole('dialog', { name: '新建需求' })
    await editor.getByRole('textbox', { name: '款号' }).fill(STYLE_NO)
    await editor.getByRole('textbox', { name: '款号' }).press('Enter')
    // 这套环境没有配置商品图，读不到颜色，自己填
    await editor.getByRole('textbox', { name: '颜色' }).fill(COLOR)
    await editor.getByRole('textbox', { name: '颜色' }).press('Enter')
    await expect(editor.getByRole('checkbox', { name: COLOR })).toBeChecked()
    await editor
      .getByRole('radiogroup', { name: '业务线' })
      .getByRole('radio', { name: 'MKT' })
      .click()
    await editor.getByRole('textbox', { name: '需求描述' }).fill('展示鞋面质感与上脚效果')
    await editor.getByRole('button', { name: '自选日期' }).click()
    const calendar = requester.getByRole('dialog', { name: '自选日期' })
    await calendar.getByRole('button', { name: '下个月' }).click()
    await calendar.getByRole('button', { name: /月15日$/ }).click()
    await editor.getByRole('button', { name: '提交需求' }).click()
    await expect(editor).toBeHidden()

    const row = requester
      .getByRole('list', { name: '需求单' })
      .getByRole('button', { name: new RegExp(`^#\\d+ .*${STYLE_NO}.* 待认领$`) })
    await expect(row).toBeVisible()
    const found = /^#(\d+) /.exec((await row.getAttribute('aria-label')) ?? '')?.[1]
    if (found === undefined) throw new Error('新提交的需求单没有编号')
    return found
  })

  await test.step('制作人认领并交付第 1 版', async () => {
    await producer.reload()
    await openScope(producer, '待认领')
    await rowOf(producer, number).click()
    await expect(stepsOf(producer)).toContainText('提交')
    await expect(panelOf(producer)).toContainText(COLOR)
    await panelOf(producer).getByRole('button', { name: '认领需求' }).click()
    await expectStage(producer, number, '已认领')
    await deliverVideo(producer, 1)
    await expectStage(producer, number, '待验收')
  })

  await test.step('下单人看到第 1 版，提修改意见', async () => {
    await requester.reload()
    await expectStage(requester, number, '待验收')
    await rowOf(requester, number).click()
    await expect(playButtonOf(requester, 1)).toBeVisible()
    await panelOf(requester).getByRole('button', { name: '提修改意见' }).click()
    const dialog = requester.getByRole('dialog', { name: '提修改意见' })
    await dialog.getByRole('textbox', { name: '修改意见' }).fill(FEEDBACK)
    await dialog.getByRole('button', { name: '提交意见' }).click()
    await expect(dialog).toBeHidden()
    await expectStage(requester, number, '待修改')
  })

  await test.step('制作人看到意见，交付第 2 版', async () => {
    await producer.reload()
    await expectStage(producer, number, '待修改')
    await expect(feedbackOf(producer, 1)).toContainText(FEEDBACK)
    await deliverVideo(producer, 2)
    await expectStage(producer, number, '待验收')
  })

  await test.step('下单人验收，刷新后仍是已验收、两版都在', async () => {
    await requester.reload()
    await expectStage(requester, number, '待验收')
    await panelOf(requester).getByRole('button', { name: '验收通过' }).click()
    await requester
      .getByRole('dialog', { name: '验收通过？' })
      .getByRole('button', { name: '确认验收' })
      .click()
    await expectStage(requester, number, '已验收')

    await requester.reload()
    await expectStage(requester, number, '已验收')
    await expect(deliveryOf(requester).getByRole('radio')).toHaveCount(2)
    await expect(playButtonOf(requester, 2)).toBeVisible()
    await expect(feedbackOf(requester, 1)).toContainText(FEEDBACK)
  })
})
