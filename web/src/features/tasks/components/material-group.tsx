import type { HTMLAttributes, ReactNode } from 'react'

type MaterialGroupProps = Pick<
  HTMLAttributes<HTMLDivElement>,
  'onDragEnter' | 'onDragLeave' | 'onDragOver' | 'onDrop'
> & {
  name: string
  note?: string | undefined
  /** 与前一组是同一款的另一个颜色，挨得近一些。 */
  joined?: boolean
  dragOver?: boolean
  children: ReactNode
}

/** 一组素材：上面是格子（`MaterialTile`），下面写名称与说明。 */
export function MaterialGroup({
  children,
  dragOver = false,
  joined = false,
  name,
  note,
  ...dragHandlers
}: MaterialGroupProps) {
  return (
    <div
      aria-label={note === undefined ? name : `${name} ${note}`}
      data-drop={dragOver ? '' : undefined}
      data-joined={joined ? '' : undefined}
      data-part="group"
      role="group"
      {...dragHandlers}
    >
      <ul className="flex flex-wrap gap-2" data-part="tiles">
        {children}
      </ul>
      <p className="mt-1.5 flex w-max flex-col gap-0.5 text-label" data-part="label">
        <b className="font-semibold text-on-surface">{name}</b>
        {note === undefined ? null : <span className="text-on-surface-variant">{note}</span>}
      </p>
    </div>
  )
}
