import { expect, test, type Page } from '@playwright/test'
import { login } from './login'
import { cellsOf, expectStage, openScope, panelOf, rowOf } from './tasks'

// 演示数据：#10002 测试用户在制作，还没交付过；#10003 测试用户提交、已开始制作；#10010 测试用户提交、
// 周宁认领、还没开始；#10008 有三款商品；#10014 与 #10015 是测试用户的草稿
const MAKING_NUMBER = '10002'
const STARTED_NUMBER = '10003'
const CLAIMED_NUMBER = '10010'
const UNCLAIMED_NUMBER = '10011'
const MULTI_STYLE_NUMBER = '10008'

const barOf = (page: Page) => page.getByRole('region', { name: '批量操作' })
const pickOf = (page: Page, number: string) =>
  page.getByRole('checkbox', { name: `选择 #${number}` })

const openTasks = async (page: Page) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
}

test('一行认得出是哪张单：编号、款号、CT 与制作方式；视频名在展开后的底部', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 })
  await openTasks(page)
  const cells = cellsOf(page, MULTI_STYLE_NUMBER)
  for (const text of [`#${MULTI_STYLE_NUMBER}`, 'SDLS26012W', '等 3 款', 'DPC、N8AS', 'AI']) {
    await expect(cells.getByText(text, { exact: true }).filter({ visible: true })).toBeVisible()
  }
  const name = page.getByText(/^\d{8}_DREAM PAIRS_SDLS26012W_Facebook_10008_US$/)
  await expect(name).toHaveCount(0)

  await rowOf(page, MULTI_STYLE_NUMBER).click()
  await expect(panelOf(page).getByRole('group', { name: '需求单操作' }).locator(name)).toBeVisible()
  // 名称和描述左对齐
  const description = panelOf(page).getByText(/^三款合拍一条穿搭合集/)
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([name.boundingBox(), description.boundingBox()])
      return a === null || b === null ? null : Math.abs(a.x - b.x)
    })
    .toBeLessThan(1)
})

test('多选撤回到草稿箱，再在草稿箱里全选删除；已开始制作的选不了', async ({ page }) => {
  await openTasks(page)

  await test.step('选中一条撤回，它离开列表进了草稿箱', async () => {
    await openScope(page, '我提交的')
    await expect(pickOf(page, STARTED_NUMBER)).toHaveCount(0)
    await pickOf(page, CLAIMED_NUMBER).click()
    await expect(barOf(page)).toContainText('已选 1 条')
    await expect(barOf(page)).toContainText('周宁已认领')
    // 勾选只认圆点，点行照常展开和收起
    await rowOf(page, CLAIMED_NUMBER).click()
    await expect(panelOf(page)).toBeVisible()
    await expect(pickOf(page, CLAIMED_NUMBER)).toBeChecked()
    await rowOf(page, CLAIMED_NUMBER).click()
    await expect(panelOf(page)).toBeHidden()

    await barOf(page).getByRole('button', { name: '撤回' }).click()
    await expect(barOf(page)).toContainText('撤回 1 条到草稿箱？')
    await barOf(page).getByRole('button', { name: '撤回' }).click()
    await expect(barOf(page).getByRole('status')).toHaveText('已撤回 1 条')
    await expect(rowOf(page, CLAIMED_NUMBER)).toHaveCount(0)
    await barOf(page).getByRole('button', { name: '查看草稿箱' }).click()
    await expectStage(page, CLAIMED_NUMBER, '草稿')
  })

  await test.step('草稿箱里全选删除', async () => {
    await page.getByRole('checkbox', { name: '全选' }).click()
    await expect(barOf(page)).toContainText('已选 3 张')
    await expect(barOf(page).getByRole('button', { name: '撤回' })).toHaveCount(0)
    await barOf(page).getByRole('button', { name: '删除' }).click()
    await expect(barOf(page)).toContainText('删除 3 张草稿？')
    await barOf(page).getByRole('button', { name: '删除' }).click()
    await expect(page.getByText('暂无草稿')).toBeVisible()
    await expect(page.getByRole('button', { name: /^草稿箱/ })).toHaveText(/0$/)
  })
})

test('按验收时间筛出已验收的视频，批量下载；没下成的可以重试', async ({ page }) => {
  // 演示数据的验收时间按打开页面这一刻往前推
  await page.clock.install({ time: new Date('2026-12-17T06:00:00Z') })
  await openTasks(page)
  const rows = page.getByRole('list', { name: '需求单' }).getByRole('button', { name: /^#\d+ / })
  const acceptedFilter = page.getByRole('button', { name: /^验收时间/ })
  const saved: string[] = []
  page.on('download', (download) => saved.push(download.suggestedFilename()))

  await test.step('选近几天，再改成自定义日期', async () => {
    await acceptedFilter.click()
    await page.getByRole('radio', { name: /^近 30 天/ }).click()
    await expect(acceptedFilter).toHaveText('验收时间 · 近 30 天')
    await expect(rows).toHaveCount(6)
    await acceptedFilter.click()
    await page.getByRole('radio', { name: /^自定义日期/ }).click()
    await page.getByRole('button', { name: '2026年12月15日' }).click()
    await page.getByRole('button', { name: '2026年12月4日' }).click()
    await expect(acceptedFilter).toHaveText('验收时间 · 12/04 – 12/15')
    await expect(rows).toHaveCount(3)
  })

  await test.step('全选下载，第一个断了网，其余照常存好', async () => {
    let broken = true
    await page.context().route('**/sample-video*.mp4*', async (route) => {
      if (!broken) return route.fallback()
      broken = false
      return route.abort()
    })
    await page.getByRole('button', { name: '批量下载' }).click()
    await expect(barOf(page)).toContainText('选择要下载的视频')
    await barOf(page).getByRole('button', { name: '全选' }).click()
    await expect(barOf(page)).toContainText('已选 3 个视频')
    await barOf(page).getByRole('button', { name: '下载' }).click()
    await expect(barOf(page)).toContainText('1 个视频下载失败')
    await expect(barOf(page)).toContainText('其余 2 个已下载')
    expect(saved).toHaveLength(2)
  })

  await test.step('重试后全部存好，文件名是交付视频的名字', async () => {
    await barOf(page).getByRole('button', { name: '重试' }).click()
    await expect(barOf(page).getByRole('status')).toHaveText('已下载 3 个视频')
    expect(new Set(saved).size).toBe(3)
    for (const name of saved) expect(name).toMatch(/_V\d+\.mp4$/)
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(0)
  })
})

test('视频直接拖到行上交付', async ({ page }) => {
  await openTasks(page)
  await openScope(page, '我认领的')
  await expectStage(page, MAKING_NUMBER, '制作中')
  const files = await page.evaluateHandle(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['cut-1'], 'cut.mp4', { type: 'video/mp4' }))
    return transfer
  })
  const button = page.getByRole('button', { name: `上传交付 #${MAKING_NUMBER}` })
  await button.dispatchEvent('dragenter', { dataTransfer: files })
  await button.dispatchEvent('drop', { dataTransfer: files })

  // 放下就展开这一行并开始上传
  await expect(rowOf(page, MAKING_NUMBER)).toHaveAttribute('aria-expanded', 'true')
  await expect(panelOf(page).getByRole('button', { name: '播放 cut.mp4' })).toBeEnabled()
  await panelOf(page).getByRole('button', { name: '提交第 1 版' }).click()
  await expectStage(page, MAKING_NUMBER, '待验收')
})

test('展开靠下的一条后鼠标不动再点一下就收起，列表回到原处', async ({ page }) => {
  await page.setViewportSize({ height: 900, width: 1440 })
  await openTasks(page)
  const row = rowOf(page, UNCLAIMED_NUMBER)
  await row.scrollIntoViewIfNeeded()
  const before = await row.boundingBox()
  if (before === null) throw new Error('列表里没有这一行')
  const x = before.x + before.width / 3
  const y = before.y + before.height / 2
  await page.mouse.click(x, y)
  await expect(panelOf(page)).toBeVisible()
  await expect(panelOf(page).getByRole('button', { name: '认领需求' })).toBeInViewport()
  await page.mouse.click(x, y)
  await expect(panelOf(page)).toBeHidden()
  await expect.poll(async () => (await row.boundingBox())?.y).toBeCloseTo(before.y, 0)
})
