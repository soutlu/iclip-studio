import { expect, test } from '@playwright/test'
import { login } from './login'

test.use({ timezoneId: 'America/Los_Angeles' })

test('审计总览与清单：切时间范围同步 URL，切页签共用范围并支持筛选排序展开', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.clock.setFixedTime(new Date('2026-09-23T06:30:00Z'))
  await page.goto('/')
  await login(page, 'governor')
  await page.getByRole('button', { name: '审计', exact: true }).click()

  const main = page.getByRole('main', { name: '审计' })
  await expect(main.getByRole('article', { name: '出片件数' })).toBeVisible()
  await main.getByRole('radio', { name: '今天' }).click()
  await expect(page).toHaveURL('/audit?period=today')
  await expect(main.getByText('环比对比 9月22日（截至 14:30）')).toBeVisible()

  await main.getByRole('button', { name: /^自定义时间范围/ }).click()
  const picker = page.getByRole('dialog', { name: '选择时间范围' })
  await picker.getByRole('button', { name: '9月1日', exact: true }).click()
  await picker.getByRole('button', { name: '9月7日', exact: true }).click()
  await picker.getByRole('button', { name: '应用' }).click()
  await expect(page).toHaveURL('/audit?period=custom&from=2026-09-01&to=2026-09-07')

  await page.getByRole('tab', { name: '清单' }).click()
  await expect(page).toHaveURL('/audit?period=custom&from=2026-09-01&to=2026-09-07&tab=details')
  await expect(main.getByRole('button', { name: '自定义时间范围：9月1日 – 9月7日' })).toBeVisible()

  const executions = main.getByRole('table', { name: '按任务执行次数' })
  await main.getByRole('button', { name: '按人筛选' }).click()
  await page.getByRole('menuitemradio', { name: 'lin.xia' }).click()
  await expect(page).toHaveURL(
    '/audit?period=custom&from=2026-09-01&to=2026-09-07&tab=details&userName=lin.xia',
  )
  const tokens = executions.getByRole('columnheader', { name: 'token 消耗' })
  await tokens.getByRole('button').click()
  await expect(tokens).toHaveAttribute('aria-sort', 'descending')

  const row = executions.getByRole('row').nth(1)
  await row.getByRole('cell').nth(4).click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expect(main.getByRole('list', { name: '按模型用量' })).toBeVisible()
})
