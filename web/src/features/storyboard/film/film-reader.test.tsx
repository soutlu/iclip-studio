import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FilmAspectRatioIn,
  FilmImageChoiceIn,
  FilmImageGenerationIn,
  FilmTextEditsIn,
  FilmVideoGenerationIn,
  FilmViewOut,
  ImageGenerationIn,
} from '@/shared/api/generated/types.gen'
import { Toaster, toast } from '@/shared/ui/toast'
import type { ArtifactRendererProps } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { editMockFilmShot, resetMockFilm, seedMockFilm } from '@/testing/mocks/film'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { resetMockWorkspace } from '@/testing/mocks/workspace'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_GENERATE_AUDIO, DEFAULT_VIDEO_RESOLUTION } from '../video-generation-options'
import { FilmReader } from './film-reader'

const CID = '6d1f0c3e-2b4a-4c8e-9f1d-3a5b7c9e1f20'
const artifact: ArtifactRendererProps['artifact'] = {
  id: 'file:film.icml',
  source: { kind: 'file', path: 'film.icml', version: 1 },
  title: '制作',
  type: 'film',
}
type MountOpts = {
  readOnly?: boolean
  problems?: number
  model?: string
  complete?: boolean
  twoGroups?: boolean
}
const mount = async (opts: MountOpts = {}) => {
  resetMockFilm()
  resetMockWorkspace()
  seedMockFilm(CID, opts)
  return renderWithProviders(
    <>
      <FilmReader
        artifact={artifact}
        conversationId={CID}
        readOnly={opts.readOnly ?? false}
        saveDelayMs={20}
      />
      <Toaster />
    </>,
    { initialPath: '/?shot=1' },
  )
}
const renderFilm = async (opts: MountOpts = {}) => ({
  ...(await mount(opts)),
  script: await screen.findByRole('region', { name: '分镜文案' }),
})
const recordApi = () => {
  const edits: FilmTextEditsIn[] = []
  const videos: FilmVideoGenerationIn[] = []
  const aspects: FilmAspectRatioIn[] = []
  const choices: FilmImageChoiceIn[] = []
  const generations: FilmImageGenerationIn[] = []
  server.use(
    http.patch(
      '*/api/conversations/:id/film/text',
      async ({ request }) => void edits.push((await request.clone().json()) as FilmTextEditsIn),
    ),
    http.post(
      '*/api/conversations/:id/film/video-generations',
      async ({ request }) =>
        void videos.push((await request.clone().json()) as FilmVideoGenerationIn),
    ),
    http.put(
      '*/api/conversations/:id/film/aspect-ratio',
      async ({ request }) => void aspects.push((await request.clone().json()) as FilmAspectRatioIn),
    ),
    http.put(
      '*/api/conversations/:id/film/image',
      async ({ request }) => void choices.push((await request.clone().json()) as FilmImageChoiceIn),
    ),
    http.post(
      '*/api/conversations/:id/film/image-generations',
      async ({ request }) =>
        void generations.push((await request.clone().json()) as FilmImageGenerationIn),
    ),
  )
  return { aspects, choices, edits, generations, videos }
}
const chipsIn = (el: HTMLElement) =>
  within(el)
    .queryAllByRole('button')
    .map((c) => c.getAttribute('aria-label'))
const stripNames = (script: HTMLElement) =>
  chipsIn(within(script).getByRole('group', { name: '参考图' }))
const box = (root: HTMLElement, name: string) => within(root).getByRole('textbox', { name })
const btn = (root: HTMLElement, name: string | RegExp) => within(root).getByRole('button', { name })
const replaceText = async (editor: HTMLElement, text: string) => {
  editor.focus()
  await userEvent.keyboard('{Control>}a{/Control}')
  pasteTextIntoComposer(editor, text)
}
const openMention = async (editor: HTMLElement) => {
  act(() => editor.focus())
  await userEvent.keyboard('@')
  return screen.findByRole('listbox', { name: '插入参考图' })
}
const photo = () => new File(['photo'], '我的照片.png', { type: 'image/png' })
const holdUploads = () => {
  let release = () => {}
  const gate = new Promise<void>((r) => {
    release = r
  })
  server.use(http.post('*/api/uploads/sign', async () => void (await gate)))
  return { release }
}
// 远超测试里 20ms 的保存延时
const pastSaveDelay = () => act(() => new Promise<void>((r) => setTimeout(r, 200)))
const stageTag = () =>
  screen.queryByText(/^(@\d+|镜头 \d+)$/, { selector: 'p' })?.textContent ?? null
const bar = () => screen.getByRole('group', { name: '出片工具栏' })

describe('FilmReader · 制作页完整流程', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('阅读导航、芯片悬停灯箱、全局设定分节与复制、只读与问题提示', async () => {
    const served: string[] = []
    server.events.on('response:mocked', async ({ request, response }) => {
      if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/film'))
        served.push(
          ((await response.clone().json()) as { film: FilmViewOut }).film.groups[0]?.prompt ?? '',
        )
    })
    const user = userEvent.setup()
    const first = await renderFilm()
    const settings = within(first.script).getByRole('group', { name: '全局设定' })
    expect(stageTag()).toBe('@1')

    await user.click(btn(box(settings, '产品'), '在舞台查看绒面一脚蹬 @3'))
    await waitFor(() => expect(stageTag()).toBe('@3'))
    await user.click(screen.getByRole('button', { name: '下一帧' }))
    expect(await screen.findByRole('heading', { name: '涂鸦滑板场 · 图像生成' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: '下一帧' }))
    await waitFor(() => expect(stageTag()).toBe('@5'))
    await user.click(screen.getByRole('button', { name: '下一帧' }))
    await waitFor(() => expect(stageTag()).toBe('镜头 1'))

    const [person] = within(settings).getAllByRole('textbox', { name: '人物' })
    if (person === undefined) throw new Error('缺少人物')
    await user.hover(btn(person, '在舞台查看金发女生 @1'))
    await user.click(btn(await screen.findByRole('tooltip'), '放大'))
    expect(await screen.findByRole('dialog', { name: /金发女生/ })).toBeVisible()
    await user.keyboard('{Escape}')

    expect(within(settings).getAllByText('人物：')).toHaveLength(1)
    expect(within(settings).getAllByRole('textbox', { name: '人物' })).toHaveLength(2)
    await user.click(btn(settings, '复制全局设定'))
    expect(await navigator.clipboard.readText()).toContain('人物：\n金发女生')
    await user.click(screen.getByRole('button', { name: '复制完整提示词' }))
    await expect(navigator.clipboard.readText()).resolves.toBe(served.at(-1))
    first.unmount()

    const ro = await renderFilm({ readOnly: true })
    expect(btn(bar(), '画幅')).toBeDisabled()
    for (const ed of within(ro.script).getAllByRole('textbox'))
      expect(ed).toHaveAttribute('contenteditable', 'false')
    ro.unmount()

    await mount({ problems: 2 })
    expect(await screen.findByText('分镜有 2 处问题，需要 AI 导演修改')).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('文案编辑、保存中禁用复制、台词与芯片写回、校验拦截、自动合并与版本冲突', async () => {
    let holdFirst = true
    let releaseFirst = () => {}
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r
    })
    const api = recordApi()
    server.use(
      http.patch('*/api/conversations/:id/film/text', async ({ request }) => {
        if (holdFirst) {
          holdFirst = false
          await firstGate
        }
        api.edits.push((await request.clone().json()) as FilmTextEditsIn)
      }),
    )
    const user = userEvent.setup()
    const first = await renderFilm()
    const { script } = first

    const copyFull = screen.getByRole('button', { name: '复制完整提示词' })
    const copyShot3 = btn(script, '复制镜头 3')
    await replaceText(box(script, '镜头 3的描述'), '改过的第三镜。')
    expect(copyFull).toHaveAttribute('aria-disabled', 'true')
    expect(copyShot3).toHaveAttribute('aria-disabled', 'true')
    act(() => releaseFirst())
    expect(await screen.findByText('已保存')).toBeVisible()
    await waitFor(() => expect(copyShot3).not.toHaveAttribute('aria-disabled'))
    await user.click(copyShot3)
    await expect(navigator.clipboard.readText()).resolves.toBe('改过的第三镜。')

    const scene = box(script, '场景')
    scene.focus()
    pasteTextIntoComposer(scene, '傍晚，参考@Image1，')
    await waitFor(() =>
      expect(api.edits.at(-1)?.edits[0]).toMatchObject({ target: 'value:涂鸦滑板场' }),
    )
    expect(chipsIn(scene).toSorted()).toEqual(['在舞台查看涂鸦滑板场 @4', '在舞台查看金发女生 @1'])

    await replaceText(box(script, '镜头 2 旁白的台词'), '一双就够了。')
    await waitFor(() =>
      expect(api.edits.at(-1)?.edits[0]).toMatchObject({
        lines: [{ target: 'line:soft', text: '一双就够了。' }],
        target: 'shot:board:2',
      }),
    )
    await replaceText(box(script, '镜头 2的描述'), '参考@Image5，换了一句。')
    await waitFor(() =>
      expect(api.edits.at(-1)?.edits[0]?.parts).toEqual(['参考@{shot2_view}，换了一句。\n', '']),
    )

    await replaceText(box(script, '镜头 4 旁白的台词'), ' ')
    expect(await screen.findByRole('alert')).toHaveTextContent('台词不能是空的')
    first.unmount()

    server.resetHandlers()
    const api2 = recordApi()
    const second = await renderFilm()
    editMockFilmShot(CID, 4, 'AI 导演改过的第四镜。')
    await replaceText(box(second.script, '镜头 3的描述'), '我改的第三镜。')
    await waitFor(() => expect(api2.edits.map((b) => b.filmVersion)).toEqual([1, 2]))
    expect(await screen.findByText('AI 导演改过的第四镜。')).toBeVisible()

    editMockFilmShot(CID, 3, 'AI 导演冲突改法。')
    await replaceText(box(second.script, '镜头 3的描述'), '保留我的第三镜。')
    const dialog = await screen.findByRole('dialog', { name: '分镜版本冲突' })
    expect(dialog).toHaveTextContent('镜头 3在编辑期间已被修改')
    await user.click(btn(dialog, '保留我的修改'))
    await waitFor(() => expect(api2.edits.at(-1)).toMatchObject({ filmVersion: 4 }))
  })

  it('保存还没返回就改回原样：返回后接着存上原来的字', async () => {
    const edits: FilmTextEditsIn[] = []
    let release = () => {}
    const gate = new Promise<void>((r) => {
      release = r
    })
    const { script } = await renderFilm()
    const shot3 = box(script, '镜头 3的描述')
    const original = shot3.textContent
    server.use(
      http.patch('*/api/conversations/:id/film/text', async ({ request }) => {
        edits.push((await request.clone().json()) as FilmTextEditsIn)
        await gate
      }),
    )

    pasteTextIntoComposer(shot3, '写错了')
    await waitFor(() => expect(edits).toHaveLength(1))
    act(() => shot3.focus())
    await userEvent.keyboard('{Control>}z{/Control}')
    expect(shot3).toHaveTextContent(original)
    act(() => release())

    await waitFor(() => expect(edits).toHaveLength(2))
    expect(await screen.findByText('已保存')).toBeVisible()
    expect(shot3).toHaveTextContent(original)
  })

  it('视频出片拦截/落盘后提交/样片参数，以及画幅修改落盘与失败回滚', async () => {
    const api = recordApi()
    const incomplete = await renderFilm()
    await waitFor(() => expect(bar()).toHaveTextContent('1 张参考图尚未选用'))
    expect(btn(bar(), '生成第 1 组')).toHaveAttribute('aria-disabled', 'true')
    expect(api.videos).toEqual([])
    incomplete.unmount()

    server.resetHandlers()
    const api2 = recordApi()
    const full = await renderFilm({ complete: true })
    const generate = btn(bar(), '生成第 1 组')
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
    await replaceText(box(full.script, '镜头 3的描述'), '改过的第三镜。')
    await userEvent.click(generate)
    await waitFor(() =>
      expect(api2.videos[0]).toEqual({
        filmVersion: 2,
        generateAudio: DEFAULT_GENERATE_AUDIO,
        model: 'vendor-a-seedance-2-5-flash',
        resolution: DEFAULT_VIDEO_RESOLUTION,
        runVersion: 1,
        video: 'board_video',
      }),
    )
    await userEvent.click(await screen.findByRole('button', { name: /的素材片/ }))
    expect(stageTag()).toBeNull()
    expect(screen.queryByRole('button', { name: '回填提示词' })).toBeNull()
    await userEvent.click(btn(full.script, '镜头 1'))
    await waitFor(() => expect(stageTag()).toBe('@5'))

    const aspect = btn(bar(), '画幅')
    await replaceText(box(full.script, '镜头 3的描述'), '改画幅前再改。')
    await userEvent.click(aspect)
    await userEvent.click(
      within(await screen.findByRole('menu', { name: '画幅' })).getByRole('menuitemradio', {
        name: /^16:9/,
      }),
    )
    await waitFor(() => expect(api2.aspects).toEqual([{ aspectRatio: '16:9', filmVersion: 3 }]))

    let releaseAspect = () => {}
    server.use(
      http.put('*/api/conversations/:id/film/aspect-ratio', async () => {
        await new Promise<void>((r) => {
          releaseAspect = r
        })
        return HttpResponse.json({ detail: '分镜刚被改过，刷新后再改' }, { status: 409 })
      }),
    )
    await userEvent.click(aspect)
    await userEvent.click(
      within(await screen.findByRole('menu', { name: '画幅' })).getByRole('menuitemradio', {
        name: /^1:1/,
      }),
    )
    await waitFor(() => expect(aspect).toBeDisabled())
    act(() => releaseAspect())
    expect(await screen.findByText(/分镜刚被改过，刷新后再改/)).toBeVisible()
    await waitFor(() => expect(aspect).toBeEnabled())
    full.unmount()

    server.resetHandlers()
    const api3 = recordApi()
    await mount({ complete: true, model: 'vendor-a-seedance-2-5' })
    const g3 = btn(await screen.findByRole('group', { name: '出片工具栏' }), '生成第 1 组')
    await waitFor(() => expect(g3).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(within(bar()).getByRole('radio', { name: '样片' }))
    await userEvent.click(g3)
    await waitFor(() => expect(api3.videos[0]).toMatchObject({ draft: true, resolution: '480p' }))
  })

  it('图片替换、生图卡、图片编辑器编辑/再生成/撤销与有新结果角标', async () => {
    const api = recordApi()
    const imgSubs: ImageGenerationIn[] = []
    server.use(
      http.post(
        '*/api/generations/image',
        async ({ request }) =>
          void imgSubs.push((await request.clone().json()) as ImageGenerationIn),
      ),
    )
    const first = await renderFilm()
    const { script } = first

    await userEvent.upload(screen.getByLabelText('选择替换图片'), photo())
    await waitFor(() =>
      expect(api.choices[0]).toMatchObject({ filmVersion: 1, node: 'girl_look', runVersion: 1 }),
    )
    pasteFilesIntoComposer(box(script, '镜头 2 旁白的台词'), [photo()])
    expect(await screen.findByText(/文字中无法粘贴图片/)).toBeVisible()
    pasteFilesIntoComposer(screen.getByRole('button', { name: '打开原图' }), [photo()])
    await waitFor(() => expect(api.choices).toHaveLength(2))

    await userEvent.click(screen.getByRole('button', { name: '编辑图片' }))
    const ed1 = await screen.findByRole('dialog', { name: /^编辑图片/ })
    expect(within(ed1).getByRole('group', { name: '该图片的版本' })).toHaveTextContent('在用')
    pasteTextIntoComposer(box(ed1, '修改要求'), '暖光背景')
    await userEvent.click(btn(ed1, '生成图片'))
    await waitFor(() =>
      expect(imgSubs[0]).toMatchObject({
        aspectRatio: '3:4',
        metadata: { film_node: 'girl_look' },
      }),
    )
    await userEvent.keyboard('{Escape}')

    await userEvent.click(btn(script, '在舞台查看涂鸦滑板场 @4，未选用'))
    await userEvent.click(
      btn(await screen.findByRole('region', { name: '涂鸦滑板场的生图描述' }), '生成图片'),
    )
    await waitFor(() =>
      expect(api.generations).toEqual([{ filmVersion: 1, node: 'park_look', runVersion: 3 }]),
    )
    expect(await screen.findByRole('status', { name: /^生成中/ })).toBeVisible()

    await userEvent.click(btn(script, '镜头 1'))
    const shot1Card = await screen.findByRole('region', { name: '镜头 1的生图描述' })
    expect(btn(shot1Card, '生成图片')).toBeDisabled()
    expect(shot1Card).toHaveTextContent('@1的人物，站在@2的坡面上')
    await userEvent.click(btn(shot1Card, '在舞台查看涂鸦滑板场 @2'))
    await waitFor(() => expect(stageTag()).toBe('@4'))

    await userEvent.click(btn(script, '在舞台查看镜头 2的画面'))
    await userEvent.click(await screen.findByRole('button', { name: '编辑图片' }))
    const ed2 = await screen.findByRole('dialog', { name: /^编辑图片/ })
    const strip2 = within(ed2).getByRole('group', { name: '该图片的版本' })
    await userEvent.click(btn(strip2, '再生成'))
    const tilesBefore = within(strip2).getAllByRole('button').length
    let releaseList = () => {}
    server.use(
      http.get(
        '*/api/generations',
        async () =>
          void (await new Promise<void>((r) => {
            releaseList = r
          })),
      ),
    )
    pasteTextIntoComposer(box(ed2, '修改要求'), '傍晚，')
    await userEvent.click(
      within(ed2)
        .getAllByRole('button', { name: '再生成' })
        .find((b) => !strip2.contains(b)) ?? ed2,
    )
    await waitFor(() => expect(api.generations[1]?.prompt?.text).toContain('傍晚，'))
    expect(api.generations[1]?.prompt?.referenceImageUrls).toHaveLength(1)
    await within(ed2).findByRole('button', { name: '已提交' })
    act(() => releaseList())
    await waitFor(() => expect(within(strip2).getAllByRole('button')).toHaveLength(tilesBefore + 1))
    first.unmount()

    server.resetHandlers()
    const [result, edited] = ['https://ex.com/shot1.png', 'https://ex.com/edited.png']
    const imgJobs = [
      makeGenerationJob({
        kind: 'image',
        metadata: { film_node: 'shot1_view' },
        outputUrl: result,
        sourceUrl: null,
      }),
      makeGenerationJob({
        kind: 'image',
        metadata: { film_node: 'girl_look' },
        outputUrl: edited,
        sourceUrl: 'https://ex.com/base.png',
      }),
    ]
    server.use(
      http.get('*/api/generations', ({ request }) =>
        HttpResponse.json({
          items: new URL(request.url).searchParams.get('kind') === 'image' ? imgJobs : [],
        }),
      ),
    )
    const api2 = recordApi()
    const second = await renderFilm()
    await userEvent.click(await screen.findByRole('button', { name: /有新结果/ }))
    await userEvent.click(
      btn(await screen.findByRole('dialog', { name: /^编辑图片/ }), '选用该图片'),
    )
    await waitFor(() => expect(api2.choices[0]).toMatchObject({ node: 'girl_look', url: edited }))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('button', { name: /有新结果/ })).toBeNull())

    await userEvent.click(btn(second.script, '镜头 1'))
    await screen.findByRole('region', { name: '镜头 1的生成结果' })
    await userEvent.click(screen.getByRole('button', { name: '编辑图片' }))
    const ed3 = await screen.findByRole('dialog', { name: /^编辑图片/ })
    const strip3 = within(ed3).getByRole('group', { name: '该图片的版本' })
    await userEvent.click(btn(strip3, '再生成'))
    expect(
      within(ed3)
        .getAllByRole('button', { name: '再生成' })
        .find((b) => !strip3.contains(b)),
    ).toBeDisabled()
    const [shot1Slot] = within(strip3).getAllByRole('button', { name: /^结果 · / })
    if (shot1Slot === undefined) throw new Error('缺少结果')
    await userEvent.click(shot1Slot)
    await userEvent.click(btn(ed3, '选用该图片'))
    await waitFor(() => expect(stageTag()).toBe('@5'))
    await userEvent.click(btn(ed3, '撤销'))
    await waitFor(() => expect(stageTag()).toBe('镜头 1'))
    expect(api2.choices.at(-1)).toMatchObject({ node: 'shot1_view', url: null })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(stripNames(second.script)).toHaveLength(5))
  })

  it('字里插入/删除图片：机位图保护、@ 菜单与粘贴新图、删唯一引用重排、设定段可插图', async () => {
    const api = recordApi()
    const { script } = await renderFilm()

    const shot2 = box(script, '镜头 2的描述')
    await replaceText(shot2, '只剩这一句。')
    expect(await screen.findByText(/机位图的引用随选用增删/)).toBeVisible()
    expect(chipsIn(shot2)).toEqual(['在舞台查看镜头 2 @5'])

    const shot3 = box(script, '镜头 3的描述')
    await openMention(shot3)
    await userEvent.keyboard('c')
    expect(screen.queryByRole('listbox', { name: '插入参考图' })).toBeNull()
    await userEvent.keyboard('{Backspace}{Backspace}')
    const menu = await openMention(shot3)
    expect(
      within(menu)
        .getAllByRole('option')
        .map((o) => o.getAttribute('aria-label')),
    ).toEqual(['插入金发女生', '插入绒面一脚蹬', '插入绒面一脚蹬', '插入涂鸦滑板场', '从电脑上传'])
    const [shoe] = within(menu).getAllByRole('option', { name: '插入绒面一脚蹬' })
    if (shoe === undefined) throw new Error('缺少选项')
    await userEvent.click(shoe)
    await waitFor(() =>
      expect(api.edits.at(-1)?.edits[0]?.parts?.[0]).toMatch(/^@\{loafer_photo\}/),
    )
    expect(api.edits.at(-1)?.edits[0]).not.toHaveProperty('images')
    expect(api.edits.flatMap(({ edits }) => edits.map((e) => e.target))).not.toContain(
      'shot:board:2',
    )

    let releasePasteSave!: () => void
    const pasteSave = new Promise<void>((r) => {
      releasePasteSave = r
    })
    server.use(
      http.patch('*/api/conversations/:id/film/text', async () => void (await pasteSave), {
        once: true,
      }),
    )
    act(() => shot3.focus())
    pasteFilesIntoComposer(shot3, [photo()])
    expect(await within(shot3).findByRole('img', { name: '新插入的图片 新' })).toBeVisible()
    releasePasteSave()
    await waitFor(() => expect(api.edits.at(-1)?.edits[0]?.images).toHaveLength(1))
    // 镜头 2 的机位图先被引用，新图排在它后面
    await waitFor(() => expect(stripNames(script)).toContain('在舞台查看素材照片1 @6'))

    await replaceText(box(script, '场景'), '户外露天水泥滑板场，坡面喷满涂鸦。')
    await waitFor(() =>
      expect(stripNames(script).some((n) => n?.includes('涂鸦滑板场'))).toBe(false),
    )

    await openMention(box(script, '拍摄与剪辑'))
    // 敲下的 @ 会保存；等它存完，免得卸载时才发出、落进下一条用例
    await waitFor(() => expect(api.edits.at(-1)?.edits[0]?.target).toBe('value:拍摄与剪辑'))
    expect(await screen.findByText('已保存')).toBeVisible()
  })

  it('字里图片上传期间不自动保存，传完后连同期间的修改保存一次', async () => {
    const api = recordApi()
    const upload = holdUploads()
    const { script } = await renderFilm()

    const shot3 = box(script, '镜头 3的描述')
    act(() => shot3.focus())
    pasteFilesIntoComposer(shot3, [photo()])
    pasteTextIntoComposer(shot3, '再走两步。')
    await pastSaveDelay()
    expect(api.edits).toEqual([])

    upload.release()
    await waitFor(() => expect(api.edits).toHaveLength(1))
    expect(api.edits[0]?.edits[0]).toMatchObject({
      images: [expect.any(String)],
      parts: [expect.stringContaining('再走两步。')],
      target: 'shot:board:3',
    })
    await waitFor(() => expect(stripNames(script)).toContain('在舞台查看素材照片1 @6'))
    await pastSaveDelay()
    expect(api.edits).toHaveLength(1)
  })

  it('同段先删靠前的图再粘贴新图：传完后新图仍在字里，图号按保存结果重排', async () => {
    const api = recordApi()
    const upload = holdUploads()
    const { script } = await renderFilm()

    const product = box(script, '产品')
    await replaceText(product, '绒面一脚蹬，鞋底参考@Image3。')
    pasteFilesIntoComposer(product, [photo()])
    await pastSaveDelay()
    expect(api.edits).toEqual([])

    upload.release()
    await waitFor(() =>
      expect(chipsIn(product)).toEqual(['在舞台查看绒面一脚蹬 @2', '在舞台查看素材照片1 @3']),
    )
    expect(api.edits).toEqual([
      {
        edits: [
          {
            images: [expect.any(String)],
            target: 'value:绒面一脚蹬',
            text: '绒面一脚蹬，鞋底参考@{loafer_sole}。@Image1',
          },
        ],
        filmVersion: 1,
      },
    ])
  })

  it('两组共用的设定段在第 2 组改字：图按这一组的编号换回节点，两组仍指向原来的图', async () => {
    const api = recordApi()
    const user = userEvent.setup()
    await renderFilm({ twoGroups: true })
    const productOf = async (group: number) =>
      box(await screen.findByRole('region', { name: `镜头组 ${String(group)}` }), '产品')
    // 第 1 组的人物图排在前面，鞋面、鞋底是 @2、@3；第 2 组没有人物图，是 @1、@2
    expect(chipsIn(await productOf(1))).toEqual([
      '在舞台查看绒面一脚蹬 @2',
      '在舞台查看绒面一脚蹬 @3',
    ])

    await user.click(btn(screen.getByRole('group', { name: '切换镜头组' }), '下一组'))
    const product = await productOf(2)
    expect(chipsIn(product)).toEqual(['在舞台查看绒面一脚蹬 @1', '在舞台查看绒面一脚蹬 @2'])
    act(() => product.focus())
    pasteTextIntoComposer(product, '新款')
    await waitFor(() => expect(api.edits).toHaveLength(1))
    expect(api.edits[0]?.edits).toEqual([
      {
        target: 'value:绒面一脚蹬',
        text: expect.stringContaining(
          '鞋面参考@{loafer_photo}，鞋底参考@{loafer_sole}。',
        ) as string,
      },
    ])
    expect(await screen.findByText('已保存')).toBeVisible()
    expect(chipsIn(await productOf(2))).toEqual([
      '在舞台查看绒面一脚蹬 @1',
      '在舞台查看绒面一脚蹬 @2',
    ])

    await user.click(btn(screen.getByRole('group', { name: '切换镜头组' }), '上一组'))
    const first = await productOf(1)
    expect(first).toHaveTextContent('新款')
    expect(chipsIn(first)).toEqual(['在舞台查看绒面一脚蹬 @2', '在舞台查看绒面一脚蹬 @3'])
  })
})
