import { expect, test } from '@playwright/test'
import { login } from '../login'

// 与 server/tests/helpers/full_stack.py 的 REPLY 一致
const REPLY = '已收到，开始为这双鞋写分镜。'

test('对话全链路：首页发消息、收到回复、接着再发一条，刷新后两轮都在', async ({ page }) => {
  const first = '为一双轻便跑鞋写一段分镜'
  const second = '再加一个上脚特写'
  await page.goto('/')
  await login(page, 'requester', 'password-123')

  await page.getByLabel('输入消息').fill(first)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page).toHaveURL(/\/c\//)
  await expect(page.getByText(first, { exact: true })).toBeVisible()
  await expect(page.getByText(REPLY)).toHaveCount(1)

  await page.getByLabel('输入消息').fill(second)
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await expect(page.getByText(second, { exact: true })).toBeVisible()
  await expect(page.getByText(REPLY)).toHaveCount(2)

  await page.reload()
  await expect(page.getByText(first, { exact: true })).toBeVisible()
  await expect(page.getByText(second, { exact: true })).toBeVisible()
  await expect(page.getByText(REPLY)).toHaveCount(2)
})
