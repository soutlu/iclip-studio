import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  canvasPng,
  openConversation,
  pasteInto,
  pauseMockResponses,
  pngTransfer,
  releaseMockResponses,
} from './helpers'

const FILM = '穿搭种草 · 12 秒'
const SHOT_3 = '低机位脚部特写，镜头缓慢左移。画面只有她的小腿和鞋，她在水泥地面上向前走。'

test.use({ viewport: { height: 900, width: 1440 } })

const caretToEnd = async (page: Page, editor: Locator) => {
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('ArrowRight')
}

// 假后端的数据只在这次打开的页面里，刷新会清空；换到别的对话再回来，读到的就是后端存下的内容
const leaveAndReturn = async (page: Page) => {
  await page.getByRole('link', { name: '夜景延时素材生成', exact: true }).click()
  await expect(page.getByRole('button', { name: /金发女生/ })).toHaveCount(0)
  await page.getByRole('link', { name: FILM, exact: true }).click()
  await expect(page.getByRole('button', { name: /金发女生/ }).first()).toBeVisible()
}

test('制作页：给缺图的场景生图并选用，改完字直接出片，素材片做好后点开播放', async ({ page }) => {
  test.setTimeout(60_000)
  const panel = await openConversation(page, FILM)
  const bar = panel.getByRole('group', { name: '出片工具栏' })
  const generate = bar.getByRole('button', { name: '生成第 1 组' })
  const missing = bar.getByText('1 张参考图尚未选用')
  await expect(missing).toBeVisible()
  await expect(generate).toBeDisabled()

  // 镜头 1 的画面要用到场景图，场景图没选用时生不了
  await panel.getByRole('button', { name: '镜头 1', exact: true }).click()
  const shot1 = panel.getByRole('region', { name: '镜头 1的生图描述' })
  await expect(shot1.getByRole('button', { name: '生成图片' })).toBeDisabled()
  await shot1.getByRole('button', { name: /^在舞台查看涂鸦滑板场/ }).click()

  const scene = panel.getByRole('region', { name: '涂鸦滑板场的生图描述' })
  await scene.getByRole('button', { name: '生成图片' }).click()
  await expect(panel.getByRole('status', { name: /^生成中/ })).toBeVisible()
  await panel.getByRole('button', { name: '选用该图片' }).click({ timeout: 20_000 })
  await expect(missing).toBeHidden()
  await panel.getByRole('button', { name: '镜头 1', exact: true }).click()
  await expect(shot1.getByRole('button', { name: '生成图片' })).toBeEnabled()

  await bar.getByRole('button', { name: '画幅' }).click()
  await page
    .getByRole('menu', { name: '画幅' })
    .getByRole('menuitemradio', { name: /^16:9/ })
    .click()
  await expect(bar.getByRole('button', { name: '画幅' })).toHaveText('16:9')

  // 字还没自动保存就点生成：先存字，再出片
  const shot3 = panel.getByRole('textbox', { name: '镜头 3的描述' })
  await caretToEnd(page, shot3)
  await page.keyboard.type('她停下来。')
  await generate.click()
  const takes = panel.getByRole('region', { name: '本组素材片' })
  await expect(takes.getByRole('button', { name: /的素材片，生成中$/ })).toBeVisible()
  await takes.getByRole('button', { name: /的素材片$/ }).click({ timeout: 20_000 })
  await expect(panel.locator('video')).toBeVisible()

  await leaveAndReturn(page)
  await expect(shot3).toHaveText(`${SHOT_3}她停下来。`)
  await expect(takes.getByRole('button', { name: /的素材片$/ })).toBeVisible()
})

test('制作页：改字自动保存，保存途中撤销、刚改完就离开，回来都是最后的样子', async ({ page }) => {
  const panel = await openConversation(page, FILM)
  const shot3 = panel.getByRole('textbox', { name: '镜头 3的描述' })
  const saved = panel.getByRole('status').filter({ hasText: '已保存' })
  const copy = panel.getByRole('button', { name: '复制镜头 3' })
  const saving = () => page.waitForRequest((request) => request.url().endsWith('/film/text'))

  await pauseMockResponses(page, '/film/text')
  const sent = saving()
  await caretToEnd(page, shot3)
  await page.keyboard.type('写错了')
  await sent
  await expect(copy).toBeDisabled()
  await page.keyboard.press('ControlOrMeta+z')
  await expect(shot3).toHaveText(SHOT_3)
  const again = saving()
  await releaseMockResponses(page, '/film/text')
  await again
  await expect(saved).toBeVisible()
  await expect(copy).toBeEnabled()
  await leaveAndReturn(page)
  await expect(shot3).toHaveText(SHOT_3)

  await caretToEnd(page, shot3)
  await page.keyboard.type('她停下来。')
  await leaveAndReturn(page)
  await expect(shot3).toHaveText(`${SHOT_3}她停下来。`)

  const line = panel.getByRole('textbox', { name: '镜头 4 旁白的台词' })
  await line.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Backspace')
  await expect(panel.getByRole('alert')).toHaveText(/台词不能是空的/)
  await page.keyboard.type('一双就够了。')
  await expect(saved).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
})

test('制作页：在文字里引用已有的图、粘贴新图，删掉唯一的引用后图号重排、可以出片', async ({
  page,
}) => {
  const panel = await openConversation(page, FILM)
  const shot3 = panel.getByRole('textbox', { name: '镜头 3的描述' })
  const saved = panel.getByRole('status').filter({ hasText: '已保存' })
  const strip = panel.getByRole('group', { name: '参考图' })
  const generate = panel.getByRole('button', { name: '生成第 1 组' })

  await caretToEnd(page, shot3)
  await page.keyboard.type('@')
  await page
    .getByRole('listbox', { name: '插入参考图' })
    .getByRole('option', { name: '插入绒面一脚蹬' })
    .first()
    .click()
  await expect(shot3.getByRole('button', { name: '在舞台查看绒面一脚蹬 @2' })).toBeVisible()
  await expect(saved).toBeVisible()

  // 图还在传时先不保存，传完和这期间改的字一起存
  let saves = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/film/text')) saves += 1
  })
  await pauseMockResponses(page, '/uploads/sign')
  await pasteInto(shot3, await pngTransfer(page, '新鞋.png'))
  await expect(shot3.getByRole('progressbar', { name: '上传中' })).toBeVisible()
  await page.keyboard.type('再走两步。')
  await page.waitForTimeout(1_500)
  expect(saves).toBe(0)
  await releaseMockResponses(page, '/uploads/sign')
  await expect(shot3.getByRole('button', { name: '在舞台查看素材照片1 @6' })).toBeVisible()
  await expect(shot3).toContainText('再走两步。')
  expect(saves).toBe(1)

  // 镜头 2 开头的机位图跟着选用走，改字删不掉；台词里不能贴图
  const shot2 = panel.getByRole('textbox', { name: '镜头 2的描述' })
  await shot2.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('只剩这一句。')
  await expect(page.getByText(/机位图的引用随选用增删/)).toBeVisible()
  await expect(shot2.getByRole('button', { name: '在舞台查看镜头 2 @5' })).toBeVisible()
  await pasteInto(
    panel.getByRole('textbox', { name: '镜头 2 旁白的台词' }),
    await pngTransfer(page, '台词.png'),
  )
  await expect(page.getByText(/文字中无法粘贴图片/)).toBeVisible()

  // 场景图只在「场景」里引用过，删掉后它不再算参考图，后面的图号往前补
  await expect(generate).toBeDisabled()
  const scene = panel.getByRole('textbox', { name: '场景' })
  await scene.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('户外露天水泥滑板场，坡面喷满涂鸦。')
  await expect(strip.getByRole('button', { name: /涂鸦滑板场/ })).toHaveCount(0)
  await expect(strip.getByRole('button', { name: '在舞台查看素材照片1 @5' })).toBeVisible()
  await expect(generate).toBeEnabled()
})

test('制作页：编辑图片得到新结果，选用后能撤销，也能换成自己的图', async ({ page }) => {
  test.setTimeout(60_000)
  const panel = await openConversation(page, FILM)
  // 编辑窗开着时后面的画面对读屏隐藏，按角色找不到，所以用属性定位
  const stage = page.locator('[aria-label="当前帧图片"] img')
  const source = () => stage.getAttribute('src')
  await expect(stage).toBeVisible()
  const original = await source()

  await panel.getByRole('button', { name: '在舞台查看绒面一脚蹬 @3' }).first().click()
  await expect.poll(source).not.toBe(original)
  await panel.getByRole('button', { name: '下一帧' }).click()
  await expect(panel.getByRole('region', { name: '涂鸦滑板场的生图描述' })).toBeVisible()
  const person = panel.getByRole('textbox', { name: '人物' }).first()
  const chip = person.getByRole('button', { name: '在舞台查看金发女生 @1' })
  await chip.click()
  await expect.poll(source).toBe(original)

  await chip.hover()
  await page.getByRole('tooltip').getByRole('button', { name: '放大' }).click()
  const lightbox = page.getByRole('dialog', { name: /金发女生/ })
  await expect(lightbox).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(lightbox).toBeHidden()

  await panel.getByRole('button', { name: '编辑图片' }).click()
  const editor = page.getByRole('dialog', { name: /^编辑图片/ })
  const versions = editor.getByRole('group', { name: '该图片的版本' })
  await editor.getByRole('textbox', { name: '修改要求' }).click()
  await page.keyboard.type('换成暖光背景')
  await editor.getByRole('button', { name: '生成图片' }).click()
  await expect(versions.getByRole('button', { name: /^生成中/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor).toBeHidden()

  await panel.getByRole('button', { name: /^有新结果/ }).click({ timeout: 20_000 })
  await versions.getByRole('button', { name: /^结果/ }).click()
  await editor.getByRole('button', { name: '选用该图片' }).click()
  await expect.poll(source).not.toBe(original)
  await editor.getByRole('button', { name: '撤销', exact: true }).click()
  await expect.poll(source).toBe(original)

  await versions.getByRole('button', { name: '再生成' }).click()
  await editor.getByRole('textbox', { name: '修改要求' }).click()
  await page.keyboard.type('傍晚，')
  await editor.getByRole('button', { name: '再生成' }).last().click()
  await expect(versions.getByRole('button', { name: /^生成中/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor).toBeHidden()
  await expect(panel.getByRole('button', { name: /^有新结果/ })).toHaveCount(0)

  const choosing = page.waitForEvent('filechooser')
  await panel.getByRole('button', { name: '替换图片' }).click()
  await (
    await choosing
  ).setFiles({ buffer: await canvasPng(page), mimeType: 'image/png', name: '新人物.png' })
  await expect(page.getByText('已替换金发女生')).toBeVisible()
  await expect.poll(source).not.toBe(original)
})
