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

/** 单行的名称：放不下时截断中间、保留结尾，悬停看全名；多款时后面跟「N 款」。 */
export function TaskName({ name, styles }: { name: string; styles: number }) {
  const [head, tail] = splitTail(name)
  return (
    <span className="flex min-w-0 items-center gap-2">
      <h2 className="flex min-w-0 text-title font-semibold" title={name}>
        <span className="truncate">{head}</span>
        {tail === '' ? null : <span className="shrink-0 whitespace-pre">{tail}</span>}
      </h2>
      {styles > 1 ? <Tag className="shrink-0">{styles} 款</Tag> : null}
    </span>
  )
}

// 叠放的封面最多三张，每张向右错开半个身位
const MAX_COVERS = 3

/** 封面：各款的代表图按商品顺序叠放，最多三张；没有图的款不占位，一张都没有时是图片空位。 */
export function CoverStack({ name, urls }: { name: string; urls: readonly string[] }) {
  const shown = urls.slice(0, MAX_COVERS)
  if (shown.length === 0) {
    return <CardImage className="size-12" name={`${name} 的封面`} thumb url={null} />
  }
  return (
    <span aria-label={`${name} 的封面`} className="flex shrink-0" role="img">
      {shown.map((url, index) => (
        <CardImage
          className={cn('size-12 border border-hairline', index > 0 && '-ml-6')}
          key={url}
          name=""
          thumb
          url={url}
        />
      ))}
    </span>
  )
}
