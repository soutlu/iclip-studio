import { expect, type Locator, type Page, type Request } from '@playwright/test'

export type PreviewPlayer = HTMLElement & {
  currentTime: number
  iframeElement: HTMLIFrameElement
  painted: boolean
}

export const CAPTIONS_FILE = 'compositions/captions.html'
const PLAYER_MARK = 'data-e2e-mark'

export const openFinalCut = async (panel: Locator) => {
  await panel.getByRole('tab', { name: 'final-cut', exact: true }).click()
  const editor = panel.getByRole('group', { name: 'final-cut 编辑器', exact: true })
  await expect(editor.getByRole('toolbar', { name: '剪辑工具' })).toBeVisible()
  return editor
}

export const createFinalCut = async (panel: Locator) => {
  await panel.getByRole('button', { name: '新建', exact: true }).click()
  await panel.page().getByRole('menuitem', { name: '新建 final-cut', exact: true }).click()
  return openFinalCut(panel)
}

export const previewPlayer = (editor: Locator) =>
  editor
    .getByRole('region', { name: '预览' })
    .locator('iframe')
    .contentFrame()
    .locator('hyperframes-player:not([aria-hidden="true"])')

export const markPlayer = (editor: Locator) =>
  previewPlayer(editor).evaluate((element, mark) => element.setAttribute(mark, ''), PLAYER_MARK)

export const isMarkedPlayer = (editor: Locator) =>
  previewPlayer(editor).evaluate((element, mark) => element.hasAttribute(mark), PLAYER_MARK)

export const readyPlayer = async (editor: Locator) => {
  const player = previewPlayer(editor)
  await expect
    .poll(() =>
      player.evaluateAll(
        (elements) => elements.length === 1 && (elements[0] as PreviewPlayer).painted,
      ),
    )
    .toBe(true)
  return player
}

export const savedFileOf = (request: Request, path: string): string | null => {
  const url = request.url()
  const isCreate = request.method() === 'POST' && url.includes('/final-cut/files')
  const isWrite = request.method() === 'PUT' && url.includes('/workspace/file')
  if (!isCreate && !isWrite) return null
  const body = request.postDataJSON() as { path: string; content: string }
  return body.path === (isCreate ? path : `final-cut/${path}`) ? body.content : null
}

export const savedHtmlOf = (request: Request) => savedFileOf(request, 'index.html')
export const htmlOf = (request: Request) => savedHtmlOf(request) ?? ''

export const mainSavedWith = (page: Page, check: (html: string) => boolean) =>
  page.waitForRequest((request) => {
    const html = savedHtmlOf(request)
    return html !== null && check(html)
  })

export const mainSaved = (page: Page, clips: number) =>
  mainSavedWith(page, (html) => (html.match(/<video /g) ?? []).length === clips)

export const savedVideoTimings = (html: string) =>
  (html.match(/<video [^>]*>/g) ?? []).map((tag) => {
    const seconds = (name: string) => Number(new RegExp(` ${name}="([\\d.]+)"`).exec(tag)?.[1])
    return {
      start: seconds('data-start'),
      duration: seconds('data-duration'),
      mediaStart: seconds('data-media-start'),
    }
  })

export const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox()
  if (box === null) throw new Error('元素不在页面上')
  return box
}

export const addShot = async (page: Page, editor: Locator, shot: number, expectedClips: number) => {
  const saved = mainSaved(page, expectedClips)
  await editor
    .getByRole('region', { name: '视频素材区' })
    .getByRole('group', { name: '镜头组 2' })
    .getByRole('button', { name: new RegExp(`^出片 A 镜头 ${shot}，`) })
    .click()
  await page.keyboard.press('Enter')
  return saved
}

export const savesWithin = async (page: Page, ms: number) => {
  let saves = 0
  const count = (request: Request) => {
    if (savedHtmlOf(request) !== null) saves += 1
  }
  page.on('request', count)
  await page.waitForTimeout(ms)
  page.off('request', count)
  return saves
}

export const previewCaption = (editor: Locator) =>
  previewPlayer(editor).evaluateAll((elements) => {
    if (elements.length !== 1) return null
    const caption = (elements[0] as PreviewPlayer).iframeElement.contentDocument?.querySelector(
      '.caption',
    )
    if (caption === null || caption === undefined) return null
    const style = caption.ownerDocument.defaultView?.getComputedStyle(caption)
    return {
      text: caption.textContent,
      start: caption.getAttribute('data-start'),
      shown:
        style?.visibility !== 'hidden' &&
        style?.display !== 'none' &&
        caption.getBoundingClientRect().height > 0,
    }
  })
