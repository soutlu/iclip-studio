import { expect, test, type Page } from '@playwright/test'
import { login } from './login'
import { expectStage, openScope, panelOf, rowOf, versionsOf } from './tasks'

const STYLE_NO = 'SDLS26012W'
const DELIVERY_URL = 'https://drive.example.com/e2e-delivery'
const REVISED_URL = 'https://drive.example.com/e2e-delivery-v2'
const FEEDBACK = '片头 3 秒节奏偏慢，鞋的特写再靠前一点；字幕换成品牌字体。'
// 演示数据里的 #10004：测试用户下单、治理者制作，已交付一版只有链接的 V1
const DEMO_NUMBER = '10004'
const DEMO_V1_URL = 'https://drive.example.com/deliveries/10004/v1'
// 演示数据里的 #10009：测试用户下单、治理者制作，已验收、投放 TikTok，还没发布
const UNPUBLISHED_NUMBER = '10009'
// 演示数据里的 #10010：测试用户下单、周宁认领，还没开始制作
const CLAIMED_NUMBER = '10010'

/** 面板头部的人员一行：下单人，有制作人时后面接制作人。 */
const peopleOf = (page: Page) => panelOf(page).getByText('下单人', { exact: true }).locator('..')

/** 还没有交付时右栏的处理记录，逐条是人、动作和时刻，从旧到新。 */
const eventsOf = (page: Page) =>
  panelOf(page).getByRole('list', { name: '处理记录' }).getByRole('listitem')

/** 「处理记录」弹窗里完整的记录，逐条是时刻、人和动作，从旧到新；看完关掉。 */
const expectRecords = async (page: Page, expected: RegExp[]) => {
  await panelOf(page).getByRole('button', { name: '处理记录' }).click()
  const dialog = page.getByRole('dialog', { name: '处理记录' })
  await expect(dialog.getByRole('listitem')).toHaveText(expected)
  await dialog.getByRole('button', { name: '关闭' }).click()
  await expect(dialog).toBeHidden()
}

/** 走界面退出再登录另一个账号；桩数据在页面内存里，不整页刷新就还在。 */
const switchAccount = async (page: Page, username: 'tester' | 'governor') => {
  await page.getByRole('button', { name: '用户菜单' }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await login(page, username)
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
}

test('需求单主流程：提交、认领、放弃认领、再认领、改产品图、交付', async ({ page }) => {
  // 一条走完整个流程，CI 机器慢时超过默认的 30 秒
  test.setTimeout(45_000)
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
    await expect(editor.getByText('DREAM PAIRS · DPC')).toBeVisible()
    await editor
      .getByRole('radiogroup', { name: '第 1 款商品的颜色' })
      .getByRole('radio', { name: 'Beige' })
      .click()

    const images = editor.getByRole('group', { name: '第 1 款商品的产品图' })
    await images.getByRole('button', { name: '图库选图' }).click()
    const picker = page.getByRole('dialog', { name: '从图库选第 1 款商品的产品图' })
    await expect(picker.getByText(STYLE_NO, { exact: true })).toBeVisible()
    await picker.getByRole('button', { name: `${STYLE_NO}-1` }).click()
    await expect(images.getByRole('button', { name: '查看第 1 款商品的产品图 1' })).toBeVisible()
    // 第一张进来后入口挪到右侧一栏，弹层还开着，可以接着选
    await picker.getByRole('button', { name: `${STYLE_NO}-2` }).click()
    await expect(images.getByRole('button', { name: '查看第 1 款商品的产品图 2' })).toBeVisible()
    await expect(picker.getByRole('button', { name: `${STYLE_NO}-2` })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect(editor).toBeVisible()

    await editor
      .getByRole('radiogroup', { name: '业务线' })
      .getByRole('radio', { name: 'MKT' })
      .click()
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
    // 标题：提交日_品牌全名_款号_编号_国家（没填平台）
    const row = page.getByRole('list', { name: '需求单' }).getByRole('button', {
      name: new RegExp(`^#(\\d+) \\d{8}_DREAM PAIRS_${STYLE_NO}_\\1_US 待认领$`),
    })
    await expect(row).toBeVisible()
    const found = /^#(\d+) /.exec((await row.getAttribute('aria-label')) ?? '')?.[1]
    if (found === undefined) throw new Error('新提交的需求单没有编号')
    return found
  })

  await test.step('治理者在待认领里展开这一行并认领', async () => {
    await switchAccount(page, 'governor')
    await openScope(page, '待认领')
    await expectStage(page, number, '待认领')
    await rowOf(page, number).click()
    await expect(rowOf(page, number)).toHaveAttribute('aria-expanded', 'true')
    await expect(page).toHaveURL(/[?&]task=/)
    await expect(peopleOf(page)).toContainText('测试用户')
    await expect(peopleOf(page)).not.toContainText('制作人')
    await expect(eventsOf(page)).toHaveText([/测试用户 提交需求/])

    await panelOf(page).getByRole('button', { name: '认领需求' }).click()
    // 认领后它不在「待认领」里了，展开着的这一行留在列表顶上
    await expectStage(page, number, '已认领')
    await expect(peopleOf(page)).toContainText(/制作人\s*治理者/)
    await expect(panelOf(page).getByRole('button', { name: '提交交付物' })).toBeVisible()
    await expect(eventsOf(page)).toHaveText([/测试用户 提交需求/, /治理者 认领需求/])
  })

  await test.step('放弃认领后回到待认领，再认领', async () => {
    await panelOf(page).getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '放弃认领' }).click()
    const confirm = page.getByRole('dialog', { name: '放弃认领？' })
    await expect(confirm.getByRole('group', { name: '对象' })).toContainText(`#${number}`)
    await confirm.getByRole('button', { name: '确认放弃' }).click()
    await expect(confirm).toBeHidden()
    await expectStage(page, number, '待认领')
    await expect(peopleOf(page)).not.toContainText('制作人')
    await expect(eventsOf(page)).toHaveText([/测试用户 提交需求/])

    await panelOf(page).getByRole('button', { name: '认领需求' }).click()
    await expectStage(page, number, '已认领')
    await expect(peopleOf(page)).toContainText(/制作人\s*治理者/)
  })

  await test.step('制作人在面板里改产品图，显式保存', async () => {
    await panelOf(page).getByRole('button', { name: '编辑产品图' }).click()
    const images = panelOf(page).getByRole('group', { name: '第 1 款商品的产品图' })
    await images.getByRole('button', { name: '将第 1 款商品的产品图 2 设为首图' }).click()
    const start = panelOf(page).getByRole('button', { name: '开始创作' })
    await expect(start).toHaveAttribute('aria-disabled', 'true')
    await expect(panelOf(page).getByRole('button', { name: '提交交付物' })).toBeHidden()
    await panelOf(page).getByRole('button', { name: '保存产品图' }).click()
    await expect(page.getByText('已保存产品图')).toBeVisible()
    await expect(panelOf(page).getByRole('button', { name: '提交交付物' })).toBeVisible()
    await expect(start).not.toHaveAttribute('aria-disabled', 'true')
  })

  await test.step('治理者提交交付物', async () => {
    await panelOf(page).getByRole('button', { name: '提交交付物' }).click()
    const deliver = page.getByRole('dialog', { name: '提交交付物' })
    await expect(deliver.getByText('本次交付为第 1 版')).toBeVisible()
    await deliver.getByRole('textbox', { name: '交付链接' }).fill(DELIVERY_URL)
    await deliver.getByRole('button', { name: '确认交付' }).click()
    await expect(deliver).toBeHidden()
    await expectStage(page, number, '待验收')
    // 有了交付，右栏从处理记录换成交付时间线
    await expect(versionsOf(page)).toHaveCount(1)
    await expect(versionsOf(page).first().getByRole('link', { name: DELIVERY_URL })).toBeVisible()
    await expectRecords(page, [/测试用户提交需求/, /治理者认领需求/, /治理者完成交付 · 第 1 版/])
  })
})

test('验收往返：下单人提修改意见，制作人看到意见交付第二版，下单人验收', async ({ page }) => {
  const number = DEMO_NUMBER
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)

  await test.step('下单人展开待验收的单，提修改意见', async () => {
    await openScope(page, '我提交的')
    await expectStage(page, number, '待验收')
    await rowOf(page, number).click()
    await expect(versionsOf(page)).toHaveCount(1)
    await expect(versionsOf(page).first()).toContainText('第 1 版待验收')
    await expect(versionsOf(page).first().getByRole('link', { name: DEMO_V1_URL })).toBeVisible()
    await expect(panelOf(page).getByRole('button', { name: '验收通过' })).toBeVisible()
    // 复制为新单收在「更多操作」里
    await panelOf(page).getByRole('button', { name: '更多操作' }).click()
    await expect(page.getByRole('menuitem', { name: '复制为新单' })).toBeVisible()
    await page.keyboard.press('Escape')

    await panelOf(page).getByRole('button', { name: '提修改意见' }).click()
    const dialog = page.getByRole('dialog', { name: '提修改意见' })
    await expect(dialog.getByRole('group', { name: '对象' })).toContainText(`#${number} · 第 1 版`)
    await dialog.getByRole('button', { name: '提交意见' }).click()
    await expect(dialog.getByText('请填写修改意见')).toBeVisible()
    await dialog.getByRole('textbox', { name: '修改意见' }).fill(FEEDBACK)
    await dialog.getByRole('button', { name: '提交意见' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('已提交修改意见')).toBeVisible()
    await expectStage(page, number, '待修改')
    await expect(panelOf(page).getByRole('button', { name: '验收通过' })).toBeHidden()
  })

  await test.step('制作人看到修改意见，交付第二版', async () => {
    await switchAccount(page, 'governor')
    await openScope(page, '我认领的')
    await expectStage(page, number, '待修改')
    await rowOf(page, number).click()
    const versions = versionsOf(page)
    await expect(versions).toHaveCount(1)
    await expect(versions.first()).toContainText('第 1 版有修改意见')
    await expect(versions.first()).toContainText(FEEDBACK)

    await panelOf(page).getByRole('button', { name: '提交交付物' }).click()
    const deliver = page.getByRole('dialog', { name: '提交交付物' })
    await expect(deliver.getByText('本次交付为第 2 版')).toBeVisible()
    await deliver.getByRole('textbox', { name: '交付链接' }).fill(REVISED_URL)
    await deliver.getByRole('button', { name: '确认交付' }).click()
    await expect(deliver).toBeHidden()
    await expectStage(page, number, '待验收')
    // 时间线从旧到新，新的一版排在最后，旧版本和意见都留着
    await expect(versions).toHaveCount(2)
    await expect(versions.first()).toContainText('第 1 版有修改意见')
    await expect(versions.last()).toContainText('第 2 版待验收')
    await expect(versions.last().getByRole('link', { name: REVISED_URL })).toBeVisible()
  })

  await test.step('下单人验收第二版，需求单为已验收', async () => {
    await switchAccount(page, 'tester')
    await openScope(page, '我提交的')
    await rowOf(page, number).click()
    await panelOf(page).getByRole('button', { name: '验收通过' }).click()
    const confirm = page.getByRole('dialog', { name: '验收通过？' })
    await expect(confirm.getByRole('group', { name: '对象' })).toContainText(`#${number} · 第 2 版`)
    await confirm.getByRole('button', { name: '确认验收' }).click()
    await expect(confirm).toBeHidden()
    await expectStage(page, number, '已验收')
    await expect(versionsOf(page).last()).toContainText('第 2 版已验收')
    await expect(panelOf(page).getByRole('button', { name: '验收通过' })).toBeHidden()
    await expect(panelOf(page).getByRole('button', { name: '提修改意见' })).toBeHidden()
    await expectRecords(page, [
      /测试用户提交需求/,
      /治理者认领需求/,
      /治理者完成交付 · 第 1 版/,
      /测试用户提出修改意见 · 第 1 版/,
      /治理者完成交付 · 第 2 版/,
      /测试用户验收通过 · 第 2 版/,
    ])

    // 再点这一行收起，列表还在原处
    await rowOf(page, number).click()
    await expect(panelOf(page)).toBeHidden()
    await expect(page).not.toHaveURL(/[?&]task=/)
    await expectStage(page, number, '已验收')
  })
})

test('撤回已认领的单到草稿箱，重新提交后编号不变；制作人关联对话后不能再撤回或删除', async ({
  page,
}) => {
  // 三次换账号，CI 机器慢时超过默认的 30 秒
  test.setTimeout(45_000)
  const number = CLAIMED_NUMBER
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)

  await test.step('下单人撤回已认领的单，改完重新提交', async () => {
    await openScope(page, '我提交的')
    await expectStage(page, number, '已认领')
    await rowOf(page, number).click()
    await expect(peopleOf(page)).toContainText(/制作人\s*周宁/)
    await panelOf(page).getByRole('button', { name: '撤回需求' }).click()
    const confirm = page.getByRole('dialog', { name: '撤回到草稿箱？' })
    await confirm.getByRole('button', { name: '确认撤回' }).click()
    await expect(confirm).toBeHidden()
    await expectStage(page, number, '草稿')
    await expect(peopleOf(page)).not.toContainText('制作人')

    await panelOf(page).getByRole('button', { name: '继续编辑' }).click()
    const editor = page.getByRole('dialog', { name: '编辑草稿' })
    await editor.getByRole('textbox', { name: '需求描述' }).fill('靴款雪地实拍，补一个脚踝特写')
    await editor.getByRole('button', { name: '提交需求' }).click()
    await expect(editor).toBeHidden()
    await expectStage(page, number, '待认领')
    await expect(panelOf(page)).toContainText('补一个脚踝特写')
  })

  await test.step('制作人认领后发起对话，需求单变为制作中', async () => {
    await switchAccount(page, 'governor')
    await openScope(page, '待认领')
    await rowOf(page, number).click()
    await panelOf(page).getByRole('button', { name: '认领需求' }).click()
    await expectStage(page, number, '已认领')
    await panelOf(page).getByRole('button', { name: '开始创作' }).click()
    await expect(page.getByLabel('输入消息')).toContainText('补一个脚踝特写')
    await page.getByRole('button', { name: '发送' }).click()
    await expect(page).toHaveURL(/\/c\//)
    await page.getByRole('button', { name: '需求单', exact: true }).click()
    await openScope(page, '我认领的')
    await expectStage(page, number, '制作中')
  })

  await test.step('下单人不能再撤回或删除', async () => {
    await switchAccount(page, 'tester')
    await openScope(page, '我提交的')
    await expectStage(page, number, '制作中')
    await rowOf(page, number).click()
    await expect(panelOf(page).getByRole('button', { name: '复制为新单' })).toBeVisible()
    await expect(panelOf(page).getByRole('button', { name: '撤回需求' })).toBeHidden()
    await expect(panelOf(page).getByRole('button', { name: '删除需求' })).toBeHidden()
  })
})

test('列表筛选写进地址，跳走退回还原；草稿箱与收到的交付在页头，再点回到全部', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  // 一行一个展开按钮，名字以编号开头；行上的快捷操作不算
  const rows = page.getByRole('list', { name: '需求单' }).getByRole('button', { name: /^#\d+ / })

  await test.step('按状态多选筛选', async () => {
    await page.getByRole('button', { name: '筛选', exact: true }).click()
    const panel = page.getByRole('dialog', { name: '筛选需求单' })
    // 演示数据里 #10001 待修改、#10005 待重交
    await panel.getByRole('checkbox', { name: /^待修改/ }).click()
    await panel.getByRole('checkbox', { name: /^待重交/ }).click()
    await expect(panel.getByRole('status')).toHaveText('2 条需求')
    await expect(rows).toHaveCount(2)
    await expect(rowOf(page, '10005')).toHaveAccessibleName(/ 待重交$/)
    await expect(rowOf(page, '10001')).toHaveAccessibleName(/ 待修改$/)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL(/stage=/)
  })

  await test.step('跳到资料库再退回，筛选还在', async () => {
    await page.getByRole('button', { name: '资料库' }).click()
    await expect(page).toHaveURL(/\/library/)
    await page.goBack()
    await expect(page.getByRole('button', { name: '筛选：已选 2 项' })).toBeVisible()
    await expect(rows).toHaveCount(2)
  })

  await test.step('页头进出收到的交付', async () => {
    const deliveries = page.getByRole('button', { name: /^收到的交付/ })
    await deliveries.click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('收到的交付')
    await expect(deliveries).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(0)
    await expect(rowOf(page, DEMO_NUMBER)).toHaveAccessibleName(/ 待验收$/)
    await deliveries.click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('需求单')
    await expect(page.getByRole('tab', { selected: true })).toHaveText(/^全部/)
  })
})

test('发布到 TikTok：治理者立即发布已验收的交付视频，行里从发布中变成已发布', async ({ page }) => {
  const number = UNPUBLISHED_NUMBER
  await page.goto('/')
  await login(page, 'governor')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  await expectStage(page, number, '已验收')
  // 行上的「去发布」展开这张单，并把面板底部的动作带进视野
  await page.getByRole('button', { name: `去发布 #${number}` }).click()
  await expect(rowOf(page, number)).toHaveAttribute('aria-expanded', 'true')

  await panelOf(page).getByRole('button', { name: '发布到 TikTok' }).click()
  const dialog = page.getByRole('dialog', { name: '发布到 TikTok' })
  await dialog.getByRole('button', { name: '账号' }).click()
  await page.getByRole('menuitemradio', { name: 'iris_1017_' }).click()
  await expect(dialog.getByRole('button', { name: '账号' })).toContainText('iris_1017_')
  await dialog.getByRole('textbox', { name: '文案' }).fill('浅棕色乐福鞋，通勤一整天也轻松')
  await dialog.getByRole('button', { name: '发布', exact: true }).click()
  await expect(dialog).toBeHidden()

  // 发布中：状态写在面板底部的动作行里，发布按钮收起
  const actions = panelOf(page).getByRole('group', { name: '需求单操作' })
  await expect(actions).toContainText('正在发布到 TikTok…')
  await expect(panelOf(page).getByRole('button', { name: '发布到 TikTok' })).toBeHidden()
  // 演示数据里发布几秒后出结果，界面按轮询跟上：行变成已发布，右栏换成发布数据
  await expectStage(page, number, '已发布', { timeout: 15_000 })
  const post = panelOf(page).getByRole('group', { name: '已发布的帖子' })
  await expect(post).toContainText('iris_1017_')
  await expect(post).toContainText('已发布')
  await expect(panelOf(page).getByRole('tab', { name: '发布数据' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(panelOf(page)).not.toContainText('正在发布到 TikTok…')
  // 收起后，行上的快捷操作换成看发布数据
  await rowOf(page, number).click()
  await expect(panelOf(page)).toBeHidden()
  await expect(page.getByRole('button', { name: `查看 #${number} 的发布数据` })).toBeVisible()
})

test.describe('电脑在洛杉矶', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  test('逾期按 UTC+8 的今天算，页面开着走过零点就变成逾期', async ({ page }) => {
    // 演示数据的期望交付日按打开页面这天推算：#10001 是三天后的 12/20，#10002 是两天前的 12/15
    await page.clock.install({ time: new Date('2026-12-17T15:30:00Z') })
    await page.goto('/')
    await login(page, 'tester')
    await page.getByRole('button', { name: '需求单', exact: true }).click()
    await expect(rowOf(page, '10002')).toContainText('12/15逾期')
    await expect(rowOf(page, '10001')).toContainText('12/20')
    await expect(rowOf(page, '10001')).not.toContainText('逾期')

    // UTC+8 的 12 月 20 日 23:50，当天到期还不算逾期
    await page.clock.fastForward((3 * 24 * 60 + 20) * 60_000)
    await expect(rowOf(page, '10001')).not.toContainText('逾期')

    // 过了 UTC+8 零点，这时洛杉矶和 UTC 都还是 20 日
    await page.clock.fastForward('15:00')
    await expect(rowOf(page, '10001')).toContainText('12/20逾期')
  })
})
