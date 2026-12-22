import { expect, type Page } from '@playwright/test'

/** 列表里的一行，点它在原位展开或收起这张单的面板。 */
export const rowOf = (page: Page, number: string) =>
  page
    .getByRole('list', { name: '需求单' })
    .getByRole('button', { name: new RegExp(`^#${number} `) })

/** 一行里显示的各列内容。 */
export const cellsOf = (page: Page, number: string) =>
  page
    .getByRole('list', { name: '需求单' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: new RegExp(`^#${number} `) }) })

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

/** 制作人在展开的面板里上传一个视频，交付为第 `version` 版。 */
export const deliverVideo = async (page: Page, version: number) => {
  await panelOf(page).getByRole('button', { name: '提交交付物' }).click()
  const dialog = page.getByRole('dialog', { name: '提交交付物' })
  await expect(dialog.getByText(`本次交付为第 ${version} 版`)).toBeVisible()
  await dialog.getByLabel('选择交付视频').setInputFiles({
    buffer: Buffer.from(`cut-${version}`),
    mimeType: 'video/mp4',
    name: 'cut.mp4',
  })
  await dialog.getByRole('button', { name: '确认交付' }).click()
  await expect(dialog).toBeHidden()
}

/** 交付时间线里第 `version` 版的播放按钮。 */
export const playButtonOf = (page: Page, version: number) =>
  versionsOf(page).getByRole('button', { name: new RegExp(`^播放 .*_V${version}\\.mp4$`) })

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
