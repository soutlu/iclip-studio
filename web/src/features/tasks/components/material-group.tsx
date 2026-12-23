import type { HTMLAttributes, ReactNode } from 'react'
import { groupByStyle } from '../style-groups'

/** 一块素材：上面写标题（款号、参考视频），下面是一组或几组（`MaterialGroup`），换行时整块一起换。 */
export function MaterialSection({ children, name }: { name: string; children: ReactNode }) {
  return (
    <div data-part="section">
      <p className="mb-1.5 w-max text-label font-semibold text-on-surface" data-part="heading">
        {name}
      </p>
      <div className="task-material-groups">{children}</div>
    </div>
  )
}

/** 产品图：一款一块，款号写在上面，同款的各个颜色并排；`children` 画其中一个颜色的一组。 */
export function StyleSections<T>({
  children,
  products,
  styleNoOf,
}: {
  products: readonly T[]
  styleNoOf: (product: T) => string
  children: (product: T, position: number) => ReactNode
}) {
  return groupByStyle(products, styleNoOf).map(({ colors, styleNo }) => (
    <MaterialSection key={styleNo} name={styleNo}>
      {colors.map(({ position, product }) => children(product, position))}
    </MaterialSection>
  ))
}

type MaterialGroupProps = Pick<
  HTMLAttributes<HTMLDivElement>,
  'onDragEnter' | 'onDragLeave' | 'onDragOver' | 'onDrop'
> & {
  /** 读屏用的名字，如「SDLS26012W BLACK」。 */
  label: string
  /** 写在格子下面，如颜色。 */
  note?: string | undefined
  dragOver?: boolean
  children: ReactNode
}

/** 一组素材的格子（`MaterialTile`），下面可以写一行说明。 */
export function MaterialGroup({
  children,
  dragOver = false,
  label,
  note,
  ...dragHandlers
}: MaterialGroupProps) {
  return (
    <div
      aria-label={label}
      data-drop={dragOver ? '' : undefined}
      data-part="group"
      role="group"
      {...dragHandlers}
    >
      <ul className="flex flex-wrap gap-2" data-part="tiles">
        {children}
      </ul>
      {note === undefined ? null : (
        <p className="mt-1.5 w-max text-label text-on-surface-variant" data-part="label">
          {note}
        </p>
      )}
    </div>
  )
}
