import type { FilmGroup } from './film.api'

const OPEN_NEW = ''
const OPEN_NODE = ''
const CLOSE = ''

const SHOWN_TOKEN = /@Image(\d+)|([^]*)/g

const DRAFT_TOKEN = /([^]*)|([^]*)/g

export const newImageToken = (url: string): string => `${OPEN_NEW}${url}${CLOSE}`

export const newImageUrl = (token: string): string | undefined =>
  token.startsWith(OPEN_NEW) && token.endsWith(CLOSE) ? token.slice(1, -1) : undefined

export const FILM_TOKEN = SHOWN_TOKEN

const listed = (group: FilmGroup) => group.frames.filter((frame) => frame.number !== null)

export const toDraftText = (text: string, group: FilmGroup): string =>
  text.replace(SHOWN_TOKEN, (token, digits: string | undefined) => {
    if (digits === undefined) return token
    const frame = listed(group).find((item) => item.number === Number(digits))
    return frame === undefined ? token : `${OPEN_NODE}${frame.node}${CLOSE}`
  })

export const toShownText = (text: string, group: FilmGroup): string =>
  text.replace(DRAFT_TOKEN, (token, node: string | undefined) => {
    if (node === undefined) return token
    const frame = listed(group).find((item) => item.node === node)
    return `@Image${String(frame?.number ?? 0)}`
  })

/**
 * 草稿换成改字请求里的写法：已有的图写 `@{节点名}`，与镜头组无关；新图写 `@ImageK`，
 * K 是它在 `images` 里的位置（从 1 起），同一地址只占一项。新图追加进 `images`。
 */
export const toRequestText = (text: string, images: string[]): string =>
  text.replace(DRAFT_TOKEN, (_, node: string | undefined, url: string | undefined) => {
    if (node !== undefined) return `@{${node}}`
    const address = url ?? ''
    if (!images.includes(address)) images.push(address)
    return `@Image${String(images.indexOf(address) + 1)}`
  })
