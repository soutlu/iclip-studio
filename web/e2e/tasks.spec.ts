import { expect, test, type Page } from '@playwright/test'
import { login } from './login'

const STYLE_NO = 'SDLS26012W'
const DELIVERY_URL = 'https://drive.example.com/e2e-delivery'

const detailOf = (page: Page) => page.getByRole('region', { name: '需求详情' })

/** 状态写在编号后面，同一行。 */
const statusOf = (page: Page, number: string) =>
  detailOf(page).getByText(`#${number}`, { exact: true }).locator('..')

const producerOf = (page: Page) =>
  detailOf(page).getByRole('term').filter({ hasText: '制作人' }).locator('..')

/** 处理记录逐条的文字以头像里的字开头，后面是人、动作和日期。 */
const eventsOf = (page: Page) =>
  detailOf(page).getByRole('list', { name: '处理记录' }).getByRole('listitem')

const rowOf = (page: Page, number: string) =>
  page
    .getByRole('list', { name: '需求单' })
    .getByRole('button', { name: new RegExp(`^#${number} `) })

const openScope = async (page: Page, scope: string) => {
  await page
    .getByRole('tablist', { name: '需求单范围' })
    .getByRole('tab', { name: new RegExp(`^${scope}`) })
    .click()
  await expect(page.getByRole('tab', { name: new RegExp(`^${scope}`) })).toHaveAttribute(
    'aria-selected',
    'true',
  )
}

/** 走界面退出再登录另一个账号；桩数据在页面内存里，不整页刷新就还在。 */
const switchAccount = async (page: Page, username: 'tester' | 'governor') => {
  await page.getByRole('button', { name: '用户菜单' }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await login(page, username)
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
}

test('需求单主流程：提交、认领、放弃认领、再认领、交付，下单人看到交付结果', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)

  const number = await test.step('测试用户新建并提交需求', async () => {
    await page.getByRole('button', { name: '新建需求' }).click()
    const editor = page.getByRole('dialog', { name: '新建需求单' })
    // 款号在胶囊里输入，回车确认
    await editor.getByRole('textbox', { name: '第 1 款商品的款号' }).fill(STYLE_NO)
    await editor.getByRole('textbox', { name: '第 1 款商品的款号' }).press('Enter')
    await expect(
      editor.getByRole('button', { name: new RegExp(`^${STYLE_NO}，第 1 款商品`) }),
    ).toHaveAttribute('aria-current', 'true')
    await expect(editor.getByText('DREAM PAIRS · Dream Pairs Comfort')).toBeVisible()
    await editor
      .getByRole('radiogroup', { name: '第 1 款商品的颜色' })
      .getByRole('radio', { name: 'Beige' })
      .click()

    const add = editor.getByRole('button', { name: '添加第 1 款商品的产品图' })
    const addBox = await add.boundingBox()
    await add.click()
    const picker = page.getByRole('dialog', { name: '添加第 1 款商品的产品图' })
    await expect(picker.getByRole('textbox', { name: '款号' })).toHaveValue(STYLE_NO)
    // 弹层贴着「+」：左边对齐，在它正下方或正上方（等打开动画结束再量）
    await picker.evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((each) => each.finished)),
    )
    const pickerBox = await picker.boundingBox()
    expect(addBox).not.toBeNull()
    expect(pickerBox).not.toBeNull()
    if (addBox !== null && pickerBox !== null) {
      expect(Math.abs(pickerBox.x - addBox.x)).toBeLessThan(2)
      const below = pickerBox.y >= addBox.y + addBox.height - 1
      const above = pickerBox.y + pickerBox.height <= addBox.y + 1
      expect(below || above).toBe(true)
    }
    await picker.getByRole('button', { name: `${STYLE_NO}-1` }).click()
    const images = editor.getByRole('group', { name: '第 1 款商品的产品图' })
    await expect(images.getByRole('button', { name: '查看第 1 款商品的产品图 1' })).toBeVisible()
    // 第一张进来后「+」挪到了右侧，弹层还开着，可以接着选
    await picker.getByRole('button', { name: `${STYLE_NO}-2` }).click()
    await expect(images.getByRole('button', { name: '查看第 1 款商品的产品图 2' })).toBeVisible()
    await expect(picker.getByRole('button', { name: `${STYLE_NO}-2` })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(editor).toBeVisible()

    await editor.getByRole('textbox', { name: '需求描述' }).fill('展示鞋面质感与上脚效果')
    await editor.getByRole('combobox', { name: '期望交付日期' }).click()
    const calendar = page.getByRole('dialog', { name: '选择期望交付日期' })
    await calendar.getByRole('button', { name: '下个月' }).click()
    await calendar.getByRole('button', { name: /月15日$/ }).click()
    await expect(calendar).toBeHidden()

    await editor.getByRole('button', { name: '提交需求' }).click()
    await expect(page.getByText('已提交需求')).toBeVisible()
    await expect(editor).toBeHidden()

    await openScope(page, '我提交的')
    // 标题：提交日-季度-品牌全名-款号-编号-国家
    const row = page.getByRole('list', { name: '需求单' }).getByRole('button', {
      name: new RegExp(`^#(\\d+) \\d{8}-Q[1-4]-DREAM PAIRS-${STYLE_NO}-\\1-US 待认领$`),
    })
    await expect(row).toBeVisible()
    const found = /^#(\d+) /.exec((await row.getAttribute('aria-label')) ?? '')?.[1]
    if (found === undefined) throw new Error('新提交的需求单没有编号')
    return found
  })

  await test.step('治理者在待认领里打开并认领', async () => {
    await switchAccount(page, 'governor')
    await openScope(page, '待认领')
    await expect(rowOf(page, number)).toHaveAccessibleName(/ 待认领$/)
    await rowOf(page, number).click()
    await expect(statusOf(page, number)).toHaveText(/待认领$/)
    await expect(producerOf(page)).toContainText('待分配')
    await expect(eventsOf(page)).toHaveText([/测试用户提交需求/])

    await detailOf(page).getByRole('button', { name: '认领需求' }).click()
    await expect(statusOf(page, number)).toHaveText(/进行中$/)
    await expect(producerOf(page)).toContainText('治理者')
    await expect(detailOf(page).getByRole('button', { name: '放弃认领' })).toBeVisible()
    await expect(detailOf(page).getByRole('button', { name: '提交交付物' })).toBeVisible()
    await expect(eventsOf(page)).toHaveText([/治理者认领需求/, /测试用户提交需求/])
  })

  await test.step('放弃认领后回到待认领，再认领', async () => {
    await detailOf(page).getByRole('button', { name: '放弃认领' }).click()
    const confirm = page.getByRole('dialog', { name: `放弃认领 #${number}？` })
    await confirm.getByRole('button', { name: '确认放弃' }).click()
    await expect(confirm).toBeHidden()
    await expect(statusOf(page, number)).toHaveText(/待认领$/)
    await expect(producerOf(page)).toContainText('待分配')
    await expect(eventsOf(page)).toHaveText([/测试用户提交需求/])

    await detailOf(page).getByRole('button', { name: '认领需求' }).click()
    await expect(statusOf(page, number)).toHaveText(/进行中$/)
    await expect(producerOf(page)).toContainText('治理者')
  })

  await test.step('制作人在需求信息里改产品图，显式保存', async () => {
    await detailOf(page).getByRole('tab', { name: '需求信息' }).click()
    const images = detailOf(page).getByRole('group', { name: '第 1 款商品的产品图' })
    await images.getByRole('button', { name: '将第 1 款商品的产品图 2 设为首图' }).click()
    const start = detailOf(page).getByRole('button', { name: '开始创作' })
    await expect(start).toHaveAttribute('aria-disabled', 'true')
    await expect(detailOf(page).getByRole('button', { name: '提交交付物' })).toBeHidden()
    await detailOf(page).getByRole('button', { name: '保存产品图' }).click()
    await expect(page.getByText('已保存产品图')).toBeVisible()
    await expect(detailOf(page).getByRole('button', { name: '提交交付物' })).toBeVisible()
    await expect(start).not.toHaveAttribute('aria-disabled', 'true')
    await detailOf(page).getByRole('tab', { name: '处理进度' }).click()
  })

  await test.step('治理者提交交付物', async () => {
    await detailOf(page).getByRole('button', { name: '提交交付物' }).click()
    const deliver = page.getByRole('dialog', { name: '提交交付物' })
    await deliver.getByRole('textbox', { name: '交付链接' }).fill(DELIVERY_URL)
    await deliver.getByRole('button', { name: '确认交付' }).click()
    await expect(deliver).toBeHidden()
    await expect(statusOf(page, number)).toHaveText(/已交付$/)
    await expect(detailOf(page).getByRole('link', { name: DELIVERY_URL })).toBeVisible()
    await expect(eventsOf(page)).toHaveText([
      /治理者完成交付/,
      /治理者认领需求/,
      /测试用户提交需求/,
    ])
  })

  await test.step('下单人在我提交的里看到已交付', async () => {
    await switchAccount(page, 'tester')
    await openScope(page, '我提交的')
    await expect(rowOf(page, number)).toHaveAccessibleName(/ 已交付$/)
    await rowOf(page, number).click()
    await expect(statusOf(page, number)).toHaveText(/已交付$/)
    await expect(detailOf(page).getByRole('link', { name: DELIVERY_URL })).toBeVisible()
    await expect(detailOf(page).getByRole('button', { name: '复制为新单' })).toBeVisible()
  })
})
