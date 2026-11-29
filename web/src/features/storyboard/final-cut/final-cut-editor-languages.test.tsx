import { openComposition } from '@hyperframes/sdk'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FinalCutTranslationsIn } from '@/shared/api/generated/types.gen'
import { host, video } from '@/testing/final-cut'
import {
  CONVERSATION,
  URL_A,
  openEditor,
  previewPages,
  previewSettled,
  putFilm,
  savedFilm,
  savedVariableTexts,
  sceneLine,
  setUpEditorCase,
  tearDownEditorCase,
  toolbar,
  undoButton,
  waitSaved,
  type SceneLine,
} from '@/testing/final-cut-editor'
import { server } from '@/testing/mocks/server'
import { mockProjectMain, putMockProjectMain } from '@/testing/mocks/whole-film'
import { mockWorkspaceFile, putMockWorkspaceFile } from '@/testing/mocks/workspace'

vi.mock('mediabunny', async () => (await import('@/testing/final-cut-media')).mediabunnyMock())
vi.setConfig({ testTimeout: 15_000 })

beforeEach(setUpEditorCase)
afterEach(tearDownEditorCase)

const EN_FILE = 'final-cut/locales/en.json'
const TRANSLATIONS_URL = '*/api/conversations/:conversationId/final-cut/translations'

const languages = () => within(toolbar()).getByRole('radiogroup', { name: '语言' })
const side = () => screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' })
const panel = () => screen.getByRole('tabpanel', { name: /^字幕/ })
const savedEnglish = (): unknown =>
  JSON.parse(mockWorkspaceFile(CONVERSATION, EN_FILE)?.content ?? 'null')

const latestLoadHtml = () => {
  const load = previewPages
    .latest()
    .commands.filter((command) => command.type === 'load')
    .at(-1)
  if (load?.type !== 'load') throw new Error('还没有发过 final-cut')
  return load.html
}

const previewValues = (): unknown => {
  const match = /<script data-hf-preview-variables>window\.__hfVariables=(.*?);<\/script>/.exec(
    latestLoadHtml(),
  )
  return match?.[1] === undefined ? undefined : JSON.parse(match[1])
}

const previewHostValues = (id: string): unknown => {
  const element = new DOMParser().parseFromString(latestLoadHtml(), 'text/html').getElementById(id)
  return JSON.parse(element?.getAttribute('data-variable-values') ?? 'null')
}

const serveTranslations = (
  fail?: (index: number) => Response | undefined,
  hold?: Promise<void>,
) => {
  const sent: FinalCutTranslationsIn[] = []
  server.use(
    http.post(TRANSLATIONS_URL, async ({ request }) => {
      const body = (await request.json()) as FinalCutTranslationsIn
      sent.push(body)
      await hold
      const failure = fail?.(sent.length - 1)
      if (failure !== undefined) return failure
      return HttpResponse.json({
        translations: body.entries.map((entry) => ({
          id: entry.id,
          text: `[${body.targetLocale.toUpperCase()}] ${entry.text}`,
        })),
      })
    }),
  )
  return sent
}

describe('final-cut 编辑器 · 语言与翻译', () => {
  const openWithHosts = async (lines: SceneLine[], english?: Record<string, string>) => {
    await putFilm(
      [
        video({ src: URL_A, duration: 4_000 }),
        host({ id: 'zh', label: '中文标题', start: 500, track: 1, values: { text: '新品上市' } }),
        host({
          id: 'latin',
          label: '季标',
          start: 2_000,
          track: 2,
          values: { text: 'NEW IN · AW26' },
        }),
      ],
      lines,
    )
    if (english !== undefined) {
      const main = await openComposition(mockProjectMain(CONVERSATION)?.content ?? '')
      main.declareVariable({
        id: 'txt_zh_text',
        type: 'string',
        label: '文字',
        default: '新品上市',
      })
      main.setAttribute('zh', 'data-locale-bindings', '{"text":"txt_zh_text"}')
      putMockProjectMain(CONVERSATION, main.serialize())
      putMockWorkspaceFile(CONVERSATION, EN_FILE, JSON.stringify(english))
    }
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()
    await user.click(within(side()).getByRole('tab', { name: /^字幕/ }))
    return user
  }

  it('添加语言、切换预览套值、编辑译文不改原文，且导出请求携带对应语言', async () => {
    const exportId = '22222222-3333-4444-8555-666666666666'
    const bodies: unknown[] = []
    server.use(
      http.post('*/api/conversations/:conversationId/whole-film/exports', async ({ request }) => {
        bodies.push(await request.json())
        return HttpResponse.json({ exportId }, { status: 202 })
      }),
      http.get('*/api/conversations/:conversationId/whole-film/exports/latest', () =>
        HttpResponse.json({
          export:
            bodies.length < 2
              ? null
              : {
                  id: exportId,
                  locale: 'en',
                  resolution: null,
                  status: 'rendering',
                  progress: 0.4,
                  queuePosition: null,
                  error: null,
                  downloadUrl: null,
                },
        }),
      ),
    )

    await putFilm(
      [video({ src: URL_A, duration: 2_000 })],
      [sceneLine('a1', 0, 1_000), sceneLine('b2', 1_000, 1_000)],
    )
    putMockWorkspaceFile(CONVERSATION, EN_FILE, '{"cap_a1": "Line one"}')
    const user = userEvent.setup()
    await openEditor()
    await previewSettled()

    // 添加中文语言
    await user.click(within(toolbar()).getByRole('button', { name: '添加语言' }))
    await user.click(await screen.findByRole('menuitem', { name: '中文（ZH）' }))
    await waitFor(() =>
      expect(within(languages()).getByRole('radio', { name: '中文（ZH）' })).toBeChecked(),
    )
    expect(mockWorkspaceFile(CONVERSATION, 'final-cut/locales/zh.json')?.content).toBe('{}\n')

    // 原文导出带 locale: null
    await user.click(within(languages()).getByRole('radio', { name: '原文' }))
    await user.click(screen.getByRole('button', { name: '导出' }))
    await waitFor(() => expect(bodies).toEqual([{ locale: null }]))

    // 切到 English：预览套值、禁止添加字幕、写译文不改原文、导出带 locale: 'en'
    await user.click(within(side()).getByRole('tab', { name: /^字幕/ }))
    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))
    await waitFor(() => expect(previewValues()).toEqual({ cap_a1: 'Line one' }))
    expect(within(panel()).getByRole('button', { name: '在播放头处添加字幕' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )
    const second = within(panel()).getByRole('textbox', { name: '字幕文字 00:01.00 – 00:02.00' })
    await user.type(second, 'Line two')
    await waitSaved(() =>
      expect(savedEnglish()).toEqual({ cap_a1: 'Line one', cap_b2: 'Line two' }),
    )
    expect(savedVariableTexts()).toEqual(['字幕 a1', '字幕 b2'])
    await waitFor(() =>
      expect(
        previewPages
          .latest()
          .commands.some(
            (command) =>
              (command.type === 'load' && command.html.includes('Line two')) ||
              (command.type === 'patch' && JSON.stringify(command).includes('Line two')),
          ),
      ).toBe(true),
    )

    await user.click(screen.getByRole('button', { name: '导出' }))
    await waitFor(() => expect(bodies).toEqual([{ locale: null }, { locale: 'en' }]))
    expect(await screen.findByText(/English.*40%/)).toHaveAttribute('role', 'status')
  })

  it('画面文字分语言：添加语言自动随语言绑定，切换固定为只读并清理值表，属性面板同步生效', async () => {
    const savedHost = (id: string) => {
      const element = new DOMParser().parseFromString(savedFilm(), 'text/html').getElementById(id)
      const bindings = element?.getAttribute('data-locale-bindings')
      return {
        values: JSON.parse(element?.getAttribute('data-variable-values') ?? 'null') as unknown,
        bindings:
          bindings === null || bindings === undefined ? null : (JSON.parse(bindings) as unknown),
      }
    }
    const user = await openWithHosts([])
    await user.click(
      within(within(panel()).getByRole('radiogroup', { name: '字幕或画面文字' })).getByRole(
        'radio',
        { name: '画面文字 2' },
      ),
    )
    const texts = () => within(panel()).getByRole('list', { name: '画面文字' })

    // 添加 English 自动绑定所有画面文字
    await user.click(within(toolbar()).getByRole('button', { name: '添加语言' }))
    await user.click(await screen.findByRole('menuitem', { name: 'English（EN）' }))
    await waitSaved(() => expect(savedHost('zh').bindings).toEqual({ text: 'txt_zh_text' }))
    expect(savedHost('latin').bindings).toEqual({ text: 'txt_latin_text' })

    // 季标改为固定：只读显示原文；中文标题写译文：存进 en.json 且预览生效
    const latinItem = within(texts()).getAllByRole('listitem')[1]
    if (latinItem === undefined) throw new Error('没有季标项')
    await user.click(within(latinItem).getByRole('button', { name: '文字：随语言' }))
    await waitSaved(() => expect(savedHost('latin').bindings).toBeNull())
    expect(within(texts()).getByRole('textbox', { name: '季标 文字' })).toHaveAttribute('readonly')

    await user.type(within(texts()).getByRole('textbox', { name: '中文标题 文字' }), 'New in')
    await waitSaved(() => expect(savedEnglish()).toEqual({ txt_zh_text: 'New in' }))
    expect(savedHost('zh').values).toEqual({ text: '新品上市' })
    await waitFor(() => expect(previewHostValues('zh')).toEqual({ text: 'New in' }))

    // 属性面板中切换为固定：清理绑定与译文，输入框变为只读原文
    await user.click(screen.getByRole('button', { name: /^选中：中文标题，/ }))
    await user.click(within(side()).getByRole('tab', { name: '属性' }))
    const inspector = screen.getByRole('tabpanel', { name: '属性' })
    await user.click(within(inspector).getByRole('button', { name: '文字：随语言' }))
    await waitSaved(() => expect(savedEnglish()).toEqual({}))
    expect(savedHost('zh').bindings).toBeNull()
    expect(within(inspector).getByRole('textbox', { name: '文字' })).toHaveAttribute('readonly')
  })

  it('一键翻译只翻未翻且跳过固定，支持单步撤销，且翻译期间手动编辑的条目不被覆盖', async () => {
    const twoLines = [sceneLine('a1', 0, 1_000), sceneLine('b2', 1_000, 1_000)]
    let release = () => {}
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const sent = serveTranslations(undefined, hold)
    const user = await openWithHosts(twoLines, { cap_a1: 'Line one' })
    expect(within(panel()).queryByRole('button', { name: '翻译' })).toBeNull()

    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))
    const translateButton = () => within(panel()).getByRole('button', { name: /^(翻译|翻译中…)$/ })
    await user.click(translateButton())
    await waitFor(() => expect(translateButton()).toHaveAttribute('aria-disabled', 'true'))

    // 翻译期间手动填写 b2，完成后保留手写值、写入未改动的画面文字
    await user.type(
      within(panel()).getByRole('textbox', { name: '字幕文字 00:01.00 – 00:02.00' }),
      'Mine',
    )
    await waitSaved(() => expect(savedEnglish()).toEqual({ cap_a1: 'Line one', cap_b2: 'Mine' }))
    release()
    await waitSaved(() =>
      expect(savedEnglish()).toEqual({
        cap_a1: 'Line one',
        cap_b2: 'Mine',
        txt_zh_text: '[EN] 新品上市',
      }),
    )
    expect(sent).toEqual([
      {
        targetLocale: 'en',
        entries: [
          { id: 'txt_zh_text', text: '新品上市' },
          { id: 'cap_b2', text: '字幕 b2' },
        ],
      },
    ])
    expect(translateButton()).toHaveAttribute('aria-disabled', 'true')

    // 一步撤销回退本次翻译写入
    await user.click(undoButton())
    await waitSaved(() => expect(savedEnglish()).toEqual({ cap_a1: 'Line one', cap_b2: 'Mine' }))
    expect(translateButton()).not.toHaveAttribute('aria-disabled')
  })

  it('超 500 字条目跳过不发送，剩余均超长时置灰', async () => {
    const sent = serveTranslations()
    const user = await openWithHosts(
      [{ ...sceneLine('a1', 0, 1_000), text: '长'.repeat(501) }, sceneLine('b2', 1_000, 1_000)],
      { txt_zh_text: 'New in' },
    )
    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))
    const translateButton = () => within(panel()).getByRole('button', { name: /^(翻译|翻译中…)$/ })
    await user.click(translateButton())
    await waitSaved(() =>
      expect(savedEnglish()).toEqual({ cap_b2: '[EN] 字幕 b2', txt_zh_text: 'New in' }),
    )
    expect(sent.map((body) => body.entries.map((entry) => entry.id))).toEqual([['cap_b2']])
    expect(translateButton()).toHaveAttribute('aria-disabled', 'true')
  })

  it('翻译分批失败整次不落盘并恢复可点；409 提示服务暂不可用', async () => {
    const batchLines = Array.from({ length: 10 }, (_, index) => ({
      ...sceneLine(`l${index}`, index * 200, 200),
      text: `${index}`.padEnd(450, '字'),
    }))
    const batchSent = serveTranslations((index) =>
      index === 1
        ? HttpResponse.json({ code: 'model_call_failed', detail: '上游限流' }, { status: 502 })
        : undefined,
    )
    const user = await openWithHosts(batchLines, { txt_zh_text: 'New in' })
    await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))
    await user.click(within(panel()).getByRole('button', { name: '翻译' }))
    await waitFor(() => expect(batchSent.map((body) => body.entries.length)).toEqual([8, 2]))
    await waitFor(() =>
      expect(within(panel()).getByRole('button', { name: '翻译' })).not.toHaveAttribute(
        'aria-disabled',
      ),
    )
    expect(savedEnglish()).toEqual({ txt_zh_text: 'New in' })
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')

    serveTranslations(() =>
      HttpResponse.json({ code: 'model_unavailable', detail: '未配置' }, { status: 409 }),
    )
    await user.click(within(panel()).getByRole('button', { name: '翻译' }))
    expect(await screen.findByText(/翻译服务暂不可用/)).toBeVisible()
    expect(undoButton()).toHaveAttribute('aria-disabled', 'true')
  })
})
