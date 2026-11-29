import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FilmImageChoiceIn,
  FilmImageGenerationIn,
  FilmTextEditsIn,
  ImageGenerationIn,
} from '@/shared/api/generated/types.gen'
import { Toaster } from '@/shared/ui/toast'
import type { ArtifactRendererProps } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { makeGenerationJob } from '@/testing/generation-job'
import { seedMockFilm } from '@/testing/mocks/film'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { renderWithProviders } from '@/testing/render'
import { SUBMIT_HOLD_MS } from '../use-submit-lock'
import { FilmReader } from './film-reader'

const CONVERSATION_ID = '6d1f0c3e-2b4a-4c8e-9f1d-3a5b7c9e1f20'
const artifact: ArtifactRendererProps['artifact'] = {
  id: 'file:film.icml',
  source: { kind: 'file', path: 'film.icml', version: 1 },
  title: '制作',
  type: 'film',
}

const mount = async ({ sharedBody = false }: { sharedBody?: boolean } = {}) => {
  seedMockFilm(CONVERSATION_ID, { sharedBody })
  await renderWithProviders(
    <>
      <FilmReader artifact={artifact} conversationId={CONVERSATION_ID} readOnly={false} />
      <Toaster />
    </>,
    { initialPath: '/?shot=1' },
  )
}

const renderFilm = async () => {
  await mount()
  return screen.findByRole('region', { name: '分镜文案' })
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

const chipsIn = (editor: HTMLElement) =>
  within(editor)
    .queryAllByRole('button')
    .map((chip) => chip.getAttribute('aria-label'))

const replaceText = async (editor: HTMLElement, text: string) => {
  editor.focus()
  await userEvent.keyboard('{Control>}a{/Control}')
  pasteTextIntoComposer(editor, text)
}

const stripNames = (script: HTMLElement) =>
  within(within(script).getByRole('group', { name: '参考图' }))
    .getAllByRole('button')
    .map((chip) => chip.getAttribute('aria-label'))

const photo = () => new File(['photo'], '我的照片.png', { type: 'image/png' })

const stageTag = () =>
  screen.queryByText(/^(@\d+|镜头 \d+)$/, { selector: 'p' })?.textContent ?? null

describe('制作页的图片编辑器', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
  })

  it('有图的那张能开编辑器：标题写图的名字，第一格叫「在用」，提交的编辑按这张图的画幅、带上它的标记', async () => {
    const submissions: ImageGenerationIn[] = []
    server.use(
      http.post('*/api/generations/image', async ({ request }) => {
        submissions.push((await request.clone().json()) as ImageGenerationIn)
      }),
    )
    await renderFilm()
    await userEvent.click(screen.getByRole('button', { name: '编辑图片' }))

    const editor = await screen.findByRole('dialog', { name: /^编辑图片/ })
    expect(editor).toHaveTextContent('金发女生')
    expect(within(editor).getByRole('group', { name: '该图片的版本' })).toHaveTextContent('在用')
    pasteTextIntoComposer(
      within(editor).getByRole('textbox', { name: '修改要求' }),
      '把背景换成傍晚的暖光',
    )
    await userEvent.click(within(editor).getByRole('button', { name: '生成图片' }))

    await waitFor(() => expect(submissions).toHaveLength(1))
    expect(submissions[0]).toMatchObject({
      aspectRatio: '3:4',
      metadata: { film_node: 'girl_look' },
    })
  })

  it('生成图的版本条末尾有「再生成」：输入卡装着这张图的描述，没改就按文件里的出，改过的这一次带上', async () => {
    const { generations } = recordImages()
    const script = await renderFilm()
    await userEvent.click(within(script).getByRole('button', { name: '在舞台查看镜头 2的画面' }))
    await userEvent.click(await screen.findByRole('button', { name: '编辑图片' }))
    const editor = await screen.findByRole('dialog', { name: /^编辑图片/ })
    const strip = within(editor).getByRole('group', { name: '该图片的版本' })
    await userEvent.click(within(strip).getByRole('button', { name: '再生成' }))

    const box = within(editor).getByRole('textbox', { name: '修改要求' })
    expect(box).toHaveTextContent('金发女生的脚部特写')
    const send = () =>
      within(editor)
        .getAllByRole('button', { name: '再生成' })
        .find((button) => !strip.contains(button))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    await user.click(send() ?? editor)
    await waitFor(() => expect(generations).toHaveLength(1))
    expect(generations[0]).toEqual({ filmVersion: 1, node: 'shot2_view', runVersion: 1 })
    await within(editor).findByRole('button', { name: '已提交' })

    act(() => {
      vi.advanceTimersByTime(SUBMIT_HOLD_MS)
    })
    await waitFor(() => expect(send()).toBeDefined())
    pasteTextIntoComposer(box, '傍晚，')
    await user.click(send() ?? editor)
    await waitFor(() => expect(generations).toHaveLength(2))
    expect(generations[1]?.prompt?.text).toContain('傍晚，')
    expect(generations[1]?.prompt?.text).toContain('@Image1的脚部特写')
    expect(generations[1]?.prompt?.referenceImageUrls).toHaveLength(1)
    vi.useRealTimers()
  })

  it('「再生成」受理后立刻显示「已提交」，图片记录在后台刷新，不等它回来', async () => {
    const { generations } = recordImages()
    const script = await renderFilm()
    await userEvent.click(within(script).getByRole('button', { name: '在舞台查看镜头 2的画面' }))
    await userEvent.click(await screen.findByRole('button', { name: '编辑图片' }))
    const editor = await screen.findByRole('dialog', { name: /^编辑图片/ })
    const strip = within(editor).getByRole('group', { name: '该图片的版本' })
    await userEvent.click(within(strip).getByRole('button', { name: '再生成' }))
    const tiles = within(strip).getAllByRole('button').length

    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    server.use(
      http.get('*/api/generations', async () => {
        await held
      }),
    )
    const send = within(editor)
      .getAllByRole('button', { name: '再生成' })
      .find((button) => !strip.contains(button))
    await userEvent.click(send ?? editor)

    await waitFor(() => expect(generations).toHaveLength(1))
    await within(editor).findByRole('button', { name: '已提交' })

    act(() => release())
    await waitFor(() => expect(within(strip).getAllByRole('button')).toHaveLength(tiles + 1))
  })

  it('这张图的参考图有没选用的：「再生成」与生成卡一样拦住，写同一句原因，按钮与回车都不提交', async () => {
    serveImageJobs([
      shot1Generation({ outputUrl: 'https://example.com/shot1-result.png', status: 'completed' }),
    ])
    const { generations } = recordImages()
    const script = await renderFilm()
    await userEvent.click(within(script).getByRole('button', { name: '镜头 1' }))
    await screen.findByRole('region', { name: '镜头 1的生成结果' })
    await userEvent.click(screen.getByRole('button', { name: '编辑图片' }))
    const editor = await screen.findByRole('dialog', { name: /^编辑图片/ })
    const strip = within(editor).getByRole('group', { name: '该图片的版本' })
    await userEvent.click(within(strip).getByRole('button', { name: '再生成' }))

    expect(editor).toHaveTextContent('参考图尚未选用：涂鸦滑板场，无法生成图片；请先生成并选用图片')
    const send = within(editor)
      .getAllByRole('button', { name: '再生成' })
      .find((button) => !strip.contains(button))
    expect(send).toBeDisabled()
    const box = within(editor).getByRole('textbox', { name: '修改要求' })
    box.focus()
    await userEvent.keyboard('{Enter}')
    expect(generations).toEqual([])
  })

  it('生成过、没选用的那张也能开编辑器：选用再撤销，机位图进列表又移出，舞台一直跟着这张图，编号跟着还原', async () => {
    const result = 'https://example.com/shot1-result.png'
    serveImageJobs([shot1Generation({ outputUrl: result, status: 'completed' })])
    const { choices } = recordImages()
    const script = await renderFilm()
    await userEvent.click(within(script).getByRole('button', { name: '镜头 1' }))
    await screen.findByRole('region', { name: '镜头 1的生成结果' })
    expect(stageTag()).toBe('镜头 1')
    await userEvent.click(screen.getByRole('button', { name: '编辑图片' }))

    const editor = await screen.findByRole('dialog', { name: /^编辑图片/ })
    const strip = within(editor).getByRole('group', { name: '该图片的版本' })
    expect(strip).not.toHaveTextContent('在用')
    expect(within(editor).getByRole('img', { name: '结果' })).toHaveAttribute('src', result)
    await userEvent.click(within(editor).getByRole('button', { name: '选用该图片' }))

    await waitFor(() => expect(choices).toHaveLength(1))
    expect(choices[0]).toMatchObject({ node: 'shot1_view', url: result })
    expect(await within(editor).findByText('已选用')).toBeInTheDocument()
    expect(strip).toHaveTextContent('在用')
    await waitFor(() => expect(stageTag()).toBe('@5'))

    await userEvent.click(within(editor).getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(choices).toHaveLength(2))
    expect(choices[1]).toMatchObject({ node: 'shot1_view', url: null })
    await waitFor(() => expect(strip).not.toHaveTextContent('在用'))
    expect(within(editor).getByRole('button', { name: '选用该图片' })).toBeInTheDocument()
    await waitFor(() => expect(stageTag()).toBe('镜头 1'))
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(editor).not.toBeInTheDocument())
    expect(stripNames(script)).toEqual([
      '在舞台查看金发女生 @1',
      '在舞台查看绒面一脚蹬 @2',
      '在舞台查看绒面一脚蹬 @3',
      '在舞台查看涂鸦滑板场 @4，未选用',
      '在舞台查看镜头 2 @5',
    ])
    expect(chipsIn(within(script).getByRole('textbox', { name: '镜头 1的描述' }))).toEqual([])
    expect(chipsIn(within(script).getByRole('textbox', { name: '镜头 2的描述' }))).toEqual([
      '在舞台查看镜头 2 @5',
    ])
  })

  it('编辑出了新结果，舞台挂「有新结果」；点开就是那条，「选用该图片」给它换地址，换上后角标消失', async () => {
    const edited = 'https://example.com/edited.png'
    serveImageJobs([
      makeGenerationJob({
        kind: 'image',
        metadata: { film_node: 'girl_look' },
        outputUrl: edited,
        sourceUrl: 'https://example.com/base.png',
      }),
    ])
    const { choices } = recordImages()
    await renderFilm()

    await userEvent.click(await screen.findByRole('button', { name: /有新结果/ }))
    const editor = await screen.findByRole('dialog', { name: /^编辑图片/ })
    await userEvent.click(within(editor).getByRole('button', { name: '选用该图片' }))

    await waitFor(() => expect(choices).toHaveLength(1))
    expect(choices[0]).toMatchObject({ node: 'girl_look', url: edited })
    await userEvent.keyboard('{Escape}')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /有新结果/ })).not.toBeInTheDocument(),
    )
  })
})

describe('制作页字里插入、删除图片', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const openMention = async (editor: HTMLElement) => {
    act(() => editor.focus())
    await userEvent.keyboard('@')
    return screen.findByRole('listbox', { name: '插入参考图' })
  }

  it('粘贴的图传好后在原位置是「新」芯片，保存时按 M+1 起编并带上地址；保存后按实际编号显示，图条多出这张', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    const shot3 = within(script).getByRole('textbox', { name: '镜头 3的描述' })
    act(() => shot3.focus())
    pasteFilesIntoComposer(shot3, [photo()])

    expect(await within(shot3).findByRole('img', { name: '新插入的图片 新' })).toBeInTheDocument()
    await waitFor(() => expect(bodies).toHaveLength(1))
    const [edit] = bodies[0]?.edits ?? []
    expect(edit?.target).toBe('shot:board:3')
    expect(edit?.parts?.[0]).toMatch(/^@Image6低机位脚部特写/)
    expect(edit?.images).toHaveLength(1)

    await waitFor(() => expect(chipsIn(shot3)).toEqual(['在舞台查看素材照片1 @5']))
    expect(stripNames(script)).toContain('在舞台查看素材照片1 @5')
    expect(chipsIn(within(script).getByRole('textbox', { name: '镜头 2的描述' }))).toEqual([
      '在舞台查看镜头 2 @6',
    ])
  })

  it('从 @ 菜单选一张已在列表里的图：插入它原来的编号，不带新图；机位图不在菜单里；@ 后继续打字则关闭菜单', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    const shot3 = within(script).getByRole('textbox', { name: '镜头 3的描述' })
    await openMention(shot3)
    await userEvent.keyboard('c')
    expect(screen.queryByRole('listbox', { name: '插入参考图' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Backspace}{Backspace}')

    const menu = await openMention(shot3)
    expect(
      within(menu)
        .getAllByRole('option')
        .map((option) => option.getAttribute('aria-label')),
    ).toEqual(['插入金发女生', '插入绒面一脚蹬', '插入绒面一脚蹬', '插入涂鸦滑板场', '从电脑上传'])

    const [upper] = within(menu).getAllByRole('option', { name: '插入绒面一脚蹬' })
    if (upper === undefined) throw new Error('菜单里没有绒面一脚蹬')
    await userEvent.click(upper)

    expect(chipsIn(shot3)).toEqual(['在舞台查看绒面一脚蹬 @2'])
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]?.edits[0]).not.toHaveProperty('images')
    expect(bodies[0]?.edits[0]?.parts?.[0]).toMatch(/^@Image2低机位/)
    expect(await screen.findByText('已保存')).toBeInTheDocument()
    expect(stripNames(script)).toHaveLength(5)
  })

  it('删掉某张图唯一的一处引用：保存后图条少了这张，后面的编号跟着减', async () => {
    const script = await renderFilm()
    expect(stripNames(script)).toContain('在舞台查看涂鸦滑板场 @4，未选用')
    await replaceText(
      within(script).getByRole('textbox', { name: '场景' }),
      '户外露天水泥滑板场，坡面和地面喷满街头涂鸦。',
    )

    await waitFor(() =>
      expect(stripNames(script).some((name) => name?.includes('涂鸦滑板场'))).toBe(false),
    )
    expect(stripNames(script)).toHaveLength(4)
    expect(chipsIn(within(script).getByRole('textbox', { name: '镜头 2的描述' }))).toEqual([
      '在舞台查看镜头 2 @4',
    ])
  })

  it('镜头开头的机位图引用删不掉：改动不收，提示去镜头上取消选用', async () => {
    const bodies = recordEdits()
    const script = await renderFilm()
    const shot2 = within(script).getByRole('textbox', { name: '镜头 2的描述' })
    await replaceText(shot2, '只剩这一句。')

    expect(
      await screen.findByText('机位图的引用随选用增删，无法删除或移动；请在镜头上取消选用'),
    ).toBeInTheDocument()
    expect(chipsIn(shot2)).toEqual(['在舞台查看镜头 2 @5'])
    expect(shot2).toHaveTextContent(/^参考@5，高角度俯拍/)
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 900)))
    expect(bodies).toHaveLength(0)
  })

  it('共用段（拍法、声音、shared 元素描述）不给插入入口，非共用元素照样有', async () => {
    await mount({ sharedBody: true })
    const script = await screen.findByRole('region', { name: '分镜文案' })
    const [person, body] = within(script).getAllByRole('textbox', { name: '人物' })
    if (person === undefined || body === undefined) throw new Error('人物下应有两段')
    expect(body).toHaveTextContent('身材高挑匀称')

    for (const editor of [
      within(script).getByRole('textbox', { name: '拍摄与剪辑' }),
      within(script).getByRole('textbox', { name: '声音' }),
      body,
    ]) {
      act(() => editor.focus())
      await userEvent.keyboard('@')
      expect(screen.queryByRole('listbox', { name: '插入参考图' })).not.toBeInTheDocument()
    }
    await openMention(person)
  })
})
