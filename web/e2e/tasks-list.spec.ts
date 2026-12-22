import { expect, test, type Page } from '@playwright/test'
import { login } from './login'
import { expectStage, openScope, panelOf, rowOf } from './tasks'

// 演示数据：#10002 测试用户在制作，还没交付过；#10003 测试用户提交、已开始制作；#10010 测试用户提交、
// 周宁认领、还没开始；#10014 与 #10015 是测试用户的草稿
const MAKING_NUMBER = '10002'
const STARTED_NUMBER = '10003'
const CLAIMED_NUMBER = '10010'
const UNCLAIMED_NUMBER = '10011'

const barOf = (page: Page) => page.getByRole('region', { name: '批量操作' })
const pickOf = (page: Page, number: string) =>
  page.getByRole('checkbox', { name: `选择 #${number}` })

const openTasks = async (page: Page) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '需求单', exact: true }).click()
  await expect(page).toHaveURL(/\/tasks/)
}

test('多选撤回到草稿箱，再在草稿箱里全选删除；已开始制作的选不了', async ({ page }) => {
  await openTasks(page)

  await test.step('选中一条撤回，它离开列表进了草稿箱', async () => {
    await openScope(page, '我提交的')
    await page.getByRole('button', { name: '选择', exact: true }).click()
    await expect(pickOf(page, STARTED_NUMBER)).toHaveCount(0)
    await expect(rowOf(page, STARTED_NUMBER)).toBeDisabled()
    await expect(barOf(page)).toContainText('选择要处理的需求')
    // 多选时点整行就是勾选，不展开
    await rowOf(page, CLAIMED_NUMBER).click()
    await expect(pickOf(page, CLAIMED_NUMBER)).toBeChecked()
    await expect(panelOf(page)).toBeHidden()
    await expect(barOf(page)).toContainText('已选 1 条')
    await expect(barOf(page)).toContainText('周宁已认领')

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
