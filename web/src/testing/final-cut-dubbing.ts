import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect } from 'vitest'
import type { AudioDub, FilmClip } from '@/features/storyboard/final-cut/composition/film'
import type { GenerationJob } from '@/features/storyboard/storyboard.api'
import { video } from './final-cut'
import {
  CONVERSATION,
  URL_A,
  URL_B,
  openEditor,
  previewSettled,
  putFilm,
  savedFilm,
  sceneLine,
  shot,
  toolbar,
  waitSaved,
} from './final-cut-editor'
import { makeGenerationJob } from './generation-job'
import { server } from './mocks/server'
import { putMockWorkspaceFile } from './mocks/workspace'

export const EN_FILE = 'final-cut/locales/en.json'
export const DUB_URL = (source: string) => `https://media.test/dub-${source}.m4a`
export const SPEECH_URL = 'https://media.test/speech.m4a'

export const ORIGINAL_A = {
  kind: 'original',
  spans: [
    { startMs: 0, endMs: 1_000 },
    { startMs: 1_200, endMs: 1_800 },
    { startMs: 2_500, endMs: 3_500 },
  ],
}
export const ORIGINAL_B = { kind: 'original', spans: [{ startMs: 900, endMs: 1_900 }] }

export const KEEP_ORIGINAL_HINT = '当前语言保留原声；在「字幕」页签切到「配音」可生成配音'
export const NOT_DUBBED_HINT = '当前语言还没有配音；在「字幕」页签点击「生成配音」'

export type DubbingUser = ReturnType<typeof userEvent.setup>

export const legacyDub = (
  locale: string | null,
  caption: string,
  voice: string | null = null,
): AudioDub => ({
  locale,
  caption,
  trimmed: false,
  text: null,
  voice,
  speed: 1,
})

export const languages = () => within(toolbar()).getByRole('radiogroup', { name: '语言' })
export const panel = () => screen.getByRole('tabpanel', { name: /^字幕/ })
export const modeButton = (name: '原声' | '配音') =>
  within(within(panel()).getByRole('radiogroup', { name: '原声或配音' })).getByRole('radio', {
    name,
  })
export const voiceButton = (name: string | RegExp) => within(panel()).getByRole('button', { name })
export const voicePop = (name: string) => screen.getByRole('dialog', { name })
export const popVoices = (name: string) =>
  within(within(voicePop(name)).getByRole('list', { name: '音色' }))
    .queryAllByRole('button', { name: /^试听：/ })
    .map((button) => button.getAttribute('aria-label')?.slice('试听：'.length))

export const pickDefault = async (user: DubbingUser, name: string) => {
  await user.click(voiceButton(/^默认音色：/))
  const pop = await screen.findByRole('dialog', { name: '选择默认音色' })
  await user.click(
    await within(pop).findByRole('button', {
      name: name === '原片音色' ? /^原片音色/ : new RegExp(`^(选用：${name}|${name}，当前)$`),
    }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择默认音色' })).toBeNull())
}

const savedDubElements = () => [
  ...new DOMParser()
    .parseFromString(savedFilm(), 'text/html')
    .querySelectorAll('audio[data-dub-of]'),
]

export const savedDubs = () =>
  savedDubElements()
    .map((element) => ({
      caption: element.getAttribute('data-dub-of'),
      locale: element.getAttribute('data-locale'),
      start: Number(element.getAttribute('data-start')),
      duration: Number(element.getAttribute('data-duration')),
      mediaStart: Number(element.getAttribute('data-media-start')),
      rate: element.getAttribute('data-playback-rate'),
      src: element.getAttribute('src'),
      trimmed: element.hasAttribute('data-dub-trimmed'),
    }))
    .toSorted((left, right) => left.start - right.start)

export const savedRecords = () =>
  savedDubElements()
    .map((element) => ({
      caption: element.getAttribute('data-dub-of'),
      text: element.getAttribute('data-dub-text'),
      voice: element.getAttribute('data-dub-voice'),
      speed: element.getAttribute('data-dub-speed'),
    }))
    .toSorted((left, right) => (left.caption ?? '').localeCompare(right.caption ?? ''))

export const savedModes = () =>
  new DOMParser()
    .parseFromString(savedFilm(), 'text/html')
    .getElementById('film')
    ?.getAttribute('data-voice-modes') ?? null

export let lastSpeeches: { text: string; locale?: string; reference: unknown }[] = []

export const serveDubbings = (reply?: () => Response | Promise<Response>) => {
  const records: GenerationJob[] = []
  const sent: { sourceJobId: string; locale?: string; lines: unknown; reference: unknown }[] = []
  lastSpeeches = []
  server.use(
    http.get('*/api/generations', ({ request }) => {
      const params = new URL(request.url).searchParams
      if (params.get('kind') === 'speech')
        return HttpResponse.json({ items: records.filter((job) => job.kind === 'speech') })
      if (params.get('kind') !== 'dubbing') return undefined
      const source = params.get('sourceJobId')
      return HttpResponse.json({ items: records.filter((job) => job.sourceJobId === source) })
    }),
    http.post('*/api/generations/dubbings', async ({ request }) => {
      const body = (await request.json()) as (typeof sent)[number]
      sent.push(body)
      if (reply !== undefined) return reply()
      const id = crypto.randomUUID()
      const lines = body.lines as unknown[]
      records.unshift(
        makeGenerationJob({
          id,
          kind: 'dubbing',
          sourceJobId: body.sourceJobId,
          outputUrl: DUB_URL(body.sourceJobId),
          durationMs: 6_000,
          dubbedLines: lines.map((_, index) => ({
            index,
            speed: index === 1 ? 1.183 : 1,
            trimmed: index === 0,
          })),
        }),
      )
      return HttpResponse.json(
        {
          generation: makeGenerationJob({
            id,
            kind: 'dubbing',
            status: 'submitted',
            sourceJobId: body.sourceJobId,
            outputUrl: null,
          }),
        },
        { status: 202 },
      )
    }),
    http.post('*/api/generations/speeches', async ({ request }) => {
      lastSpeeches.push((await request.json()) as (typeof lastSpeeches)[number])
      const id = crypto.randomUUID()
      records.unshift(
        makeGenerationJob({
          id,
          kind: 'speech',
          outputUrl: SPEECH_URL,
          durationMs: 1_500,
          dubbedLines: [{ index: 0, speed: 1, trimmed: false }],
        }),
      )
      return HttpResponse.json(
        { generation: makeGenerationJob({ id, kind: 'speech', status: 'submitted' }) },
        { status: 202 },
      )
    }),
  )
  return sent
}

export const openDubbing = async (
  english: Record<string, string> = {
    cap_a1: 'A one',
    cap_b2: 'B two',
    cap_c3: 'C three',
    cap_e5: 'E five',
  },
  { dubs = [], modes }: { dubs?: FilmClip[]; modes?: string } = {},
) => {
  await putFilm(
    [
      video({ src: URL_A, duration: 2_000 }),
      video({ id: 'clip-2', src: URL_A, start: 2_000, duration: 2_000, mediaStart: 2_000 }),
      video({
        id: 'clip-3',
        src: URL_B,
        start: 4_000,
        duration: 1_500,
        mediaStart: 500,
        playbackRate: 2,
      }),
      ...dubs,
    ],
    [
      sceneLine('a1', 0, 1_000, 'clip-1'),
      sceneLine('d4', 1_200, 600, 'clip-1'),
      sceneLine('b2', 2_500, 1_000, 'clip-2'),
      sceneLine('c3', 4_200, 500, 'clip-3'),
      sceneLine('e5', 6_000, 500),
    ],
    modes,
  )
  putMockWorkspaceFile(CONVERSATION, EN_FILE, JSON.stringify(english))
  const user = userEvent.setup()
  await openEditor()
  await previewSettled()
  await shot(/^出片 A 镜头 1，/)
  await user.click(
    within(
      screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }),
    ).getByRole('tab', { name: /^字幕/ }),
  )
  await user.click(within(languages()).getByRole('radio', { name: 'English（EN）' }))
  await waitFor(() => expect(modeButton('原声')).toBeVisible())
  return user
}

export const dubWithOriginal = async (user: DubbingUser) => {
  await user.click(modeButton('配音'))
  await user.click(voiceButton('生成配音'))
  await waitSaved(() => expect(savedDubs()).toHaveLength(3))
}

export const captionRow = (index: number) => {
  const row = within(within(panel()).getByRole('list', { name: '字幕' })).getAllByRole('listitem')[
    index
  ]
  if (row === undefined) throw new Error(`没有第 ${index + 1} 句`)
  return row
}

export const lineChip = (index: number) =>
  within(captionRow(index)).getByRole('button', { name: /^本句音色：/ })

export const pickLineVoice = async (user: DubbingUser, index: number, name: string) => {
  await user.click(lineChip(index))
  const pop = within(await screen.findByRole('dialog', { name: '选择本句音色' }))
  await user.click(
    ['跟随默认', '原片音色', '不配音'].includes(name)
      ? within(pop.getByRole('radiogroup', { name: '本句音色' })).getByRole('radio', {
          name: new RegExp(`^${name}`),
        })
      : await pop.findByRole('button', { name: `选用：${name}` }),
  )
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '选择本句音色' })).toBeNull())
}

export const sideTabs = () =>
  within(screen.getByRole('complementary', { name: '镜头、元素、模板、配乐、字幕和属性' }))

export const inspectorVoice = () =>
  within(screen.getByRole('tabpanel', { name: '属性' })).getByRole('button', {
    name: /^音色：/,
  })

export const inspectDub = async (user: DubbingUser) => {
  await user.click(screen.getByRole('button', { name: /^选中：配音 · A one，/ }))
  await user.click(sideTabs().getByRole('tab', { name: '属性' }))
}
