import { expect, type Page } from '@playwright/test'

/** 列表里的一行，点它在原位展开或收起这张单的面板。 */
export const rowOf = (page: Page, number: string) =>
  page
    .getByRole('list', { name: '需求单' })
    .getByRole('button', { name: new RegExp(`^#${number} `) })

/** 展开的那张单的面板，同时只有一张。 */
export const panelOf = (page: Page) => page.getByRole('region', { name: '需求详情' })

/** 状态写在行上，是行名字的最后一段。 */
export const expectStage = (
  page: Page,
  number: string,
  stage: string,
  options?: { timeout: number },
) => expect(rowOf(page, number)).toHaveAccessibleName(new RegExp(` ${stage}$`), options)

/** 交付时间线里逐版的条目，从旧到新。 */
export const versionsOf = (page: Page) =>
  panelOf(page).getByRole('list', { name: '交付时间线' }).getByRole('listitem')

export const openScope = async (page: Page, scope: string) => {
  await page
    .getByRole('tablist', { name: '需求单范围' })
    .getByRole('tab', { name: new RegExp(`^${scope}`) })
    .click()
  await expect(page.getByRole('tab', { name: new RegExp(`^${scope}`) })).toHaveAttribute(
    'aria-selected',
    'true',
  )
}
