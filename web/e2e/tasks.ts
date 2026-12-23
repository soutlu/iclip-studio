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

/** 面板里的时间轴：各步的时刻和人名。 */
export const stepsOf = (page: Page) => panelOf(page).getByRole('list', { name: '进度' })

/** 面板左边的交付视频，默认是最新一版。 */
export const deliveryOf = (page: Page) => panelOf(page).getByRole('region', { name: '交付视频' })

/** 第 `version` 版收到的修改意见。 */
export const feedbackOf = (page: Page, version: number) =>
  panelOf(page).getByRole('note', { name: `第 ${version} 版的修改意见` })

/** 返工过的单列出的各版，新的在前；没返工过时没有。 */
export const historyOf = (page: Page) =>
  panelOf(page).getByRole('list', { name: '各版交付' }).getByRole('listitem')

/** 制作人在展开的面板里上传一个视频，交付为第 `version` 版。 */
export const deliverVideo = async (page: Page, version: number) => {
  const chooser = page.waitForEvent('filechooser')
  await panelOf(page)
    .getByRole('button', { name: version === 1 ? '上传交付视频' : `上传第 ${version} 版` })
    .click()
  await (
    await chooser
  ).setFiles({
    buffer: Buffer.from(`cut-${version}`),
    mimeType: 'video/mp4',
    name: 'cut.mp4',
  })
  await panelOf(page)
    .getByRole('button', { name: `提交第 ${version} 版` })
    .click()
  await expect(page.getByText(`已提交第 ${version} 版`)).toBeVisible()
}

/** 面板左边正看着第 `version` 版时，它的播放按钮。 */
export const playButtonOf = (page: Page, version: number) =>
  deliveryOf(page).getByRole('button', { name: new RegExp(`^播放 .*_V${version}\\.mp4$`) })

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
