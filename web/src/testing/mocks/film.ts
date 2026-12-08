import { http, HttpResponse } from 'msw'
import type {
  FilmAspectRatioIn,
  FilmFrameOut,
  FilmGroupOut,
  FilmImageChoiceIn,
  FilmImageGenerationIn,
  FilmTextEditsIn,
  FilmVideoGenerationIn,
  FilmViewOut,
} from '@/shared/api/generated/types.gen'
import { ASPECT_RATIOS } from '@/shared/lib/aspect-ratio'
import apparelImage from './assets/apparel.webp'
import backpackImage from './assets/backpack.webp'
import loafersImage from './assets/loafers.webp'
import { acceptMockImage, acceptMockVideo, putMockWorkspaceFile } from './workspace'

const FILM_PATH = 'film.icml'
const RUN_PATH = 'film.icrun'

type MockImage = Pick<FilmFrameOut, 'aspectRatio' | 'kind' | 'label' | 'node'> & {
  photo: string | null
  description: string | null
}

// 字和工程文件里一样存：图写成 @{节点名}；读出时按这组的引用先后编成 @ImageN
type MockGroup = Omit<FilmGroupOut, 'frames' | 'prompt'>

type MockFilm = Omit<FilmViewOut, 'groups'> & { groups: MockGroup[]; images: MockImage[] }

const films = new Map<string, MockFilm>()
const chosen = new Map<string, Map<string, string | null>>()
const SEEDED_CHOICES: ReadonlyMap<string, string> = new Map([
  ['girl_look', apparelImage],
  ['shot2_view', backpackImage],
])
const COMPLETE_CHOICES: ReadonlyMap<string, string> = new Map([
  ['park_look', `${backpackImage}?view=park`],
  ['shot1_view', `${apparelImage}?view=shot1`],
])
let generatedCount = 0

const FILM_SOURCE = [
  '<?icml using="iclip-studio/film@1"?>',
  '<Film version="1">',
  '  <Element id="金发女生" type="人物">二十岁上下的白人女生，脸型偏长，金色齐耳波波头。</Element>',
  '  <!-- 其余节点略 -->',
  '</Film>',
  '',
].join('\n')

const RUN_SOURCE = '<?icml using="iclip-studio/run@1"?>\n<Run version="1"/>\n'

const generated = (
  node: string,
  label: string,
  aspectRatio: string,
  description: string,
): MockImage => ({
  aspectRatio,
  description,
  kind: 'generated',
  label,
  node,
  photo: null,
})

const photo = (node: string, label: string, url: string): MockImage => ({
  aspectRatio: null,
  description: null,
  kind: 'photo',
  label,
  node,
  photo: url,
})

const mockImages = (): MockImage[] => [
  generated(
    'girl_look',
    '金发女生',
    '3:4',
    '画面是用手机实拍的，真实自然。二十岁上下的白人女生，金色齐耳波波头。',
  ),
  photo('loafer_photo', '绒面一脚蹬', loafersImage),
  photo('loafer_sole', '绒面一脚蹬', `${loafersImage}?side=sole`),
  generated('park_look', '涂鸦滑板场', '9:16', '户外露天水泥滑板场，坡面和地面喷满街头涂鸦。'),
  generated(
    'shot1_view',
    '镜头 1',
    '9:16',
    '@{girl_look}的人物，站在@{park_look}的坡面上，双手把长板横扛在肩后。',
  ),
  generated(
    'shot2_view',
    '镜头 2',
    '9:16',
    '高角度俯拍@{girl_look}的脚部特写，她坐在坡面边缘，小腿悬空。',
  ),
]

const mockGroup = (): MockGroup => ({
  aspectRatio: '9:16',
  index: 1,
  model: 'vendor-a-seedance-2-5-flash',
  seconds: 12,
  settings: [
    {
      images: [],
      kind: 'shooting',
      label: '拍摄与剪辑',
      target: 'value:拍摄与剪辑',
      text: '摄影：手持拍摄，带轻微呼吸感，以低机位仰拍和脚部特写为主。\n剪辑：全片硬切，快节奏。',
    },
    {
      images: [],
      kind: 'element',
      label: '人物',
      target: 'value:金发女生',
      text: '金发女生，二十岁上下的白人女生，脸型偏长，金色齐耳波波头，长相参考@{girl_look}。',
    },
    {
      images: [],
      kind: 'element',
      label: '人物',
      target: 'value:金发女生身材',
      text: '身材高挑匀称，肩宽适中。',
    },
    {
      images: [],
      kind: 'element',
      label: '产品',
      target: 'value:绒面一脚蹬',
      text: '绒面一脚蹬，浅米色反绒皮的低帮鞋，鞋面参考@{loafer_photo}，鞋底参考@{loafer_sole}。',
    },
    {
      images: [],
      kind: 'element',
      label: '场景',
      target: 'value:涂鸦滑板场',
      text: '户外露天水泥滑板场参考@{park_look}，坡面和地面喷满街头涂鸦。',
    },
    {
      images: [],
      kind: 'voice',
      label: '声音',
      target: 'value:旁白声音',
      text: '旁白：年轻女性松弛的中音，普通话，语速偏慢。',
    },
  ],
  shots: [
    {
      end: 3,
      lines: [],
      parts: ['低机位仰拍全景，镜头缓慢后拉。女生站在坡面上，双手把一块长板横扛在肩后。'],
      start: 0,
      target: 'shot:board:1',
      view: 'shot1_view',
    },
    {
      end: 6,
      lines: [{ role: '旁白', target: 'line:soft', text: '软得像拖鞋，稳得像板鞋。' }],
      parts: ['高角度俯拍脚部特写，镜头缓慢右移。她坐在坡面边缘，小腿悬空。\n', ''],
      start: 3,
      target: 'shot:board:2',
      view: 'shot2_view',
    },
    {
      end: 9,
      lines: [],
      parts: ['低机位脚部特写，镜头缓慢左移。画面只有她的小腿和鞋，她在水泥地面上向前走。'],
      start: 6,
      target: 'shot:board:3',
      view: null,
    },
    {
      end: 12,
      lines: [{ role: '旁白', target: 'line:street', text: '滑板场到街角，一双就够了。' }],
      parts: ['高角度俯拍全景，她把长板竖在右腿边。', ''],
      start: 9,
      target: 'shot:board:4',
      view: null,
    },
  ],
  video: 'board_video',
})

// 与第 1 组共用「产品」一段；这组前面没有人物图，同一张鞋图在两组里编号不同
const streetGroup = (board: MockGroup): MockGroup => ({
  aspectRatio: board.aspectRatio,
  index: 2,
  model: board.model,
  seconds: 3,
  settings: board.settings.filter((setting) => setting.target === 'value:绒面一脚蹬'),
  shots: [
    {
      end: 3,
      lines: [],
      parts: ['低机位脚部特写，她踩着长板滑过街角。'],
      start: 0,
      target: 'shot:street:1',
      view: null,
    },
  ],
  video: 'street_video',
})

const CITE = /@\{([^{}]+)\}/g

const citedIn = (text: string) => [...text.matchAll(CITE)].map((match) => match[1] ?? '')

const viewCite = (node: string) => `参考@{${node}}，`

/** 这组视频的参考图：设定各段再到各镜头正文里引用到的图，按第一次出现的先后。 */
const listedOf = (group: MockGroup): string[] => [
  ...new Set(
    [
      ...group.settings.map((setting) => setting.text),
      ...group.shots.flatMap((shot) => shot.parts),
    ].flatMap(citedIn),
  ),
]

const rendered = (group: MockGroup) => {
  const listed = listedOf(group)
  const numbered = (text: string) =>
    text.replace(CITE, (_, node: string) => `@Image${String(listed.indexOf(node) + 1)}`)
  return {
    listed,
    settings: group.settings.map((setting) => ({ ...setting, text: numbered(setting.text) })),
    shots: group.shots.map((shot) => ({ ...shot, parts: shot.parts.map(numbered) })),
  }
}

const placeView = (group: MockGroup, node: string, cited: boolean): MockGroup => {
  const cite = viewCite(node)
  const shots = group.shots.map((shot) => {
    if (shot.view !== node) return shot
    const [head = '', ...rest] = shot.parts
    const lead = head.length - head.trimStart().length
    const body = head.slice(lead)
    if (cited === body.startsWith(cite)) return shot
    const next = cited ? cite + body : body.slice(cite.length)
    return { ...shot, parts: [head.slice(0, lead) + next, ...rest] }
  })
  return shots.every((shot, index) => shot === group.shots[index]) ? group : { ...group, shots }
}

const placeViews = (groups: readonly MockGroup[], picks: ReadonlyMap<string, string | null>) =>
  groups.map((group) =>
    group.shots.reduce(
      (placed, shot) =>
        shot.view === null
          ? placed
          : placeView(placed, shot.view, (picks.get(shot.view) ?? null) !== null),
      group,
    ),
  )

export const seedMockFilm = (
  conversationId: string,
  options: {
    problems?: number
    model?: string | undefined
    complete?: boolean
    twoGroups?: boolean
    musicDescription?: string
  } = {},
) => {
  const filmVersion = putMockWorkspaceFile(conversationId, FILM_PATH, FILM_SOURCE)
  const runVersion = putMockWorkspaceFile(conversationId, RUN_PATH, RUN_SOURCE)
  const problems = options.problems ?? 0
  const picks = new Map<string, string | null>([
    ...SEEDED_CHOICES,
    ...(options.complete === true ? COMPLETE_CHOICES : []),
  ])
  chosen.set(conversationId, picks)
  const group = {
    ...mockGroup(),
    ...(options.model === undefined ? {} : { model: options.model }),
  }
  const groups = options.twoGroups === true ? [group, streetGroup(group)] : [group]
  films.set(conversationId, {
    filmVersion,
    groups: problems > 0 ? [] : placeViews(groups, picks),
    images: mockImages(),
    musicDescription: options.musicDescription ?? null,
    problems,
    runVersion,
  })
}

export const editMockFilmShot = (conversationId: string, shot: number, text: string) => {
  const film = films.get(conversationId)
  if (film === undefined) return
  films.set(conversationId, {
    ...film,
    filmVersion: putMockWorkspaceFile(conversationId, FILM_PATH, FILM_SOURCE),
    groups: film.groups.map((group) => ({
      ...group,
      shots: group.shots.map((item, index) =>
        index === shot - 1 ? { ...item, lines: [], parts: [text] } : item,
      ),
    })),
  })
}

export const resetMockFilm = () => {
  films.clear()
  chosen.clear()
  generatedCount = 0
}

const imageOf = (film: MockFilm, node: string) => film.images.find((image) => image.node === node)

const requireImage = (film: MockFilm, node: string): MockImage => {
  const image = imageOf(film, node)
  if (image === undefined) throw new Error(`假数据里没有图片节点 ${node}`)
  return image
}

const resolvedPrompt = (
  image: MockImage,
  labelOf: (node: string) => string,
  urlOf: (node: string) => string | null,
): Pick<FilmFrameOut, 'missing' | 'prompt'> => {
  if (image.description === null) return { missing: [], prompt: null }
  const references = [...new Set(citedIn(image.description))]
  const missing = references.flatMap((node) => (urlOf(node) === null ? [labelOf(node)] : []))
  const prompt: NonNullable<FilmFrameOut['prompt']> = []
  let cursor = 0
  for (const match of image.description.matchAll(CITE)) {
    const text = image.description.slice(cursor, match.index)
    if (text !== '') prompt.push({ kind: 'text', text })
    cursor = match.index + match[0].length
    const node = match[1] ?? ''
    prompt.push({
      kind: 'image',
      label: labelOf(node),
      node,
      number: references.indexOf(node) + 1,
      url: urlOf(node),
    })
  }
  const rest = image.description.slice(cursor)
  if (rest !== '') prompt.push({ kind: 'text', text: rest })
  return { missing, prompt }
}

const seconds = (value: number) => String(value)

const videoPrompt = (group: Pick<FilmGroupOut, 'settings' | 'shots'>): string => {
  const sections: { label: string; texts: string[] }[] = []
  for (const setting of group.settings) {
    const label = setting.label ?? ''
    const last = sections.at(-1)
    if (last?.label === label) last.texts.push(setting.text)
    else sections.push({ label, texts: [setting.text] })
  }
  const shots = group.shots.map((shot) => {
    const text = shot.parts.reduce((joined, part, index) => {
      const line = shot.lines[index - 1]
      return joined + (line === undefined ? '' : `{${line.text}}`) + part
    }, '')
    return `${seconds(shot.start)}–${seconds(shot.end)}秒 ${text}`
  })
  return [
    '根据下面的全局设定要求和镜头描述生成一段写实视频。',
    '',
    sections.map((section) => `${section.label}：\n${section.texts.join('\n')}`).join('\n\n'),
    '',
    '镜头：',
    ...shots,
    '不要生成字幕，不要生成背景音乐。',
  ].join('\n')
}

const urlsOf = (conversationId: string, film: MockFilm) => {
  const picks = chosen.get(conversationId) ?? new Map<string, string | null>()
  return (node: string): string | null => {
    if (picks.has(node)) return picks.get(node) ?? null
    return imageOf(film, node)?.photo ?? null
  }
}

const resolved = (conversationId: string, film: MockFilm): FilmViewOut => {
  const urlOf = urlsOf(conversationId, film)
  const labelOf = (node: string) => imageOf(film, node)?.label ?? node
  const frameOf = (node: string, number: number | null): FilmFrameOut => {
    const image = requireImage(film, node)
    return {
      aspectRatio: image.aspectRatio,
      kind: image.kind,
      label: image.label,
      node,
      number,
      url: urlOf(node),
      ...resolvedPrompt(image, labelOf, urlOf),
    }
  }
  return {
    filmVersion: film.filmVersion,
    groups: film.groups.map((group) => {
      const { listed, settings, shots } = rendered(group)
      // 再是没被引用的机位图，最后是生图描述里引用了、还不在其中的图；边走边追加
      const shown = [...listed]
      for (const shot of group.shots)
        if (shot.view !== null && !shown.includes(shot.view)) shown.push(shot.view)
      for (const node of shown)
        for (const cited of citedIn(imageOf(film, node)?.description ?? ''))
          if (!shown.includes(cited)) shown.push(cited)
      return {
        ...group,
        frames: shown.map((node, index) => frameOf(node, index < listed.length ? index + 1 : null)),
        prompt: videoPrompt({ settings, shots }),
        settings,
        shots,
      }
    }),
    musicDescription: film.musicDescription,
    problems: film.problems,
    runVersion: film.runVersion,
  }
}

const versionsMatch = (film: MockFilm, body: { filmVersion: number; runVersion: number | null }) =>
  body.filmVersion === film.filmVersion && body.runVersion === film.runVersion

const rejected = (detail: string) => HttpResponse.json({ detail }, { status: 422 })

// 改字请求里的图：已有的图写 @{节点名}，新图写 @ImageK，指本条 images 的第 K 张
const REQUESTED_IMAGE = /@\{([^{}]*)\}|@Image([1-9]\d*)/g

const VIEW_LOCKED = '机位图的引用随选用增删；请在镜头上取消选用'

const applyEdits = (
  film: MockFilm,
  body: FilmTextEditsIn,
  urlOf: (node: string) => string | null,
): Pick<MockFilm, 'groups' | 'images'> | string => {
  const views = new Set(
    film.groups.flatMap((group) => group.shots.flatMap((shot) => shot.view ?? [])),
  )
  const citedViews = (texts: readonly string[]) =>
    texts
      .flatMap(citedIn)
      .filter((node) => views.has(node))
      .join()
  const added: MockImage[] = []
  const nodeFor = (url: string): string => {
    const same =
      film.images.find((image) => urlOf(image.node) === url) ??
      added.find((image) => image.photo === url)
    if (same !== undefined) return same.node
    const taken = new Set([...film.images, ...added].map((image) => image.node))
    let number = 1
    while (taken.has(`素材照片${String(number)}`)) number += 1
    const name = `素材照片${String(number)}`
    added.push(photo(name, name, url))
    return name
  }
  const written = new Map<string, string[]>()
  for (const edit of body.edits) {
    const shot = film.groups
      .flatMap((group) => group.shots)
      .find((item) => item.target === edit.target)
    const setting = film.groups
      .flatMap((group) => group.settings)
      .find((item) => item.target === edit.target)
    let before: string[]
    let texts: string[]
    if (shot !== undefined) {
      const lines = edit.lines ?? []
      const parts = edit.parts ?? []
      if (parts.length !== lines.length + 1) return '镜头的文字和台词对不上，刷新后再改'
      if (lines.map((line) => line.target).join() !== shot.lines.map((line) => line.target).join())
        return '台词只能改字，不能删、不能加，也不能调先后；要动台词跟 AI 导演说'
      if (lines.some((line) => line.text.trim() === '')) return '台词不能是空的'
      if (parts.join('').trim() === '') return '镜头的文字不能是空的'
      before = shot.parts
      texts = parts
    } else if (setting !== undefined) {
      if ((edit.text ?? '').trim() === '') return '这段字不能是空的'
      before = [setting.text]
      texts = [edit.text ?? '']
    } else {
      return '要改的这段字找不到了，刷新后再改'
    }
    const images = edit.images ?? []
    const used = new Set<number>()
    let failure: string | undefined
    const after = texts.map((text) =>
      text.replace(
        REQUESTED_IMAGE,
        (token, node: string | undefined, digits: string | undefined) => {
          if (node !== undefined) {
            if (imageOf(film, node) === undefined)
              failure ??= '文本中引用的图片不存在，请刷新后重试'
            return token
          }
          const url = images[Number(digits) - 1]
          if (url === undefined) {
            failure ??= `文本中的 @Image${String(digits)} 无对应图片，请刷新后重试`
            return token
          }
          used.add(Number(digits))
          return `@{${nodeFor(url)}}`
        },
      ),
    )
    if (failure !== undefined) return failure
    if (used.size !== images.length) return '插入的图片与文本不匹配，请刷新后重试'
    if (citedViews(before) !== citedViews(after)) return VIEW_LOCKED
    if (shot?.view != null) {
      const cite = viewCite(shot.view)
      const opens = (parts: readonly string[]) => (parts[0] ?? '').trimStart().startsWith(cite)
      if (opens(before) !== opens(after)) return VIEW_LOCKED
    }
    written.set(edit.target, after)
  }
  const lineEdits = new Map(body.edits.map((edit) => [edit.target, edit.lines ?? []]))
  return {
    groups: film.groups.map((group) => ({
      ...group,
      settings: group.settings.map((setting) => {
        const text = setting.target === null ? undefined : written.get(setting.target)?.[0]
        return text === undefined ? setting : { ...setting, text }
      }),
      shots: group.shots.map((shot) => {
        const parts = shot.target === null ? undefined : written.get(shot.target)
        if (parts === undefined) return shot
        const lines = lineEdits.get(shot.target ?? '') ?? []
        return {
          ...shot,
          lines: shot.lines.map((line, index) => ({ ...line, text: lines[index]?.text ?? '' })),
          parts,
        }
      }),
    })),
    images: [...film.images, ...added],
  }
}

const missingText = (labels: readonly string[]) =>
  `以下参考图尚未选用：${labels.join('、')}；无法生成`

export const filmHandlers = [
  http.get('*/api/conversations/:conversationId/film', ({ params }) => {
    const conversationId = String(params['conversationId'])
    const film = films.get(conversationId)
    if (film === undefined) return HttpResponse.json({ detail: '没有工程文件' }, { status: 404 })
    return HttpResponse.json({ film: resolved(conversationId, film) })
  }),

  http.patch('*/api/conversations/:conversationId/film/text', async ({ params, request }) => {
    const conversationId = String(params['conversationId'])
    const film = films.get(conversationId)
    if (film === undefined) return HttpResponse.json({ detail: '没有工程文件' }, { status: 404 })
    const body = (await request.json()) as FilmTextEditsIn
    if (body.filmVersion !== film.filmVersion)
      return HttpResponse.json({ detail: '分镜刚被改过，刷新后再改' }, { status: 409 })
    if (film.problems > 0) return rejected('分镜有问题，等 AI 导演改好再改')
    const edited = applyEdits(film, body, urlsOf(conversationId, film))
    if (typeof edited === 'string') return rejected(edited)
    const next = {
      ...film,
      ...edited,
      filmVersion: putMockWorkspaceFile(conversationId, FILM_PATH, FILM_SOURCE),
    }
    films.set(conversationId, next)
    return HttpResponse.json({ film: resolved(conversationId, next) })
  }),

  http.put('*/api/conversations/:conversationId/film/image', async ({ params, request }) => {
    const conversationId = String(params['conversationId'])
    const film = films.get(conversationId)
    if (film === undefined) return HttpResponse.json({ detail: '没有工程文件' }, { status: 404 })
    const body = (await request.json()) as FilmImageChoiceIn
    if (!versionsMatch(film, body))
      return HttpResponse.json({ detail: '分镜刚被改过，刷新后再换' }, { status: 409 })
    const image = imageOf(film, body.node)
    if (image === undefined) return rejected('要换的这张图找不到了，刷新后再换')
    const picks = chosen.get(conversationId) ?? new Map<string, string | null>()
    chosen.set(conversationId, picks)
    if (body.url === null && image.kind === 'photo')
      return rejected('这张图是你给的，只能换成另一张，不能清空')
    picks.set(body.node, body.url)
    if (image.kind === 'photo') {
      const next = {
        ...film,
        filmVersion: putMockWorkspaceFile(conversationId, FILM_PATH, FILM_SOURCE),
      }
      films.set(conversationId, next)
      return HttpResponse.json({ film: resolved(conversationId, next) })
    }
    const groups = film.groups.map((group) => placeView(group, body.node, body.url !== null))
    const placed = groups.some((group, index) => group !== film.groups[index])
    const next = {
      ...film,
      filmVersion: placed
        ? putMockWorkspaceFile(conversationId, FILM_PATH, FILM_SOURCE)
        : film.filmVersion,
      groups,
      runVersion: putMockWorkspaceFile(conversationId, RUN_PATH, RUN_SOURCE),
    }
    films.set(conversationId, next)
    return HttpResponse.json({ film: resolved(conversationId, next) })
  }),

  http.put('*/api/conversations/:conversationId/film/aspect-ratio', async ({ params, request }) => {
    const conversationId = String(params['conversationId'])
    const film = films.get(conversationId)
    if (film === undefined) return HttpResponse.json({ detail: '没有工程文件' }, { status: 404 })
    const body = (await request.json()) as FilmAspectRatioIn
    if (body.filmVersion !== film.filmVersion)
      return HttpResponse.json({ detail: '分镜刚被改过，刷新后再改' }, { status: 409 })
    if (!ASPECT_RATIOS.some((ratio) => ratio === body.aspectRatio))
      return rejected(`不支持 ${body.aspectRatio} 画幅，可选 ${ASPECT_RATIOS.join('、')}`)
    const views = new Set(
      film.groups.flatMap((group) => group.shots.flatMap((shot) => shot.view ?? [])),
    )
    const reshaped = (image: MockImage): MockImage =>
      views.has(image.node) && image.aspectRatio !== null
        ? { ...image, aspectRatio: body.aspectRatio }
        : image
    const changed =
      film.groups.some((group) => group.aspectRatio !== body.aspectRatio) ||
      film.images.some((image) => reshaped(image) !== image)
    if (!changed) return HttpResponse.json({ film: resolved(conversationId, film) })
    const next = {
      ...film,
      filmVersion: putMockWorkspaceFile(conversationId, FILM_PATH, FILM_SOURCE),
      groups: film.groups.map((group) => ({ ...group, aspectRatio: body.aspectRatio })),
      images: film.images.map(reshaped),
    }
    films.set(conversationId, next)
    return HttpResponse.json({ film: resolved(conversationId, next) })
  }),

  http.post(
    '*/api/conversations/:conversationId/film/image-generations',
    async ({ params, request }) => {
      const conversationId = String(params['conversationId'])
      const film = films.get(conversationId)
      if (film === undefined) return HttpResponse.json({ detail: '没有工程文件' }, { status: 404 })
      const body = (await request.json()) as FilmImageGenerationIn
      if (!versionsMatch(film, body))
        return HttpResponse.json({ detail: '分镜刚被改过，刷新后再生成' }, { status: 409 })
      const image = imageOf(film, body.node)
      if (image?.kind !== 'generated' || image.description === null)
        return rejected('用户给的图不能按描述生成')
      const urlOf = urlsOf(conversationId, film)
      const missing = [...new Set(citedIn(image.description))].filter(
        (node) => urlOf(node) === null,
      )
      if (missing.length > 0)
        return rejected(missingText(missing.map((node) => imageOf(film, node)?.label ?? node)))
      generatedCount += 1
      const created = acceptMockImage({
        conversationId,
        metadata: { film_node: body.node },
        outputUrl: `${backpackImage}?generated=${String(generatedCount)}`,
        prompt: body.prompt?.text ?? image.description,
      })
      return HttpResponse.json({ jobId: created.id }, { status: 202 })
    },
  ),

  http.post(
    '*/api/conversations/:conversationId/film/video-generations',
    async ({ params, request }) => {
      const conversationId = String(params['conversationId'])
      const film = films.get(conversationId)
      if (film === undefined) return HttpResponse.json({ detail: '没有工程文件' }, { status: 404 })
      const body = (await request.json()) as FilmVideoGenerationIn
      if (body.filmVersion !== film.filmVersion || body.runVersion !== film.runVersion)
        return HttpResponse.json({ detail: '分镜刚被改过，刷新后再出片' }, { status: 409 })
      const group = film.groups.find((item) => item.video === body.video)
      if (group === undefined) return rejected('这一组已经不在分镜里了')
      const urlOf = urlsOf(conversationId, film)
      const { listed, settings, shots } = rendered(group)
      const missing = listed.filter((node) => urlOf(node) === null)
      if (missing.length > 0)
        return rejected(missingText(missing.map((node) => imageOf(film, node)?.label ?? node)))
      const prompt = videoPrompt({ settings, shots })
      const created = acceptMockVideo({
        conversationId,
        metadata: { film_node: group.video },
        prompt,
        request: {
          aspect_ratio: group.aspectRatio,
          generate_audio: body.generateAudio,
          model: body.model,
          prompt,
          resolution: body.resolution,
          seconds: group.seconds,
          shot_index: group.index,
          ...(body.draft === true ? { provider_options: { draft: true } } : {}),
        },
        shotIndex: group.index,
      })
      return HttpResponse.json({ jobId: created.id }, { status: 202 })
    },
  ),
]
