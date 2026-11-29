import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  addShot,
  boxOf,
  CAPTIONS_FILE,
  createFinalCut,
  htmlOf,
  isMarkedPlayer,
  mainSavedWith,
  markPlayer,
  openFinalCut,
  previewCaption,
  previewPlayer,
  readyPlayer,
  savedFileOf,
  savedVideoTimings,
  savesWithin,
  type PreviewPlayer,
} from './final-cut'
import { openConversation, pauseMockResponses, releaseMockResponses } from './helpers'

const RUNTIME_FILE = '/hyperframe.runtime.iife.js'
const savedAudioCount = (html: string) => (html.match(/<audio [^>]*>/g) ?? []).length

const runtimeScripts = (player: Locator) =>
  player.evaluate(
    (element: PreviewPlayer, file) =>
      [
        ...(element.iframeElement.contentDocument?.querySelectorAll<HTMLScriptElement>(
          `script[src$="${file}"]`,
        ) ?? []),
      ].map((script) => script.src),
    RUNTIME_FILE,
  )

const addWholeTake = async (page: Page, editor: Locator) => {
  await addShot(page, editor, 1, 1)
  await editor
    .getByRole('group', { name: '画面 1', exact: true })
    .getByRole('button', { name: /^选中：/ })
    .click()
  const whole = mainSavedWith(page, (html) => savedVideoTimings(html)[0]?.duration === 6)
  await editor
    .getByRole('group', { name: '画面 1', exact: true })
    .getByRole('slider', { name: '裁剪结尾' })
    .focus()
  for (let second = 0; second < 6; second += 1) await page.keyboard.press('Shift+ArrowRight')
  await whole
  await page.keyboard.press('Escape')
}

const dragClip = async (page: Page, clip: Locator, dx: number) => {
  const box = await boxOf(clip)
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + dx, y, { steps: 8 })
  await page.mouse.up()
}

test('新建工程、跨源预览与零 CDN、导出下载，切走页签再切回工程和导出都在', async ({ page }) => {
  test.setTimeout(60_000)
  const cdnRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).host === 'cdn.jsdelivr.net') cdnRequests.push(request.url())
  })
  const runtimeRequested = () =>
    page.waitForRequest((request) => new URL(request.url()).pathname.endsWith(RUNTIME_FILE))

  await page.setViewportSize({ width: 1440, height: 900 })
  const panel = await openConversation(page, '夜景延时素材生成')
  await expect(panel.getByRole('tab', { name: 'final-cut', exact: true })).toHaveCount(0)
  const editor = await createFinalCut(panel)
  const transport = editor.getByRole('group', { name: '播放控制' })
  const exportButton = panel.getByRole('button', { name: '导出', exact: true })
  await expect(exportButton).toHaveAttribute('aria-disabled', 'true')

  const previewRuntime = runtimeRequested()
  await addShot(page, editor, 1, 1)
  await previewRuntime
  expect(cdnRequests).toEqual([])
  const player = await readyPlayer(editor)
  const appOrigin = new URL(page.url()).origin
  const previewSrc = await editor
    .getByRole('region', { name: '预览' })
    .locator('iframe')
    .getAttribute('src')
  const previewOrigin = new URL(previewSrc ?? '').origin
  expect(previewOrigin).not.toBe(appOrigin)
  const libraryOf = (origin: string) =>
    new RegExp(`^${origin.replaceAll('.', '\\.')}/hyperframes/[^/]+/`)
  const scripts = await runtimeScripts(player)
  expect(scripts.length).toBeGreaterThan(0)
  for (const src of scripts) expect(src).toMatch(libraryOf(previewOrigin))

  // 悬停元素卡片在同源页面内加载运行库，同样不走 CDN
  const side = editor.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  await side.getByRole('tab', { name: '元素' }).click()
  const card = side.getByRole('list').getByRole('group', { name: /秒$/ }).first()
  const hoverRuntime = runtimeRequested()
  await card.hover()
  await hoverRuntime
  const hoverPlayer = card.locator('hyperframes-player')
  await expect.poll(() => hoverPlayer.evaluate((el: PreviewPlayer) => el.painted)).toBe(true)
  for (const src of await runtimeScripts(hoverPlayer)) expect(src).toMatch(libraryOf(appOrigin))
  await page.mouse.move(0, 0)
  await expect(hoverPlayer).toHaveCount(0)

  await side.getByRole('tab', { name: '镜头' }).click()
  await addShot(page, editor, 3, 2)
  await readyPlayer(editor)
  const seek = transport.getByRole('slider', { name: '播放进度' })
  const reading = (await seek.getAttribute('aria-valuetext')) ?? ''
  expect(reading).not.toContain('/ 00:00.00')

  const playerTime = () => player.evaluate((el: PreviewPlayer) => el.currentTime)
  await transport.getByRole('button', { name: '播放', exact: true }).click()
  await expect.poll(playerTime).toBeGreaterThan(0.2)
  await editor.getByRole('region', { name: '预览' }).click()
  await page.keyboard.press(' ')
  await expect(transport.getByRole('button', { name: '播放', exact: true })).toBeVisible()
  await seek.focus()
  await page.keyboard.press('Home')
  await expect(seek).toHaveAttribute('aria-valuetext', /^00:00\.00 \//)
  await expect.poll(playerTime).toBeLessThan(0.1)

  const exported = page.waitForResponse(
    (response) => response.url().includes('/whole-film/exports') && response.status() === 202,
  )
  await exportButton.click()
  const { exportId } = (await (await exported).json()) as { exportId: string }
  const tiers = page.waitForResponse(
    (response) => response.url().includes(`/generations/${exportId}/enhancements`),
    { timeout: 20_000 },
  )
  const download = panel.getByRole('button', { name: '下载成片' })
  await expect(download).toBeVisible({ timeout: 15_000 })
  await tiers
  const tracked = page.waitForRequest(
    (request) => request.url().includes('/tracking/events') && request.method() === 'POST',
  )
  const fileSaved = page.waitForEvent('download')
  await download.click()
  await page.getByRole('menuitem', { name: '下载成片', exact: true }).click()
  expect((await tracked).postDataJSON()).toMatchObject({ name: 'video.downloaded' })
  expect((await fileSaved).suggestedFilename()).toMatch(/\.mp4$/)

  await panel.getByRole('tab', { name: '分镜' }).click()
  await expect(editor).toBeHidden()
  const reopened = await openFinalCut(panel)
  await expect(panel.getByRole('button', { name: '下载成片' })).toBeVisible()
  await expect(
    reopened.getByRole('group', { name: '播放控制' }).getByRole('slider', { name: '播放进度' }),
  ).toHaveAttribute('aria-valuetext', reading)
  await readyPlayer(reopened)
  expect(cdnRequests).toEqual([])
})

test('热更新直接打进沙箱预览不换播放器：轨道显隐、配乐调音与字幕改字/拖动/撤销', async ({
  page,
}) => {
  test.setTimeout(60_000)
  const sceneFetched: string[] = []
  page.on('request', (request) => {
    if (request.url().includes(`/files/${CAPTIONS_FILE}`)) sceneFetched.push(request.url())
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  const panel = await openConversation(page, '夜景延时素材生成')
  const editor = await createFinalCut(panel)
  await addWholeTake(page, editor)

  const side = editor.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  await side.getByRole('tab', { name: '配乐' }).click()
  const audioAdded = mainSavedWith(page, (html) => savedAudioCount(html) === 1)
  await side
    .getByRole('list', { name: '音频' })
    .getByRole('button', { name: '轻快原声吉他，适合秋季穿搭', exact: true })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: '加到播放头' }).click()
  await audioAdded

  await side.getByRole('tab', { name: '字幕' }).click()
  const captionsTab = side.getByRole('tabpanel', { name: '字幕' })
  const captionCreated = page.waitForRequest(
    (request) => savedFileOf(request, CAPTIONS_FILE)?.includes('>新字幕</div>') === true,
  )
  await captionsTab.getByRole('button', { name: '在播放头处添加字幕' }).click()
  await captionCreated
  await readyPlayer(editor)
  await expect
    .poll(() => previewCaption(editor))
    .toEqual({ text: '新字幕', start: '0', shown: true })
  await markPlayer(editor)

  // 1) 隐藏/显示画面轨：预览 DOM 直接切换 display，不重建播放器
  const picture = previewPlayer(editor).frameLocator('iframe').locator('video').first()
  await editor.getByRole('button', { name: '隐藏画面 1', exact: true }).click()
  await expect(picture).toHaveCSS('display', 'none')
  expect(await isMarkedPlayer(editor)).toBe(true)
  await editor.getByRole('button', { name: '显示画面 1', exact: true }).click()
  await expect(picture).not.toHaveCSS('display', 'none')
  expect(await isMarkedPlayer(editor)).toBe(true)

  // 2) 配乐音色风格：效果链直接打进预览里的 audio
  await editor
    .getByRole('group', { name: '配乐', exact: true })
    .getByRole('button', { name: /^选中：轻快原声吉他/ })
    .click()
  await side.getByRole('tab', { name: '属性' }).click()
  const inspector = editor.getByRole('tabpanel', { name: '属性' })
  await expect(inspector.getByRole('heading', { name: '智能调音' })).toBeVisible()
  await expect(inspector.getByText('正在分析声音')).toHaveCount(0)
  await inspector
    .getByRole('radiogroup', { name: '音色风格' })
    .getByRole('radio', { name: '自然空间' })
    .click()
  await expect
    .poll(() =>
      previewPlayer(editor).evaluate(
        (el: PreviewPlayer) =>
          el.iframeElement.contentDocument?.querySelector('audio')?.getAttribute('data-fx-chain') ??
          '',
      ),
    )
    .toContain('"fromPreset":"room-natural"')
  expect(await isMarkedPlayer(editor)).toBe(true)

  // 3) 暂停保存响应：字幕改字、拖动与撤销均直接从内存补丁打进预览，不回源取工作区场景
  await side.getByRole('tab', { name: '字幕' }).click()
  await pauseMockResponses(page, '/workspace/file')
  await captionsTab.getByRole('textbox', { name: '字幕文字 00:00.00 – 00:02.00' }).fill('新字幕龙')
  await expect
    .poll(() => previewCaption(editor))
    .toEqual({ text: '新字幕龙', start: '0', shown: true })
  const captionBody = editor
    .getByRole('group', { name: '字幕', exact: true })
    .getByRole('group', { name: /^新字幕龙，/ })
    .getByRole('button', { name: /^选中：/ })
  await dragClip(page, captionBody, 60)
  await expect.poll(async () => Number((await previewCaption(editor))?.start)).toBeGreaterThan(0)
  await expect.poll(async () => (await previewCaption(editor))?.shown).toBe(false)
  const undo = editor
    .getByRole('toolbar', { name: '剪辑工具' })
    .getByRole('button', { name: '撤销' })
  await undo.click()
  await undo.click()
  await expect
    .poll(() => previewCaption(editor))
    .toEqual({ text: '新字幕', start: '0', shown: true })
  expect(await isMarkedPlayer(editor)).toBe(true)
  expect(sceneFetched).toEqual([])
  await releaseMockResponses(page, '/workspace/file')
})

test('真实 WebAudio 解码节拍、拖镜头吸附节拍，刷新后读 beats/ 缓存不再解码', async ({ page }) => {
  test.setTimeout(90_000)
  await page.addInitScript(() => {
    const counter = window as unknown as { audioDecodes: number }
    counter.audioDecodes = 0
    window.OfflineAudioContext = class extends OfflineAudioContext {
      override decodeAudioData(...args: Parameters<BaseAudioContext['decodeAudioData']>) {
        counter.audioDecodes += 1
        return super.decodeAudioData(...args)
      }
    }
  })
  const decodes = () =>
    page.evaluate(() => (window as unknown as { audioDecodes: number }).audioDecodes)
  await page.setViewportSize({ width: 1440, height: 900 })
  const editor = await createFinalCut(await openConversation(page, '夜景延时素材生成'))
  const takes = editor
    .getByRole('region', { name: '视频素材区' })
    .getByRole('group', { name: '镜头组 2' })
  await addShot(page, editor, 1, 1)

  const side = editor.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  await side.getByRole('tab', { name: '配乐' }).click()
  const withMusic = mainSavedWith(page, (html) => savedAudioCount(html) === 1)
  const beatFile = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url().includes('/final-cut/files') &&
      (request.postDataJSON() as { path: string }).path.startsWith('beats/'),
  )
  await side
    .getByRole('list', { name: '音频' })
    .getByRole('button', { name: '轻快原声吉他，适合秋季穿搭', exact: true })
    .click({ button: 'right' })
  await page.getByRole('menuitem', { name: '加到播放头' }).click()
  await withMusic
  const marksOf = (where: Locator) =>
    where
      .getByRole('group', { name: '配乐', exact: true })
      .getByRole('group', { name: /^轻快原声吉他，适合秋季穿搭，/ })
      .getByTestId('beat-marks')
  const marks = marksOf(editor)
  await expect(marks).toBeVisible({ timeout: 15_000 })
  expect((await (await beatFile).response())?.status()).toBe(201)
  expect(await decodes()).toBeGreaterThan(0)

  await side.getByRole('tab', { name: '镜头' }).click()
  const row = editor.getByRole('group', { name: '画面 1', exact: true })
  const first = await boxOf(row.getByRole('group').first())
  const lane = await boxOf(row)
  const from = await boxOf(takes.getByRole('button', { name: /^出片 A 镜头 2，/ }))
  const beatXs = await marks
    .locator('span')
    .evaluateAll((spans) => spans.map((span) => span.getBoundingClientRect().left))
  const beatX = beatXs.find((x) => x > first.x + first.width + 40)
  if (beatX === undefined) throw new Error('没有画出节拍')
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 - 10, { steps: 3 })
  await page.mouse.move(beatX + 3, lane.y + lane.height / 2, { steps: 8 })
  await expect(editor.getByTestId('snap-guide')).toBeVisible()
  const dropped = mainSavedWith(page, (html) => savedVideoTimings(html).length === 2)
  await page.mouse.up()
  const placed = savedVideoTimings(htmlOf(await dropped)).find((timing) => timing.start > 0)
  expect(Math.abs((placed?.start ?? 0) * 2 - Math.round((placed?.start ?? 0) * 2))).toBeLessThan(
    0.04,
  )

  await page.reload()
  const reloaded = await openFinalCut(await openConversation(page, '夜景延时素材生成'))
  await expect(marksOf(reloaded)).toBeVisible({ timeout: 15_000 })
  expect(await decodes()).toBe(0)
})

test('外框与编辑器边界：?artifact=final-cut 不抢焦点、对话/侧栏按键与拖文件隔离、折叠工作台暂停预览音视频', async ({
  page,
}) => {
  test.setTimeout(60_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const panel = await openConversation(page, '夜景延时素材生成')
  const editor = await createFinalCut(panel)
  await addShot(page, editor, 1, 1)

  // ?artifact=final-cut 切回页签时不抢对话框焦点
  await panel.getByRole('tab', { name: '分镜', exact: true }).click()
  const input = page.getByLabel('输入消息')
  await input.click()
  await page.keyboard.type('先剪')
  await page.evaluate(() => {
    const url = new URL(window.location.href)
    url.searchParams.set('artifact', 'final-cut')
    window.history.pushState(null, '', url)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(editor.getByRole('toolbar', { name: '剪辑工具' })).toBeVisible()
  await expect(input).toBeFocused()
  await page.keyboard.type('一版')
  await expect(input).toContainText('先剪一版')

  // 选中片段后焦点回到对话框：Delete / Esc 不碰剪辑
  const clip = editor
    .getByRole('group', { name: '画面 1', exact: true })
    .getByRole('button', { name: /^选中：/ })
  await clip.click()
  await expect(clip).toHaveAttribute('aria-pressed', 'true')
  await input.click()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  expect(await savesWithin(page, 600)).toBe(0)
  await expect(clip).toHaveAttribute('aria-pressed', 'true')

  // 侧边栏改名 Esc 与文件拖放互不干扰
  const row = page.getByRole('link', { name: '夜景延时素材生成', exact: true })
  await row.hover()
  await page.getByRole('button', { name: '夜景延时素材生成 的更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
  const rename = page.getByRole('textbox', { name: '重命名 夜景延时素材生成', exact: true })
  await rename.fill('改名中')
  await page.keyboard.press('Escape')
  await expect(rename).toHaveCount(0)
  await expect(clip).toHaveAttribute('aria-pressed', 'true')

  const dataTransfer = await page.evaluateHandle(() => {
    const transfer = new DataTransfer()
    transfer.items.add(new File(['素材'], '拖进编辑器.png', { type: 'image/png' }))
    return transfer
  })
  const overlay = page.getByTestId('composer-drop-overlay')
  await page.getByRole('main').dispatchEvent('dragenter', { dataTransfer })
  await expect(overlay).toBeVisible()
  const side = editor.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
  await side.getByRole('tab', { name: '镜头' }).click()
  const target = editor.getByRole('region', { name: '视频素材区' })
  await target.dispatchEvent('dragover', { dataTransfer })
  await expect(overlay).toBeHidden()
  await target.dispatchEvent('drop', { dataTransfer })
  await expect(page.getByText('拖进编辑器.png', { exact: true })).toHaveCount(0)
  await dataTransfer.dispose()

  // 播放中折叠工作台，真实 iframe 里的音视频随之暂停
  await addShot(page, editor, 2, 2)
  await addShot(page, editor, 3, 3)
  const player = await readyPlayer(editor)
  const handle = await player.elementHandle()
  if (handle === null) throw new Error('预览里没有播放器')
  const sounding = () =>
    handle.evaluate(
      (el: PreviewPlayer) =>
        [...(el.iframeElement.contentDocument?.querySelectorAll('video, audio') ?? [])].filter(
          (media) => !(media as HTMLMediaElement).paused,
        ).length,
    )
  const transport = editor.getByRole('group', { name: '播放控制' })
  await transport.getByRole('button', { name: '播放', exact: true }).click()
  await expect.poll(sounding).toBeGreaterThan(0)
  await panel.hover()
  await panel.getByRole('button', { name: '折叠工作台' }).click()
  await expect(panel).toBeHidden()
  await expect.poll(sounding).toBe(0)
  await page.getByRole('button', { name: '展开工作台' }).click()
  await expect(transport.getByRole('button', { name: '播放', exact: true })).toBeVisible()
})
