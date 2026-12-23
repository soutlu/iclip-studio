import { expect, test, type Page } from '@playwright/test'
import { login } from './login'
import {
  cellsOf,
  deliverVideo,
  deliveryOf,
  expectStage,
  feedbackOf,
  historyOf,
  openScope,
  panelOf,
  playButtonOf,
  rowOf,
  stepsOf,
} from './tasks'

const STYLE_NO = 'SDLS26012W'
const FEEDBACK = '片头 3 秒节奏偏慢，鞋的特写再靠前一点；字幕换成品牌字体。'
// 演示数据里的 #10004：测试用户下单、治理者制作，已交付一版只有链接的 V1
const DEMO_NUMBER = '10004'
const DEMO_V1_URL = 'https://drive.example.com/deliveries/10004/v1'
// 演示数据里的 #10009：测试用户下单、治理者制作，已验收、投放 TikTok，还没发布
const UNPUBLISHED_NUMBER = '10009'
// 演示数据里的 #10010：测试用户下单、周宁认领，还没开始制作
const CLAIMED_NUMBER = '10010'

/** 走界面退出再登录另一个账号；桩数据在页面内存里，不整页刷新就还在。 */
const switchAccount = async (page: Page, username: 'tester' | 'governor') => {
  await page.getByRole('button', { name: '用户菜单' }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await login(page, username)
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
}

test('需求单主流程：提交、认领、放弃认领、再认领、整理素材、交付', async ({ page }) => {
  // 一条走完整个流程，CI 机器慢时超过默认的 30 秒
  test.setTimeout(60_000)
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)

  const number = await test.step('测试用户新建并提交需求', async () => {
    await page.getByRole('button', { name: '新建需求' }).click()
    const editor = page.getByRole('dialog', { name: '新建需求' })
    await editor.getByRole('textbox', { name: '款号' }).fill(STYLE_NO)
    await editor.getByRole('textbox', { name: '款号' }).press('Enter')
    // 选款的位置换成这款的颜色，可多选
    const colors = editor.getByRole('group', { name: `${STYLE_NO} 的颜色，可多选` })
    await colors.getByRole('checkbox', { name: 'BEIGE' }).click()
    await colors.getByRole('checkbox', { name: 'BLACK' }).click()
    await expect(
      editor
        .getByRole('group', { name: '商品' })
        .getByRole('button', { name: `${STYLE_NO} BEIGE、BLACK` }),
    ).toBeVisible()

    await editor
      .getByRole('radiogroup', { name: '业务线' })
      .getByRole('radio', { name: 'MKT' })
      .click()
    await editor
      .getByRole('radiogroup', { name: '平台' })
      .getByRole('radio', { name: 'Amazon' })
      .click()
    await editor.getByRole('button', { name: /^更多国家/ }).click()
    await page
      .getByRole('dialog', { name: '更多国家' })
      .getByRole('button', { name: '日本' })
      .click()
    await editor.getByRole('textbox', { name: '需求描述' }).fill('展示鞋面质感与上脚效果')
    await editor.getByRole('button', { name: '自选日期' }).click()
    const calendar = page.getByRole('dialog', { name: '自选日期' })
    await calendar.getByRole('button', { name: '下个月' }).click()
    await calendar.getByRole('button', { name: /月15日$/ }).click()
    await expect(calendar).toBeHidden()

    await editor.getByRole('button', { name: '提交需求' }).click()
    await expect(page.getByText('已提交需求')).toBeVisible()
    await expect(editor).toBeHidden()

    await openScope(page, '我提交的')
    // 标题：提交日_品牌全名_款号_平台_编号_国家
    const row = page.getByRole('list', { name: '需求单' }).getByRole('button', {
      name: new RegExp(`^#(\\d+) \\d{8}_DREAM PAIRS_${STYLE_NO}_Amazon_\\1_JP 待认领$`),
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
    await expect(stepsOf(page)).toContainText(/提交.*测试用户/)
    await expect(stepsOf(page)).not.toContainText('治理者')

    await panelOf(page).getByRole('button', { name: '认领需求' }).click()
    // 认领后它不在「待认领」里了，展开着的这一行留在列表顶上
    await expectStage(page, number, '已认领')
    await expect(stepsOf(page)).toContainText(/提交.*测试用户.*认领.*治理者/)
    await expect(panelOf(page).getByRole('button', { name: '上传交付视频' })).toBeVisible()
  })

  await test.step('放弃认领后回到待认领，再认领', async () => {
    await panelOf(page).getByRole('button', { name: '放弃认领' }).click()
    const confirm = page.getByRole('dialog', { name: '放弃认领？' })
    await expect(confirm.getByRole('group', { name: '对象' })).toContainText(`#${number}`)
    await confirm.getByRole('button', { name: '确认放弃' }).click()
    await expect(confirm).toBeHidden()
    await expectStage(page, number, '待认领')
    await expect(stepsOf(page)).toContainText(/提交.*测试用户/)
    await expect(stepsOf(page)).not.toContainText('治理者')

    await panelOf(page).getByRole('button', { name: '认领需求' }).click()
    await expectStage(page, number, '已认领')
    await expect(stepsOf(page)).toContainText(/认领.*治理者/)
  })

  await test.step('制作人从图库加产品图、拖动换顺序、加参考视频，改完即存', async () => {
    const images = panelOf(page).getByRole('button', { name: /^查看第 1 款商品的产品图/ })
    await panelOf(page).getByRole('button', { name: '添加第 1 款商品的产品图' }).click()
    const picker = page.getByRole('dialog', { name: '添加第 1 款商品的产品图' })
    await picker.getByRole('button', { name: `${STYLE_NO}-1` }).click()
    await expect(images).toHaveCount(1)
    // 弹层还开着，可以接着选
    await picker.getByRole('button', { name: `${STYLE_NO}-2` }).click()
    await expect(images).toHaveCount(2)
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    const srcOf = (index: number) => images.nth(index).locator('img').getAttribute('src')
    const [first, second] = [await srcOf(0), await srcOf(1)]
    // 吸顶的表头会盖住格子上沿，先滚到中间再拖
    await images.nth(0).evaluate((image) => image.scrollIntoView({ block: 'center' }))
    await images.nth(1).dragTo(images.nth(0), { targetPosition: { x: 4, y: 20 } })
    await expect.poll(() => srcOf(0)).toBe(second)
    expect(await srcOf(1)).toBe(first)

    await panelOf(page).getByRole('button', { name: '添加参考视频' }).click()
    const link = page.getByRole('textbox', { name: '参考视频链接' })
    await link.fill('https://www.tiktok.com/@a/video/99')
    await link.press('Enter')
    await expect(link).toBeHidden()
    const references = panelOf(page).getByRole('group', { name: '参考视频' })
    await expect(references.getByRole('img', { name: '转存中' })).toBeVisible()
    // 转存几秒后完成，界面按轮询跟上
    await expect(references.getByRole('button', { name: '播放参考视频 1' })).toBeVisible({
      timeout: 15_000,
    })
    await expect(panelOf(page).getByRole('button', { name: '开始创作' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    )

    // 收起后到「我认领的」里再展开，改动都在
    await rowOf(page, number).click()
    await expect(panelOf(page)).toBeHidden()
    await openScope(page, '我认领的')
    await rowOf(page, number).click()
    await expect.poll(() => srcOf(0)).toBe(second)
    await expect(references.getByRole('button', { name: '播放参考视频 1' })).toBeVisible()
  })

  await test.step('治理者上传并提交交付视频', async () => {
    await deliverVideo(page, 1)
    await expectStage(page, number, '待验收')
    await expect(playButtonOf(page, 1)).toBeVisible()
    await expect(stepsOf(page).getByRole('listitem').filter({ hasText: '交付' })).toContainText(
      /\d/,
    )
    await expect(historyOf(page)).toHaveCount(0)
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
    await expect(deliveryOf(page)).toContainText('第 1 版')
    await expect(deliveryOf(page).getByRole('link', { name: '打开交付链接' })).toHaveAttribute(
      'href',
      DEMO_V1_URL,
    )
    await expect(panelOf(page).getByRole('button', { name: '验收通过' })).toBeVisible()
    await expect(panelOf(page).getByRole('button', { name: '复制为新单' })).toBeVisible()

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
    await expect(feedbackOf(page, 1)).toContainText(FEEDBACK)

    await deliverVideo(page, 2)
    await expectStage(page, number, '待验收')
    // 默认看最新一版，旧版本和意见都留着
    await expect(playButtonOf(page, 2)).toBeVisible()
    await expect(feedbackOf(page, 1)).toContainText(FEEDBACK)
    await deliveryOf(page).getByRole('radio', { name: '第 1 版' }).click()
    await expect(deliveryOf(page).getByRole('link', { name: '打开交付链接' })).toBeVisible()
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
    await expect(stepsOf(page).getByRole('listitem').filter({ hasText: '验收' })).toContainText(
      /\d/,
    )
    await expect(panelOf(page).getByRole('button', { name: '验收通过' })).toBeHidden()
    await expect(panelOf(page).getByRole('button', { name: '提修改意见' })).toBeHidden()
    await expect(historyOf(page)).toHaveText([
      /^第 2 版验收通过.*交付.*验收$/,
      /^第 1 版片头 3 秒节奏偏慢.*交付.*提出意见$/,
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
    await expect(stepsOf(page)).toContainText(/认领.*周宁/)
    await panelOf(page).getByRole('button', { name: '撤回' }).click()
    const confirm = panelOf(page).getByRole('alertdialog', { name: '撤回到草稿箱？' })
    await confirm.getByRole('button', { name: '撤回' }).click()
    await expect(confirm).toBeHidden()
    await expectStage(page, number, '草稿')
    await expect(stepsOf(page)).not.toContainText('周宁')

    await panelOf(page).getByRole('button', { name: '编辑' }).click()
    const editor = page.getByRole('dialog', { name: `编辑草稿 #${number}` })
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
    await expect(panelOf(page).getByRole('button', { name: '撤回' })).toBeHidden()
    await expect(panelOf(page).getByRole('button', { name: '删除' })).toBeHidden()
  })
})

test('列表筛选写进地址，跳走退回还原；草稿箱与收到的交付在页头，再点回到全部', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
  // 一行一个展开按钮，名字以编号开头；行上的快捷操作不算
  const rows = page.getByRole('list', { name: '需求单' }).getByRole('button', { name: /^#\d+ / })

  await test.step('按 CT 多选筛选', async () => {
    await page.getByRole('button', { name: 'CT', exact: true }).click()
    const panel = page.getByRole('dialog', { name: '按CT筛选' })
    await panel.getByRole('option', { name: /^N8AS/ }).click()
    await panel.getByRole('option', { name: /^BMAS/ }).click()
    await expect(rowOf(page, '10021')).toHaveCount(0)
    await expect(rowOf(page, '10004')).toBeVisible()
    await expect(rowOf(page, '10001')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL(/ct=/)
  })

  await test.step('跳到资料库再退回，筛选还在', async () => {
    await page.getByRole('button', { name: '资料库' }).click()
    await expect(page).toHaveURL(/\/library/)
    await page.goBack()
    await expect(page.getByRole('button', { name: 'CT · 2' })).toBeVisible()
    await expect(rowOf(page, '10021')).toHaveCount(0)
  })

  await test.step('页头进出收到的交付', async () => {
    const deliveries = page.getByRole('button', { name: /^收到的交付/ })
    await deliveries.click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('收到的交付')
    await expect(deliveries).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(0)
    await expect(rowOf(page, DEMO_NUMBER)).toHaveAccessibleName(/ 待验收$/)
    // 只有等着验收的，验收过的不在这里
    await expect(rows).toHaveCount(2)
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
  await rowOf(page, number).click()
  await expect(rowOf(page, number)).toHaveAttribute('aria-expanded', 'true')

  await panelOf(page).getByRole('button', { name: '发布到 TikTok' }).click()
  const dialog = page.getByRole('dialog', { name: '发布到 TikTok' })
  await dialog.getByRole('button', { name: '账号' }).click()
  await page.getByRole('menuitemradio', { name: 'iris_1017_' }).click()
  await expect(dialog.getByRole('button', { name: '账号' })).toContainText('iris_1017_')
  await dialog.getByRole('textbox', { name: '文案' }).fill('浅棕色乐福鞋，通勤一整天也轻松')
  await dialog.getByRole('button', { name: '发布', exact: true }).click()
  await expect(dialog).toBeHidden()

  // 发布中：面板里写着状态，发布按钮收起
  await expect(panelOf(page)).toContainText('正在发布到 TikTok…')
  await expect(panelOf(page).getByRole('button', { name: '发布到 TikTok' })).toBeHidden()
  // 演示数据里发布几秒后出结果，界面按轮询跟上：行变成已发布，面板给出数据详情
  await expectStage(page, number, '已发布', { timeout: 15_000 })
  await expect(panelOf(page)).not.toContainText('正在发布到 TikTok…')
  await panelOf(page).getByRole('button', { name: '数据详情' }).click()
  const data = page.getByRole('dialog', { name: '发布数据' })
  const post = data.getByRole('group', { name: '已发布的帖子' })
  await expect(post).toContainText('iris_1017_')
  await expect(post).toContainText(/\d{2}\/\d{2} \d{2}:\d{2} 发布/)
  await data.getByRole('button', { name: '关闭' }).click()
  await expect(data).toBeHidden()
  // 收起后，平台还没给播放数时行上照实写明
  await rowOf(page, number).click()
  await expect(panelOf(page)).toBeHidden()
  await expect(cellsOf(page, number)).toContainText('暂无数据')
})

test('发布数据：点指标换趋势图，指着哪一天上方就读哪一天', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await page.getByRole('button', { name: '查看 #10006 的发布数据' }).click()
  const data = page.getByRole('dialog', { name: '发布数据' })
  const metrics = data.getByRole('group', { name: '发布数据' })
  await expect(metrics.getByRole('button', { name: /^播放/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await metrics.getByRole('button', { name: /^点赞/ }).click()
  const chart = data.getByRole('img', { name: '累计点赞趋势' })
  // 弹窗带缩放动画打开，图不能按动画途中的宽度画
  await expect
    .poll(async () => {
      const [frame, drawn] = await Promise.all([
        chart.boundingBox(),
        chart.locator('svg').first().boundingBox(),
      ])
      return Math.abs((frame?.width ?? 0) - (drawn?.width ?? -99))
    })
    .toBeLessThanOrEqual(1)
  // 平时读最新一天；指着图开头的日期时换成第一天，移开又回来
  const day = data.getByText(/^(\d+ 月 \d+ 日|\d+\/\d+ 至 \d+\/\d+)$/)
  const latest = await day.innerText()
  const frame = await chart.boundingBox()
  if (frame === null) throw new Error('图没有画出来')
  await page.mouse.move(frame.x + 12, frame.y + frame.height - 8)
  await expect(day).not.toHaveText(latest)
  await page.mouse.move(0, 0)
  await expect(day).toHaveText(latest)
  await data.getByRole('radio', { name: '每日新增' }).click()
  await expect(data.getByRole('img', { name: '每日新增点赞趋势' })).toBeVisible()
})

test.describe('电脑在洛杉矶', () => {
  test.use({ timezoneId: 'America/Los_Angeles' })

  test('逾期按 UTC+8 的今天算，页面开着走过零点就变成逾期', async ({ page }) => {
    // 演示数据的期望交付日按打开页面这天推算：#10001 是三天后的 12/20，#10002 是两天前的 12/15
    await page.clock.install({ time: new Date('2026-12-17T15:30:00Z') })
    await page.goto('/')
    await login(page, 'tester')
    await page.getByRole('button', { name: '需求单', exact: true }).click()
    await expect(cellsOf(page, '10002')).toContainText('12/15逾期')
    await expect(cellsOf(page, '10001')).toContainText('12/20')
    await expect(cellsOf(page, '10001')).not.toContainText('逾期')

    // UTC+8 的 12 月 20 日 23:50，当天到期还不算逾期
    await page.clock.fastForward((3 * 24 * 60 + 20) * 60_000)
    await expect(cellsOf(page, '10001')).not.toContainText('逾期')

    // 过了 UTC+8 零点，这时洛杉矶和 UTC 都还是 20 日
    await page.clock.fastForward('15:00')
    await expect(cellsOf(page, '10001')).toContainText('12/20逾期')
  })
})
