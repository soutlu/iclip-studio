import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FilmTextEditsIn,
  FilmVideoGenerationIn,
  FilmViewOut,
} from '@/shared/api/generated/types.gen'
import { Toaster, toast } from '@/shared/ui/toast'
import type { ArtifactRendererProps } from '@/shared/workbench'
import { pasteFilesIntoComposer, pasteTextIntoComposer } from '@/testing/editor'
import { editMockFilmShot, resetMockFilm, seedMockFilm } from '@/testing/mocks/film'
import { loginAs, mockAuthUser } from '@/testing/mocks/handlers'
import { server } from '@/testing/mocks/server'
import { resetMockWorkspace } from '@/testing/mocks/workspace'
import { renderWithProviders } from '@/testing/render'
import { DEFAULT_GENERATE_AUDIO } from '../video-generation-options'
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
  )
  return { edits, videos }
}
const chipsIn = (el: HTMLElement) =>
  within(el)
    .queryAllByRole('button')
    .map((c) => c.getAttribute('aria-label'))
const box = (root: HTMLElement, name: string) => within(root).getByRole('textbox', { name })
const btn = (root: HTMLElement, name: string | RegExp) => within(root).getByRole('button', { name })
const replaceText = async (editor: HTMLElement, text: string) => {
  editor.focus()
  await userEvent.keyboard('{Control>}a{/Control}')
  pasteTextIntoComposer(editor, text)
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
const bar = () => screen.getByRole('group', { name: '出片工具栏' })

describe('FilmReader · 制作页', () => {
  beforeEach(() => {
    loginAs(mockAuthUser)
    vi.stubGlobal('createImageBitmap', async () => ({ close: () => {}, height: 800, width: 600 }))
  })
  afterEach(() => {
    toast.dismiss()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('全局设定分节与复制、只读与问题提示', async () => {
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

  it('台词与芯片写回，别人改过时自动合并或提示版本冲突', async () => {
    const api = recordApi()
    const user = userEvent.setup()
    const first = await renderFilm()
    const { script } = first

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

    expect(await screen.findByText('已保存')).toBeVisible()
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

  it('样片按当前分镜与默认参数提交；画幅修改失败时提示并可重选', async () => {
    const api = recordApi()
    await mount({ complete: true, model: 'vendor-a-seedance-2-5' })
    const generate = btn(await screen.findByRole('group', { name: '出片工具栏' }), '生成第 1 组')
    await waitFor(() => expect(generate).not.toHaveAttribute('aria-disabled'))
    await userEvent.click(within(bar()).getByRole('radio', { name: '样片' }))
    await userEvent.click(generate)
    await waitFor(() =>
      expect(api.videos).toEqual([
        {
          draft: true,
          filmVersion: 1,
          generateAudio: DEFAULT_GENERATE_AUDIO,
          model: 'vendor-a-seedance-2-5',
          resolution: '480p',
          runVersion: 1,
          video: 'board_video',
        },
      ]),
    )

    server.use(
      http.put('*/api/conversations/:id/film/aspect-ratio', () =>
        HttpResponse.json({ detail: '分镜刚被改过，刷新后再改' }, { status: 409 }),
      ),
    )
    const aspect = btn(bar(), '画幅')
    await userEvent.click(aspect)
    await userEvent.click(
      within(await screen.findByRole('menu', { name: '画幅' })).getByRole('menuitemradio', {
        name: /^1:1/,
      }),
    )
    expect(await screen.findByText(/分镜刚被改过，刷新后再改/)).toBeVisible()
    await waitFor(() => expect(aspect).toBeEnabled())
    expect(aspect).toHaveTextContent('9:16')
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
