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
} from '@/shared/api/generated/types.gen'
import { Toaster } from '@/shared/ui/toast'
import type { ArtifactRendererProps } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { editMockFilmShot, seedMockFilm } from '@/testing/mocks/film'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { makeGenerationJob } from '@/testing/generation-job'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_GENERATE_AUDIO, DEFAULT_VIDEO_RESOLUTION } from '../video-generation-options'
import { FilmReader } from './film-reader'

const CONVERSATION_ID = '6d1f0c3e-2b4a-4c8e-9f1d-3a5b7c9e1f20'
const artifact: ArtifactRendererProps['artifact'] = {
  id: 'file:film.icml',
  source: { kind: 'file', path: 'film.icml', version: 1 },
  title: '制作',
  type: 'film',
}

const recordEdits = () => {
  const bodies: FilmTextEditsIn[] = []
  server.use(
    http.patch('*/api/conversations/:conversationId/film/text', async ({ request }) => {
      bodies.push((await request.clone().json()) as FilmTextEditsIn)
    }),
  )
  return bodies
}

const recordVideos = () => {
  const videos: FilmVideoGenerationIn[] = []
  server.use(
    http.post('*/api/conversations/:conversationId/film/video-generations', async ({ request }) => {
      videos.push((await request.clone().json()) as FilmVideoGenerationIn)
    }),
  )
  return videos
}

const mount = async ({
  readOnly = false,
  problems = 0,
  model,
  complete = false,
  sharedBody = false,
}: {
  readOnly?: boolean
  problems?: number
  model?: string
  complete?: boolean
  sharedBody?: boolean
} = {}) => {
  seedMockFilm(CONVERSATION_ID, { complete, model, problems, sharedBody })
  await renderWithProviders(
    <>
      <FilmReader artifact={artifact} conversationId={CONVERSATION_ID} readOnly={readOnly} />
      <Toaster />
    </>,
    { initialPath: '/?shot=1' },
  )
}

const renderFilm = async ({ readOnly = false, complete = false } = {}) => {
  await mount({ complete, readOnly })
  return screen.findByRole('region', { name: '分镜文案' })
}

const chipsIn = (editor: HTMLElement) =>
  within(editor)
    .queryAllByRole('button')
    .map((chip) => chip.getAttribute('aria-label'))

const replaceText = async (editor: HTMLElement, text: string) => {
  editor.focus()
  await userEvent.keyboard('{Control>}a{/Control}')
  pasteTextIntoComposer(editor, text)
}

const recordAspects = () => {
  const bodies: FilmAspectRatioIn[] = []
  server.use(
    http.put('*/api/conversations/:conversationId/film/aspect-ratio', async ({ request }) => {
      bodies.push((await request.clone().json()) as FilmAspectRatioIn)
    }),
  )
  return bodies
}

const pickAspect = async (aspect: HTMLElement, value: string) => {
  await userEvent.click(aspect)
  const menu = await screen.findByRole('menu', { name: '画幅' })
  await userEvent.click(within(menu).getByRole('menuitemradio', { name: new RegExp(`^${value}`) }))
}

const recordImages = () => {
  const choices: FilmImageChoiceIn[] = []
  const generations: FilmImageGenerationIn[] = []
  server.use(
    http.put('*/api/conversations/:conversationId/film/image', async ({ request }) => {
      choices.push((await request.clone().json()) as FilmImageChoiceIn)
    }),
    http.post('*/api/conversations/:conversationId/film/image-generations', async ({ request }) => {
      generations.push((await request.clone().json()) as FilmImageGenerationIn)
    }),
  )
  return { choices, generations }
}

const serveImageJobs = (jobs: ReturnType<typeof makeGenerationJob>[]) =>
  server.use(
    http.get('*/api/generations', ({ request }) =>
      HttpResponse.json({
        items: new URL(request.url).searchParams.get('kind') === 'image' ? jobs : [],
      }),
    ),
  )

const shot1Generation = (over: Partial<ReturnType<typeof makeGenerationJob>>) =>
  makeGenerationJob({
    kind: 'image',
    metadata: { film_node: 'shot1_view' },
    sourceUrl: null,
    ...over,
  })

const stripChips = (script: HTMLElement) =>
  within(within(script).getByRole('group', { name: '参考图' })).getAllByRole('button')

const stripNames = (script: HTMLElement) =>
  stripChips(script).map((chip) => chip.getAttribute('aria-label'))

const photo = () => new File(['photo'], '我的照片.png', { type: 'image/png' })

const stageTag = () =>
  screen.queryByText(/^(@\d+|镜头 \d+)$/, { selector: 'p' })?.textContent ?? null

describe('制作页', () => {
  it('点字里的芯片：舞台看对应图片，左右切图时文案列跟到对应段落', async () => {
    const script = await renderFilm()
    const settings = within(script).getByRole('group', { name: '全局设定' })
    expect(stageTag()).toBe('@1')
    const product = within(settings).getByRole('textbox', { name: '产品' })
    const sole = within(product).getByRole('button', { name: '在舞台查看绒面一脚蹬 @3' })

    await userEvent.click(sole)
    await waitFor(() => expect(stageTag()).toBe('@3'))

    await userEvent.click(screen.getByRole('button', { name: '下一帧' }))
    expect(
      await screen.findByRole('heading', { name: '涂鸦滑板场 · 图像生成' }),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '下一帧' }))
    const shot = within(script).getByRole('group', { name: '镜头 2' })
    await waitFor(() => expect(shot).toHaveAttribute('aria-current', 'true'))
    expect(stageTag()).toBe('@5')
    await userEvent.click(screen.getByRole('button', { name: '下一帧' }))
    await waitFor(() =>
      expect(within(script).getByRole('group', { name: '镜头 1' })).toHaveAttribute(
        'aria-current',
        'true',
      ),
    )
    expect(stageTag()).toBe('镜头 1')
  })

  it('「复制完整提示词」复制的是后端给的这组正文', async () => {
    const served: string[] = []
    server.events.on('response:mocked', async ({ request, response }) => {
      if (request.method !== 'GET' || !new URL(request.url).pathname.endsWith('/film')) return
      const body = (await response.clone().json()) as { film: FilmViewOut }
      served.push(body.film.groups[0]?.prompt ?? '')
    })
    const user = userEvent.setup()
    await renderFilm()
    await user.click(screen.getByRole('button', { name: '复制完整提示词' }))

    expect(served.at(-1)).toContain('参考@Image5，')
    await expect(navigator.clipboard.readText()).resolves.toBe(served.at(-1))
  })

  it('全局设定按节显示：同一标题的几条只写一次标题；「复制全局设定」与发给模型的全局设定逐字一致', async () => {
    const user = userEvent.setup()
    await mount({ sharedBody: true })
    const script = await screen.findByRole('region', { name: '分镜文案' })
    const settings = within(script).getByRole('group', { name: '全局设定' })
    expect(within(settings).getAllByText('人物：')).toHaveLength(1)
    expect(within(settings).getAllByRole('textbox', { name: '人物' })).toHaveLength(2)
    expect(within(settings).getAllByText('声音：')).toHaveLength(1)

    await user.click(within(settings).getByRole('button', { name: '复制全局设定' }))
    const copied = [
      '拍摄与剪辑：',
      '摄影：手持拍摄，带轻微呼吸感，以低机位仰拍和脚部特写为主。',
      '剪辑：全片硬切，快节奏。',
      '',
      '人物：',
      '金发女生，二十岁上下的白人女生，脸型偏长，金色齐耳波波头，长相参考@Image1。',
      '身材高挑匀称，肩宽适中。',
      '',
      '产品：',
      '绒面一脚蹬，浅米色反绒皮的低帮鞋，鞋面参考@Image2，鞋底参考@Image3。',
      '',
      '场景：',
      '户外露天水泥滑板场参考@Image4，坡面和地面喷满街头涂鸦。',
      '',
      '声音：',
      '旁白：年轻女性松弛的中音，普通话，语速偏慢。',
    ].join('\n')
    await expect(navigator.clipboard.readText()).resolves.toBe(copied)

    await user.click(screen.getByRole('button', { name: '复制完整提示词' }))
    await expect(navigator.clipboard.readText()).resolves.toContain(`\n\n${copied}\n\n镜头：\n`)
  })

  it('有没存下的改动时「复制完整提示词」不可用，说明原因；存好后复制的是存好的那一版', async () => {
    const user = userEvent.setup()
    const script = await renderFilm()
    const copy = screen.getByRole('button', { name: '复制完整提示词' })
    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 3的描述' }),
      '改过的第三镜。',
    )

    expect(copy).toHaveAttribute('aria-disabled', 'true')
    await user.hover(copy)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('修改尚未保存，无法复制')

    expect(await screen.findByText('已保存')).toBeInTheDocument()
    await waitFor(() => expect(copy).not.toHaveAttribute('aria-disabled'))
    await user.click(copy)
    await expect(navigator.clipboard.readText()).resolves.toContain('6–9秒 改过的第三镜。')
  })

  it('有没存下的改动时各段的复制按钮也不可用，原因与顶栏相同；存好后复制的是存好的字', async () => {
    const user = userEvent.setup()
    const script = await renderFilm()
    const copy = within(script).getByRole('button', { name: '复制镜头 3' })
    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 3的描述' }),
      '改过的第三镜。',
    )

    expect(copy).toHaveAttribute('aria-disabled', 'true')
    await user.hover(copy)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('修改尚未保存，无法复制')
    expect(within(script).getByRole('button', { name: '复制全局设定' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )

    expect(await screen.findByText('已保存')).toBeInTheDocument()
    await waitFor(() => expect(copy).not.toHaveAttribute('aria-disabled'))
    await user.click(copy)
    await expect(navigator.clipboard.readText()).resolves.toBe('改过的第三镜。')
  })

  it('改了带芯片的那段：写回的字里 @ImageN 照原样，粘贴进来的 @ImageN 也是芯片', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    const scene = within(script).getByRole('textbox', { name: '场景' })
    const original = '户外露天水泥滑板场参考@Image4，坡面和地面喷满街头涂鸦。'
    scene.focus()
    pasteTextIntoComposer(scene, '傍晚，参考@Image1，')

    await waitFor(() => expect(bodies).toHaveLength(1))
    const text = bodies[0]?.edits[0]?.text ?? ''
    expect(bodies[0]?.edits[0]?.target).toBe('value:涂鸦滑板场')
    expect(text.replace('傍晚，参考@Image1，', '')).toBe(original)
    expect(chipsIn(scene).toSorted()).toEqual(['在舞台查看涂鸦滑板场 @4', '在舞台查看金发女生 @1'])
  })

  it('改一句台词只发这一镜：正文原样带回，台词按原来的先后带上各自的 target', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 2 旁白的台词' }),
      '一双就够了。',
    )

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toEqual({
      edits: [
        {
          lines: [{ target: 'line:soft', text: '一双就够了。' }],
          parts: [
            '参考@Image5，高角度俯拍脚部特写，镜头缓慢右移。她坐在坡面边缘，小腿悬空。\n',
            '',
          ],
          target: 'shot:board:2',
        },
      ],
      filmVersion: 1,
    })
    expect(await screen.findByText('已保存')).toBeInTheDocument()
  })

  it('改镜头正文只换中间的字，台词前的换行照旧', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 2的描述' }),
      '参考@Image5，换了一句。',
    )

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]?.edits[0]?.parts).toEqual(['参考@Image5，换了一句。\n', ''])
  })

  it('不合规矩的改动不写回：说清原因，草稿留着', async () => {
    const script = await renderFilm()
    const words = within(script).getByRole('textbox', { name: '镜头 4 旁白的台词' })
    await replaceText(words, ' ')

    expect(await screen.findByRole('alert')).toHaveTextContent('台词不能是空的')
    expect(words).toHaveTextContent(/^\s*$/)
  })

  it('写回时别的段被改过：这段没动就按新版本再发一次', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    editMockFilmShot(CONVERSATION_ID, 4, 'AI 导演改过的第四镜。')
    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 3的描述' }),
      '我改的第三镜。',
    )

    await waitFor(() => expect(bodies.map((body) => body.filmVersion)).toEqual([1, 2]))
    expect(await screen.findByText('AI 导演改过的第四镜。')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '分镜版本冲突' })).not.toBeInTheDocument()
  })

  it('写回时同一段也被改过：问留谁的，留我的就以新版本为底写回', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    editMockFilmShot(CONVERSATION_ID, 3, 'AI 导演改过的第三镜。')
    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 3的描述' }),
      '我改的第三镜。',
    )

    const dialog = await screen.findByRole('dialog', { name: '分镜版本冲突' })
    expect(dialog).toHaveTextContent('镜头 3在编辑期间已被修改')
    await userEvent.click(within(dialog).getByRole('button', { name: '保留我的修改' }))

    await waitFor(() => expect(bodies).toHaveLength(2))
    expect(bodies[1]).toMatchObject({
      edits: [{ parts: ['我改的第三镜。'], target: 'shot:board:3' }],
      filmVersion: 2,
    })
  })

  it('这组参考图列表里有没选用的：出片按钮不可用，状态行写缺几张；没进列表的机位图不算', async () => {
    const videos = recordVideos()
    await renderFilm()
    const bar = screen.getByRole('group', { name: '出片工具栏' })
    const generate = within(bar).getByRole('button', { name: '生成第 1 组' })

    await waitFor(() =>
      expect(bar).toHaveTextContent('1 张参考图尚未选用，无法生成视频；请先生成并选用图片'),
    )
    expect(generate).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(generate)
    expect(videos).toEqual([])
  })

  it('参考图都有图时，先存改了的字再按存好的那一版出这一组：模型默认照文件；素材片进本组，选它舞台就放它', async () => {
    const bodies = recordEdits()
    const videos = recordVideos()
    const script = await renderFilm({ complete: true })
    const bar = screen.getByRole('group', { name: '出片工具栏' })
    expect(within(bar).getByRole('button', { name: '画幅' })).toHaveTextContent('9:16')
    const generate = within(bar).getByRole('button', { name: '生成第 1 组' })
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))

    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 3的描述' }),
      '改过的第三镜。',
    )
    await userEvent.click(generate)
    await waitFor(() => expect(videos).toHaveLength(1))
    expect(bodies).toHaveLength(1)
    expect(videos[0]).toEqual({
      filmVersion: 2,
      generateAudio: DEFAULT_GENERATE_AUDIO,
      model: 'vendor-a-seedance-2-5-flash',
      resolution: DEFAULT_VIDEO_RESOLUTION,
      runVersion: 1,
      video: 'board_video',
    })

    await userEvent.click(await screen.findByRole('button', { name: /的素材片/ }))
    expect(stageTag()).toBeNull()
    expect(screen.queryByRole('button', { name: '回填提示词' })).not.toBeInTheDocument()
    await userEvent.click(within(script).getByRole('button', { name: '镜头 1' }))
    await waitFor(() => expect(stageTag()).toBe('@5'))
  })

  it.each([
    { pick: '720p', sent: { resolution: '720p' } },
    { pick: '样片', sent: { draft: true, resolution: '480p' } },
  ])('选 $pick 出片：发 $sent，不选样片时不带 draft', async ({ pick, sent }) => {
    const videos = recordVideos()
    await mount({ complete: true, model: 'vendor-a-seedance-2-5' })
    const bar = await screen.findByRole('group', { name: '出片工具栏' })
    const generate = within(bar).getByRole('button', { name: '生成第 1 组' })
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))

    await userEvent.click(within(bar).getByRole('radio', { name: pick }))
    await userEvent.click(generate)

    await waitFor(() => expect(videos).toHaveLength(1))
    const { filmVersion: _filmVersion, runVersion: _runVersion, ...choice } = videos[0] ?? {}
    expect(choice).toEqual({
      generateAudio: DEFAULT_GENERATE_AUDIO,
      model: 'vendor-a-seedance-2-5',
      video: 'board_video',
      ...sent,
    })
  })

  it('改画幅：先存改了的字，按存好的那一版发，出片栏的画幅换成答复里的新画幅', async () => {
    const bodies = recordEdits()
    const aspects = recordAspects()
    const script = await renderFilm({ complete: true })
    const aspect = within(screen.getByRole('group', { name: '出片工具栏' })).getByRole('button', {
      name: '画幅',
    })

    await replaceText(
      within(script).getByRole('textbox', { name: '镜头 3的描述' }),
      '改过的第三镜。',
    )
    await pickAspect(aspect, '16:9')

    await waitFor(() => expect(aspects).toHaveLength(1))
    expect(bodies).toHaveLength(1)
    expect(aspects[0]).toEqual({ aspectRatio: '16:9', filmVersion: 2 })
    await waitFor(() => expect(aspect).toHaveTextContent('16:9'))
  })

  it('画幅在改时出片与画幅都不可用；没改成时提示原因，画幅照旧', async () => {
    let answer = () => {}
    server.use(
      http.put('*/api/conversations/:conversationId/film/aspect-ratio', async () => {
        await new Promise<void>((resolve) => {
          answer = resolve
        })
        return HttpResponse.json({ detail: '分镜刚被改过，刷新后再改' }, { status: 409 })
      }),
    )
    await renderFilm({ complete: true })
    const bar = screen.getByRole('group', { name: '出片工具栏' })
    const aspect = within(bar).getByRole('button', { name: '画幅' })
    const generate = within(bar).getByRole('button', { name: '生成第 1 组' })
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))

    await pickAspect(aspect, '1:1')

    await waitFor(() => expect(generate).toHaveAttribute('aria-disabled', 'true'))
    expect(aspect).toBeDisabled()
    act(() => answer())
    expect(await screen.findByText(/分镜刚被改过，刷新后再改$/)).toBeInTheDocument()
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
    expect(aspect).toBeEnabled()
    expect(aspect).toHaveTextContent('9:16')
  })

  it('只读时字与画幅都不可改', async () => {
    const script = await renderFilm({ readOnly: true })
    expect(
      within(screen.getByRole('group', { name: '出片工具栏' })).getByRole('button', {
        name: '画幅',
      }),
    ).toBeDisabled()
    for (const editor of within(script).getAllByRole('textbox'))
      expect(editor).toHaveAttribute('contenteditable', 'false')
  })

  it('分镜检查出问题时只写有几处，交给 AI 导演改', async () => {
    await mount({ problems: 2 })
    expect(await screen.findByText('分镜有 2 处问题，需要 AI 导演修改')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

describe('制作页的图', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('「替换」选一张图：传好就换掉舞台上这张，按读到的两个版本号发', async () => {
    const { choices } = recordImages()
    await renderFilm()
    await userEvent.upload(screen.getByLabelText('选择替换图片'), photo())

    await waitFor(() => expect(choices).toHaveLength(1))
    expect(choices[0]).toMatchObject({ filmVersion: 1, node: 'girl_look', runVersion: 1 })
    const url = choices[0]?.url ?? ''
    await waitFor(() =>
      expect(screen.getByRole('img', { name: '金发女生' })).toHaveAttribute('src', url),
    )
    expect(await screen.findByText('已替换金发女生')).toBeInTheDocument()
  })

  it('点过舞台后粘贴图片也是换这张；往共用的字里贴图不收，只提示贴到画面上', async () => {
    const { choices } = recordImages()
    const script = await renderFilm()
    pasteFilesIntoComposer(within(script).getByRole('textbox', { name: '拍摄与剪辑' }), [photo()])
    expect(await screen.findByText('文字中无法粘贴图片；请将图片粘贴到画面上')).toBeInTheDocument()

    pasteFilesIntoComposer(screen.getByRole('button', { name: '打开原图' }), [photo()])
    await waitFor(() => expect(choices).toHaveLength(1))
    expect(choices[0]?.node).toBe('girl_look')
  })

  it('暂无图片的生成图在舞台上是生成卡：点「生成图片」按这张图发，随即转成生成中', async () => {
    const { generations } = recordImages()
    const script = await renderFilm()
    const strip = within(script).getByRole('group', { name: '参考图' })
    await userEvent.click(
      within(strip).getByRole('button', { name: '在舞台查看涂鸦滑板场 @4，未选用' }),
    )

    const card = await screen.findByRole('region', { name: '涂鸦滑板场的生图描述' })
    expect(within(card).getByRole('heading', { name: '涂鸦滑板场 · 图像生成' })).toBeInTheDocument()
    await userEvent.click(within(card).getByRole('button', { name: '生成图片' }))

    await waitFor(() =>
      expect(generations).toEqual([{ filmVersion: 1, node: 'park_look', runVersion: 1 }]),
    )
    expect(await screen.findByRole('status', { name: /^生成中/ })).toBeInTheDocument()
  })

  it('生成卡：参考图按这张图自己的列表编号，没选用的画空位；有没选用的「生成图片」不可用，写明缺哪几张', async () => {
    const { generations } = recordImages()
    const script = await renderFilm()
    await userEvent.click(within(script).getByRole('button', { name: '镜头 1' }))

    const card = await screen.findByRole('region', { name: '镜头 1的生图描述' })
    const blocker = '参考图尚未选用：涂鸦滑板场，无法生成图片；请先生成并选用图片'
    expect(card).toHaveTextContent(blocker)
    const button = within(card).getByRole('button', { name: '生成图片' })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(blocker)
    expect(card).toHaveTextContent('@1的人物，站在@2的坡面上')
    expect(within(card).getByRole('img', { name: '金发女生 @1' })).toBeVisible()
    expect(within(card).getByRole('img', { name: '涂鸦滑板场 @2' })).toBeVisible()
    expect(card).not.toHaveTextContent('@Image')
    expect(generations).toEqual([])
  })

  it('生成卡：生成好了不自动用上；选用没进列表的机位图后它插进列表，编号、图条、正文引用与舞台都跟着变', async () => {
    const result = 'https://example.com/shot1-result.png'
    serveImageJobs([shot1Generation({ outputUrl: result, status: 'completed' })])
    const { choices } = recordImages()
    const script = await renderFilm()
    await userEvent.click(within(script).getByRole('button', { name: '镜头 1' }))

    const card = await screen.findByRole('region', { name: '镜头 1的生成结果' })
    expect(card).toHaveTextContent('镜头 1 尚未选用图片')
    expect(within(card).getByRole('button', { name: '放大查看镜头 1的生成结果' })).toBeVisible()
    expect(card).toHaveTextContent('参考图尚未选用：涂鸦滑板场，无法生成图片；请先生成并选用图片')
    expect(within(card).getByRole('button', { name: '再生成' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '编辑图片' })).toBeInTheDocument()

    await userEvent.click(within(card).getByRole('button', { name: '选用该图片' }))

    await waitFor(() =>
      expect(choices).toEqual([{ filmVersion: 1, node: 'shot1_view', runVersion: 1, url: result }]),
    )
    await waitFor(() =>
      expect(screen.getByRole('img', { name: '镜头 1' })).toHaveAttribute('src', result),
    )
    expect(stageTag()).toBe('@5')
    expect(stripNames(script)).toEqual([
      '在舞台查看金发女生 @1',
      '在舞台查看绒面一脚蹬 @2',
      '在舞台查看绒面一脚蹬 @3',
      '在舞台查看涂鸦滑板场 @4，未选用',
      '在舞台查看镜头 1 @5',
      '在舞台查看镜头 2 @6',
    ])
    expect(chipsIn(within(script).getByRole('textbox', { name: '镜头 1的描述' }))).toEqual([
      '在舞台查看镜头 1 @5',
    ])
    expect(chipsIn(within(script).getByRole('textbox', { name: '镜头 2的描述' }))).toEqual([
      '在舞台查看镜头 2 @6',
    ])
    expect(within(script).getByRole('group', { name: '镜头 1' })).toHaveAttribute(
      'aria-current',
      'true',
    )
  })

  it('悬停图片芯片出预览卡，「放大」开灯箱', async () => {
    const script = await renderFilm()
    const person = within(script).getByRole('textbox', { name: '人物' })
    await userEvent.hover(within(person).getByRole('button', { name: '在舞台查看金发女生 @1' }))
    const tip = await screen.findByRole('tooltip')
    await userEvent.click(within(tip).getByRole('button', { name: '放大' }))
    expect(await screen.findByRole('dialog', { name: /金发女生/ })).toBeInTheDocument()
  })
})
