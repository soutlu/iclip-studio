import { expect, type Locator, type Page, test } from '@playwright/test'
import { pasteInto } from './helpers'
import { login } from './login'
import { rowOf } from './tasks'

type LibraryTab = '成片素材' | '灵感库' | '音频库' | '爆款素材库' | '成片'

const openLibrary = async (page: Page, tab: LibraryTab, user = 'tester') => {
  await page.goto('/')
  await login(page, user)
  await page.getByRole('button', { name: '资料库' }).click()
  await switchTab(page, tab)
  return page.getByRole('main', { name: '资料库' })
}

const switchTab = async (page: Page, tab: LibraryTab) => {
  const target = page.getByRole('tab', { name: tab, exact: true })
  await target.click()
  await expect(target).toHaveAttribute('aria-selected', 'true')
}

const referenceDetail = (page: Page, main: Locator) => ({
  detail: page.getByRole('dialog').filter({ has: page.getByRole('region', { name: '播放' }) }),
  open: (name: string) =>
    main
      .getByRole('article', { name })
      .getByRole('button', { name: /查看详情/ })
      .click(),
})

const videoTransfer = (page: Page, name: string) =>
  page.evaluateHandle((fileName) => {
    const transfer = new DataTransfer()
    // 内容相同会被当成同一条参考视频，所以用文件名当内容
    transfer.items.add(new File([fileName], fileName, { type: 'video/mp4' }))
    return transfer
  }, name)

test('从侧栏进资料库，按画幅与关键词筛，筛选留在地址里，退回还原', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()

  const main = page.getByRole('main', { name: '资料库' })
  await expect(main.getByRole('article', { name: '跑鞋手持展示' })).toBeVisible()
  await expect(main.getByText('共 6 条')).toBeVisible()

  await main.getByRole('radio', { name: '横版' }).click()
  await expect(main.getByText('找到 2 条')).toBeVisible()
  await expect(page).toHaveURL(/orientation=landscape/)

  await main.getByRole('button', { name: '清除' }).click()
  await main.getByRole('combobox', { name: '搜索脚本' }).fill('滑板')
  await expect(main.getByRole('article')).toHaveCount(1)
  await expect(page).toHaveURL(/q=/)

  await page.getByRole('button', { name: '需求单' }).click()
  await expect(page).toHaveURL('/tasks')
  await page.goBack()
  await expect(main.getByRole('combobox', { name: '搜索脚本' })).toHaveValue('滑板')
  await expect(main.getByRole('article', { name: '滑板女孩 · 厚底靴街拍' })).toBeVisible()
})

test('点卡片看详情，详情在地址里；双击视频接着放大看，Esc 与浏览器返回都关掉详情、留在列表', async ({
  page,
}) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()

  const main = page.getByRole('main', { name: '资料库' })
  const title = '滑板女孩 · 厚底靴街拍'
  const open = main.getByRole('button', { name: `查看详情：${title}` })
  const viewer = page.getByRole('dialog', { name: title })

  await open.click()
  await expect(
    viewer.getByRole('radiogroup', { name: '该镜头组的版本' }).getByRole('radio'),
  ).toHaveCount(6)
  await expect(page).toHaveURL(/video=/)

  // 放大层与详情同名，打开后按名字会找到放大层，所以详情里的视频按先后取
  const video = page.locator('video').first()
  const at = (target: typeof video) => target.evaluate((el: HTMLVideoElement) => el.currentTime)
  const paused = (target: typeof video) => target.evaluate((el: HTMLVideoElement) => el.paused)
  await expect.poll(() => at(video)).toBeGreaterThan(0.5)
  await video.dblclick()
  const large = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: '关闭预览' }) })
  await expect.poll(() => at(large.locator('video'))).toBeGreaterThan(0.5)
  expect(await paused(video)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(large).toHaveCount(0)
  await expect(viewer).toBeVisible()

  await viewer.getByRole('button', { name: '下一条' }).click()
  await expect(page.getByRole('dialog', { name: '童鞋海边亲子' })).toBeVisible()
  await page.keyboard.press('ArrowLeft')
  await expect(viewer).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()
  await expect(page).toHaveURL('/library')
  await expect(open).toBeFocused()

  await open.click()
  await expect(viewer).toBeVisible()
  await page.goBack()
  await expect(viewer).toBeHidden()
  await expect(page).toHaveURL('/library')
})

test('在详情或放大层的视频上点右键，都能从菜单下载，并记下这次下载', async ({ page }) => {
  const main = await openLibrary(page, '成片素材')
  await main.getByRole('button', { name: '查看详情：滑板女孩 · 厚底靴街拍' }).click()

  const saveByRightClick = async (video: Locator) => {
    const tracked = page.waitForRequest(
      (request) => request.url().includes('/tracking/events') && request.method() === 'POST',
    )
    const saved = page.waitForEvent('download')
    await video.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '下载视频' }).click()
    expect((await tracked).postDataJSON()).toMatchObject({ name: 'video.downloaded' })
    expect((await saved).suggestedFilename()).toMatch(/\.mp4$/)
  }

  const video = page.locator('video').first()
  await saveByRightClick(video)
  await video.dblclick()
  const large = page
    .getByRole('dialog')
    .filter({ has: page.getByRole('button', { name: '关闭预览' }) })
  await saveByRightClick(large.locator('video'))
  await expect(large).toBeVisible()
})

test('划过卡片按镜头看；点镜头条从那一镜播起；按人筛是搜索框里的小标签', async ({ page }) => {
  const main = await openLibrary(page, '成片素材')
  const title = '滑板女孩 · 厚底靴街拍'
  const card = main.getByRole('article', { name: title })
  await expect(card).toContainText('开场，全景')

  const open = card.getByRole('button', { name: `查看详情：${title}` })
  const width = await open.evaluate((el) => el.clientWidth)
  await open.hover({ position: { x: width * 0.4, y: 40 } })
  await expect(card).toContainText('她把滑板竖抱在身前')
  await card.getByRole('button', { name: '从镜头 3 播放' }).click()
  const viewer = page.getByRole('dialog', { name: title })
  const video = viewer.locator('video').first()
  await expect
    .poll(() => video.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(1.8)
  await page.keyboard.press('Escape')
  await expect(viewer).toBeHidden()

  await page.keyboard.press('/')
  const search = main.getByRole('combobox', { name: '搜索脚本' })
  await expect(search).toBeFocused()
  await page.keyboard.type('nora')
  await page.getByRole('option', { name: 'Nora.Ho' }).click()
  await expect(page).toHaveURL(/userName=Nora\.Ho/)
  await expect(main.getByRole('article')).toHaveCount(1)
  await expect(search).toHaveValue('')
  await search.press('Backspace')
  await expect(main.getByText('共 6 条')).toBeVisible()
})

test('资料库切到灵感库，页签与标签筛选都在地址里，跳走退回还原', async ({ page }) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()

  const videosTab = page.getByRole('tab', { name: '成片素材' })
  await videosTab.focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: '灵感库' })).toHaveAttribute('aria-selected', 'true')
  await expect(page).toHaveURL(/tab=references/)

  const main = page.getByRole('main', { name: '资料库' })
  await main.getByRole('button', { name: '内容结构：内容结构' }).click()
  await page
    .getByRole('dialog', { name: '选择内容结构' })
    .getByRole('option', { name: /开箱测评型/ })
    .click()
  await expect(main.getByText('找到 2 条')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/tags=/)

  await page.getByRole('button', { name: '需求单' }).click()
  await expect(page).toHaveURL('/tasks')
  await page.goBack()
  await expect(page.getByRole('tab', { name: '灵感库' })).toHaveAttribute('aria-selected', 'true')
  await expect(main.getByRole('button', { name: '内容结构：开箱测评型' })).toBeVisible()
  await expect(main.getByText('找到 2 条')).toBeVisible()
})

test('灵感库做同款跳回首页并带入视频附件，用户确认前不创建任务，取消后保留草稿文字', async ({
  page,
}) => {
  await page.goto('/')
  await login(page, 'tester')
  await page.getByRole('button', { name: '资料库' }).click()
  await page.getByRole('tab', { name: '灵感库' }).click()
  const name = 'TikTok · 短靴 · 卫衣 · 裤子 · 户外/公园散步 · 动态上身展示'
  await page
    .getByRole('article', { name })
    .getByRole('button', { name: /查看详情/ })
    .click()
  const dialog = page.getByRole('dialog', { name })
  const source = await dialog.locator('video').first().getAttribute('src')
  if (source === null) throw new Error('参考视频缺少播放地址')
  const writes: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST') writes.push(request.url())
  })
  await dialog.getByRole('button', { name: '做同款' }).click()
  await expect(page).toHaveURL('/')
  await expect(page.getByRole('heading', { name: '做同款' })).toBeAttached()
  const editor = page.getByRole('textbox', { name: '输入消息' })
  await expect(editor.getByText('参考视频', { exact: true })).toHaveCount(1)
  await expect(editor).not.toContainText(source)
  await expect(editor).toBeFocused()
  await page.getByRole('button', { name: '换产品' }).click()
  await page.keyboard.type('黑色跑鞋')
  await expect(editor).toContainText('把产品换成黑色跑鞋')
  expect(writes).toEqual([])
  await page.getByRole('button', { name: '不做同款' }).click()
  await expect(page.getByRole('heading', { name: 'iClip' })).toBeAttached()
  await expect(editor.getByText('参考视频', { exact: true })).toHaveCount(0)
  await expect(editor).toContainText('把产品换成黑色跑鞋')
})

test('灵感库上传：选文件、在页面上粘贴、拖进来都能加，不是视频的不收，拆解打标完自己换成标签名', async ({
  page,
}) => {
  test.slow()
  const main = await openLibrary(page, '灵感库')
  await expect(main.getByText('共 13 条')).toBeVisible()

  const chooser = page.waitForEvent('filechooser')
  await main.getByRole('button', { name: '上传视频' }).click()
  await (
    await chooser
  ).setFiles([
    { buffer: Buffer.from('picked'), mimeType: 'video/mp4', name: '选的.mp4' },
    { buffer: Buffer.from('png'), mimeType: 'image/png', name: '图片.png' },
  ])
  await expect(page.getByText('仅支持 MP4 或 MOV 视频，其他文件无法上传')).toBeVisible()
  await expect(main.getByText('共 14 条')).toBeVisible()

  await pasteInto(page.locator('body'), await videoTransfer(page, '粘贴的.mp4'))
  await expect(main.getByText('共 15 条')).toBeVisible()

  // 光标在搜索框里时，粘贴归搜索框，不当成上传
  await pasteInto(
    main.getByRole('combobox', { name: '搜索拆解' }),
    await videoTransfer(page, '贴进搜索框的.mp4'),
  )

  const dropped = await videoTransfer(page, '拖来的.mp4')
  await main.dispatchEvent('dragenter', { dataTransfer: dropped })
  await expect(page.getByText('松开鼠标上传视频')).toBeVisible()
  await main.dispatchEvent('drop', { dataTransfer: dropped })
  await expect(page.getByText('松开鼠标上传视频')).toBeHidden()
  await expect(main.getByText('共 16 条')).toBeVisible()

  await expect(
    main.getByRole('article', { name: '拖鞋 · 居家/日常放松 · 标准开箱流程' }),
  ).toHaveCount(3, { timeout: 15_000 })
})

test('灵感库详情：改标签、改拆解都存得住，重新打标只重写 AI 标签', async ({ page }) => {
  test.slow()
  const main = await openLibrary(page, '灵感库')
  const { detail, open } = referenceDetail(page, main)
  const tagsOf = (dimension: string) => detail.getByRole('group', { name: dimension, exact: true })
  await open('TikTok · 短靴 · 卫衣 · 裤子 · 户外/公园散步 · 动态上身展示')

  await detail.getByText('卫衣', { exact: true }).hover()
  await detail.getByRole('button', { name: '移除卫衣' }).click()
  await expect(tagsOf('品类')).not.toContainText('卫衣')
  await detail.getByRole('button', { name: '添加平台&渠道' }).click()
  await page
    .getByRole('dialog', { name: '添加平台&渠道' })
    .getByRole('checkbox', { name: 'DTC' })
    .click()
  await page.keyboard.press('Escape')
  await expect(tagsOf('平台&渠道')).toContainText('DTC')

  await expect(detail.getByText('一首中速的电子流行乐')).toHaveCount(0)
  await detail.getByRole('button', { name: /^镜头 2，/ }).click()
  await expect(detail.getByRole('button', { name: /^镜头 2，/ })).toHaveAttribute(
    'aria-current',
    'step',
  )
  await expect(detail.getByText('镜头语言')).toBeVisible()

  await detail.getByRole('button', { name: '编辑', exact: true }).click()
  await detail.getByRole('textbox', { name: '拆解' }).fill('# 改过的拆解\n\n先拍鞋底，再拍上脚')
  await detail.getByRole('button', { name: '保存', exact: true }).click()
  await expect(detail.getByRole('heading', { name: '改过的拆解' })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await switchTab(page, '音频库')
  await switchTab(page, '灵感库')
  await open('DTC · TikTok · 短靴 · 裤子 · 户外/公园散步 · 动态上身展示')
  await expect(detail.getByText('先拍鞋底，再拍上脚')).toBeVisible()

  await detail.getByRole('button', { name: '重新打标' }).click()
  await expect(
    detail.getByRole('group', { name: '重写品类、场景、内容结构的标签，含手动修改' }),
  ).toBeVisible()
  await detail.getByRole('button', { name: '重新打标' }).click()
  await expect(detail.getByText('打标中')).toBeVisible()
  await expect(tagsOf('内容结构')).toContainText('标准开箱流程', { timeout: 10_000 })
  await expect(tagsOf('品类')).not.toContainText('短靴')
  await expect(tagsOf('平台&渠道')).toContainText('DTC')
})

test('灵感库详情：选模型试生成，换模型再生成一次替换掉，墙上显示角标，再从资料库移除', async ({
  page,
}) => {
  test.slow()
  const main = await openLibrary(page, '灵感库')
  const { detail, open } = referenceDetail(page, main)
  const title = 'TikTok · 短靴 · 卫衣 · 裤子 · 户外/公园散步 · 动态上身展示'
  const card = main.getByRole('article', { name: title })
  await expect(card.getByRole('img', { name: '试生成' })).toHaveCount(0)
  await open(title)

  const section = detail.getByRole('region', { name: '试生成' })
  const player = detail.getByRole('group', { name: '播放器：试生成' })
  const generateWith = async (model: string) => {
    await detail.getByRole('button', { name: /^视频模型：/ }).click()
    await page.getByRole('menuitemradio', { name: model }).click()
    await detail.getByRole('button', { name: '生成', exact: true }).click()
    await expect(detail.getByText(/^试生成中/)).toBeVisible()
    await expect(player).toBeVisible({ timeout: 15_000 })
    await expect(detail.getByText(`· ${model} 480p`)).toBeVisible()
    await expect(section.getByRole('paragraph').filter({ hasText: model })).toBeVisible()
  }
  await generateWith('Wan3')
  await generateWith('HappyWan')
  await expect(section.getByRole('paragraph').filter({ hasText: 'Wan3' })).toHaveCount(0)

  await page.keyboard.press('Escape')
  await expect(detail).toBeHidden()
  await expect(card.getByRole('img', { name: '试生成', exact: true })).toBeVisible()
  await open(title)

  await detail.getByRole('button', { name: '从资料库移除' }).click()
  await detail.getByRole('button', { name: '移除', exact: true }).click()
  await expect(detail).toBeHidden()
  await expect(main.getByText('共 12 条')).toBeVisible()
})

test('管理标签：加标签和小类、写说明、改名、拖动排序、删除，灵感库的筛选跟着变', async ({
  page,
}) => {
  const main = await openLibrary(page, '灵感库', 'governor')
  await main.getByRole('button', { name: '管理标签' }).click()
  const admin = page.getByRole('region', { name: '管理标签' })
  const dimensions = admin.getByRole('navigation', { name: '维度' }).getByRole('button')
  const openDimension = (name: string) => dimensions.filter({ hasText: name }).click()
  const action = async (tag: string, name: string) => {
    await admin.getByRole('button', { name: `管理${tag}`, exact: true }).click()
    await page.getByRole('menuitem', { name }).click()
  }

  await openDimension('场景')
  await admin.getByRole('textbox', { name: '场景的新标签' }).fill('海边度假')
  await page.keyboard.press('Enter')
  await admin.getByRole('button', { name: '给海边度假添加小类' }).click()
  const child = admin.getByRole('textbox', { name: '海边度假的新小类' })
  await expect(child).toBeFocused()
  await child.fill('沙滩')
  await child.press('Enter')
  await expect(child).toHaveValue('')
  await child.fill('步道')
  await child.press('Enter')
  await expect(admin.getByRole('button', { name: '管理步道' })).toBeVisible()
  await child.press('Escape')
  await expect(child).toHaveCount(0)

  await admin.getByRole('button', { name: '给海边度假添加说明' }).click()
  await page.keyboard.type('画面里能看到海或沙滩')
  await page.keyboard.press('Enter')
  await expect(admin.getByRole('button', { name: '编辑说明：画面里能看到海或沙滩' })).toBeVisible()

  const siblings = admin
    .getByRole('list', { name: '海边度假的小类' })
    .getByRole('button', { name: /^重命名/ })
  await expect(siblings).toHaveText(['沙滩', '步道'])
  const grip = admin.getByTestId('grip-步道')
  await grip.hover()
  await page.mouse.down()
  const target = await admin.getByTestId('grip-沙滩').boundingBox()
  if (target === null) throw new Error('「沙滩」没有拖动手柄')
  await page.mouse.move(target.x + 10, target.y + 4, { steps: 8 })
  await page.mouse.up()
  await expect(siblings).toHaveText(['步道', '沙滩'])

  await main.getByRole('textbox', { name: '搜索标签名称' }).fill('tiktok')
  await expect(dimensions).toHaveText([/^平台&渠道/])
  await action('TikTok', '删除')
  const remove = page.getByRole('dialog', { name: '删除「TikTok」' })
  await expect(remove).toContainText('灵感库 1 条')
  await remove.getByRole('button', { name: '删除', exact: true }).click()
  await expect(main.getByText('未找到「tiktok」相关的标签')).toBeVisible()
  await main.getByRole('button', { name: '清除搜索' }).click()

  await openDimension('内容结构')
  await admin.getByRole('button', { name: '重命名内容结构' }).click()
  await admin.getByRole('textbox', { name: '内容结构的新名称' }).fill('视频结构')
  await page.keyboard.press('Enter')
  await openDimension('品类')
  await action('品类', '上移')
  await expect(dimensions).toHaveText([
    /^品牌/,
    /^品类/,
    /^平台&渠道/,
    /^场景/,
    /^视频结构/,
    '添加维度',
  ])

  await openDimension('平台&渠道')
  await admin.getByRole('button', { name: '在灵感库中查看带「INS」的 1 条视频' }).click()
  await expect(admin).toHaveCount(0)
  await expect(main.getByRole('article')).toHaveCount(1)
  await main.getByRole('button', { name: '清除', exact: true }).click()
  await expect(main.getByRole('button', { name: '视频结构：视频结构' })).toBeVisible()
  await expect(
    main.getByRole('article', { name: '短靴 · 卫衣 · 裤子 · 户外/公园散步 · 动态上身展示' }),
  ).toBeVisible()
  await main.getByRole('button', { name: '场景：场景' }).click()
  const scenes = page.getByRole('dialog', { name: '选择场景' })
  await expect(scenes.getByRole('checkbox', { name: /沙滩/ }).last()).toBeVisible()
  await expect(scenes).toContainText('画面里能看到海或沙滩')
})

test('爆款素材库：达标的成片按倍数排好，新账号的片子没有倍数；换到成片页签能看到全部验收过的片子', async ({
  page,
}) => {
  const main = await openLibrary(page, '爆款素材库')
  await expect(main.getByText('共 2 条')).toBeVisible()
  await expect(main.getByText('播放达到账号平时的 5 倍后自动收录')).toBeVisible()
  const cards = main.getByRole('article')
  await expect(cards.nth(0)).toContainText(/\d 倍/)
  await expect(cards.nth(0)).toContainText('#10006 · V2')
  await expect(cards.nth(1)).toContainText('#10018 · V1')
  await expect(cards.nth(1)).not.toContainText('倍')

  await cards
    .nth(0)
    .getByRole('button', { name: /查看成片/ })
    .click()
  await expect(page).toHaveURL(/film=/)
  await expect(page.getByRole('dialog').getByRole('group', { name: '发布情况' })).toContainText(
    /播放是账号平时的 \d+ 倍/,
  )
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/tab=hit-cases$/)

  await main.getByRole('combobox', { name: '搜索爆款素材' }).fill('10018')
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText('#10018')

  await switchTab(page, '成片')
  await expect(main.getByText('共 6 条')).toBeVisible()
})

test('音频库：添加一条音色，按几个语种筛，点配乐的波形试听并下载，改资料，再移除', async ({
  page,
}) => {
  const main = await openLibrary(page, '音频库')
  const voices = main.getByRole('list', { name: '音色' })
  const row = (title: string) => voices.getByRole('listitem').filter({ hasText: title })
  await expect(voices.getByRole('listitem')).toHaveCount(3)

  await main.getByRole('button', { name: '添加音频' }).click()
  const add = page.getByRole('dialog', { name: '添加音频' })
  await add
    .getByLabel('选择音频文件')
    .setInputFiles({ buffer: Buffer.from('mp3'), mimeType: 'audio/mpeg', name: 'Gravity.mp3' })
  await expect(add.getByRole('textbox', { name: '名称' })).toHaveValue('Gravity')
  await add.getByRole('radio', { name: '男声' }).click()
  await add.getByRole('button', { name: '添加', exact: true }).click()
  await expect(add).toBeHidden()
  await expect(voices.getByRole('listitem')).toHaveCount(4)
  await expect(row('Gravity')).toContainText('男声')

  const locales = main.getByRole('toolbar', { name: '语种' })
  await locales.getByRole('button', { name: 'English' }).click()
  await expect(voices.getByRole('listitem')).toHaveCount(1)
  await locales.getByRole('button', { name: 'Deutsch' }).click()
  await expect(voices.getByRole('listitem')).toHaveCount(2)

  await main.getByRole('radio', { name: /^配乐/ }).click()
  const music = main.getByRole('listitem').filter({ hasText: '城市夜景氛围' })
  await music.getByTitle('点击从这里试听').click()
  const player = page.getByRole('region', { name: '试听：城市夜景氛围' })
  await expect
    .poll(async () => Number(await player.getByRole('slider').getAttribute('aria-valuenow')))
    .toBeGreaterThanOrEqual(14)
  const downloading = page.waitForEvent('download')
  await music.getByRole('button', { name: '下载：城市夜景氛围' }).click()
  expect((await downloading).suggestedFilename()).toBe('城市夜景氛围.wav')
  await player.getByRole('button', { name: '暂停' }).click()
  await expect(player.getByRole('button', { name: '播放' })).toBeVisible()
  await player.getByRole('button', { name: '关闭试听' }).click()
  await expect(player).toBeHidden()

  // 换类型会清掉语种筛选，所以回到音色时全部列出
  await main.getByRole('radio', { name: /^音色/ }).click()
  await expect(voices.getByRole('listitem')).toHaveCount(4)

  await row('Gravity').getByRole('button', { name: '更多操作：Gravity' }).click()
  await page.getByRole('menuitem', { name: '修改' }).click()
  const edit = page.getByRole('dialog', { name: '修改「Gravity」' })
  await edit.getByRole('textbox', { name: '一句话风格描述' }).fill('低沉有力，适合预告片')
  await edit.getByRole('radio', { name: '中性' }).click()
  await edit.getByRole('button', { name: '保存' }).click()
  await expect(edit).toBeHidden()

  await switchTab(page, '灵感库')
  await switchTab(page, '音频库')
  await expect(row('Gravity')).toContainText('低沉有力，适合预告片')
  await expect(row('Gravity')).toContainText('中性')
  await row('Gravity').getByRole('button', { name: '更多操作：Gravity' }).click()
  await page.getByRole('menuitem', { name: '移除' }).click()
  await page
    .getByRole('dialog', { name: '移除「Gravity」' })
    .getByRole('button', { name: '移除', exact: true })
    .click()
  await expect(voices.getByRole('listitem')).toHaveCount(3)
})

test('成片：每张需求单只出最后验收的那一版，下载存成交付的文件名，来源能回到需求单', async ({
  page,
}) => {
  const main = await openLibrary(page, '成片')
  const card = main.getByRole('article', { name: /_10006_US$/ })
  await expect(card).toHaveCount(1)
  await expect(card).toContainText('#10006 · V2')
  // 待验收的单还没有验收过的版本
  await expect(main.getByRole('article', { name: /_10012_US$/ })).toHaveCount(0)

  await card.getByRole('button', { name: /查看成片/ }).click()
  const viewer = page.getByRole('dialog')
  const download = page.waitForEvent('download')
  await viewer.getByRole('button', { name: '下载视频' }).click()
  expect((await download).suggestedFilename()).toContain('_10006_US_V2.')

  await viewer.getByRole('link', { name: '需求单 #10006' }).click()
  await expect(page).toHaveURL(/\/tasks\?task=/)
  await expect(rowOf(page, '10006')).toHaveAttribute('aria-expanded', 'true')
})
