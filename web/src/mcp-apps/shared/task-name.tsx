import { cn } from '@/shared/lib/utils'
import { Tag } from '@/shared/ui/tag'
import { CardImage } from './media'

/**
 * 名称拆成前段与始终显示的结尾：以版本号（`_V2`）结尾时留最后三段（编号、国家、版本号），否则留最后两段；
 * 不按下划线分段的名称不拆。
 */
const splitTail = (name: string): [string, string] => {
  const parts = name.split('_')
  const keep = /^V\d+$/i.test(parts.at(-1) ?? '') ? 3 : 2
  if (parts.length <= keep) return [name, '']
  return [parts.slice(0, -keep).join('_'), `_${parts.slice(-keep).join('_')}`]
}

/**
 * 单行的名称：放不下时截断中间、保留结尾，悬停看全名；多款时后面跟「N 款」。
 * 详情的头部是标题（`heading`）；列表行整行是一个按钮，名称只是行里的一段文字。
 */
export function TaskName({
  heading = true,
  name,
  styles,
}: {
  name: string
  styles: number
  heading?: boolean
}) {
  const [head, tail] = splitTail(name)
  const Name = heading ? 'h2' : 'span'
  return (
    <span className="flex min-w-0 items-center gap-2">
      {/* 窄到连结尾都放不下时裁掉，不压到「N 款」上 */}
      <Name
        className={cn('flex min-w-0 overflow-hidden', heading && 'text-title font-semibold')}
        title={name}
      >
        <span className="truncate">{head}</span>
        {tail === '' ? null : <span className="shrink-0 whitespace-pre">{tail}</span>}
      </Name>
      {styles > 1 ? <Tag className="shrink-0">{styles} 款</Tag> : null}
    </span>
  )
}

// 叠放的封面最多三张，每张向右错开半个身位
const MAX_COVERS = 3

/**
 * 封面：各款的代表图按商品顺序叠放，最多三张；没有图的款不占位，一张都没有时是图片空位。
 * `dense` 用在列表行：卡片窄时封面缩小、叠得更紧，给名称留出位置。
 */
export function CoverStack({
  dense = false,
  name,
  urls,
}: {
  name: string
  urls: readonly string[]
  dense?: boolean
}) {
  const shown = urls.slice(0, MAX_COVERS)
  const size = cn('size-12', dense && '@max-2xl:size-10')
  if (shown.length === 0) {
    return <CardImage className={size} name={`${name} 的封面`} thumb url={null} />
  }
  return (
    <span aria-label={`${name} 的封面`} className="flex shrink-0" role="img">
      {shown.map((url, index) => (
        <CardImage
          className={cn(
            size,
            'border border-hairline',
            index > 0 && '-ml-6',
            index > 0 && dense && '@max-2xl:-ml-7',
          )}
          key={url}
          name=""
          thumb
          url={url}
        />
      ))}
    </span>
  )
}
