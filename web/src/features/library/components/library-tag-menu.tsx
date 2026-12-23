import { useRef, useState } from 'react'
import { Button, IconButton } from '@/shared/ui/button'
import { MenuItem, MenuRoot, MenuSeparator, MenuSurface, MenuTrigger } from '@/shared/ui/menu'
import { PopupAnchor, PopupRoot, PopupSurface } from '@/shared/ui/popup'
import { useDeleteLibraryTag } from '../library-tag-admin.api'
import { descendantCountOf, type LibraryTag } from '../library-tags'

type LibraryTagMenuProps = {
  tag: LibraryTag
  onRename: () => void
  onDescribe?: () => void
  onAddChild?: (() => void) | undefined
  /** 上移、下移；搜索时列表不全，不给。到头的那个方向给 null。 */
  move?: { up: (() => void) | null; down: (() => void) | null } | undefined
  onDeleted?: () => void
}

/** 一个标签或维度的「更多」：菜单，以及在同一处弹出的删除确认。 */
export function LibraryTagMenu({
  tag,
  onRename,
  onDescribe,
  onAddChild,
  move,
  onDeleted,
}: LibraryTagMenuProps) {
  const [confirming, setConfirming] = useState(false)
  const remove = useDeleteLibraryTag()
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 等菜单收起、焦点交还之后再做，否则新开的输入框和弹层会被抢走焦点
  const afterCloseRef = useRef<(() => void) | null>(null)
  const later = (action: () => void) => {
    afterCloseRef.current = action
  }

  // 删成时这一行已经不在了，mutate 的回调不会再跑，所以等它的结果
  const confirmDelete = async () => {
    try {
      await remove.mutateAsync(tag.id)
      onDeleted?.()
    } catch {
      // 失败已经提示，确认框留着可以再试
    }
  }

  return (
    <PopupRoot onOpenChange={setConfirming} open={confirming}>
      <MenuRoot>
        <PopupAnchor asChild>
          <MenuTrigger asChild>
            <IconButton
              data-confirming={confirming || undefined}
              label={`管理${tag.name}`}
              name="more"
              ref={triggerRef}
              size="xs"
            />
          </MenuTrigger>
        </PopupAnchor>
        <MenuSurface
          align="end"
          onCloseAutoFocus={(event) => {
            const action = afterCloseRef.current
            afterCloseRef.current = null
            if (action === null) return
            event.preventDefault()
            action()
          }}
        >
          <MenuItem icon="edit" onSelect={() => later(onRename)}>
            重命名
          </MenuItem>
          {onDescribe === undefined ? null : (
            <MenuItem icon="file" onSelect={() => later(onDescribe)}>
              编辑说明
            </MenuItem>
          )}
          {onAddChild === undefined ? null : (
            <MenuItem icon="add" onSelect={() => later(onAddChild)}>
              添加小类
            </MenuItem>
          )}
          {move === undefined ? null : (
            <>
              <MenuItem disabled={move.up === null} icon="move-up" onSelect={() => move.up?.()}>
                上移
              </MenuItem>
              <MenuItem
                disabled={move.down === null}
                icon="move-down"
                onSelect={() => move.down?.()}
              >
                下移
              </MenuItem>
            </>
          )}
          <MenuSeparator />
          <MenuItem destructive icon="delete" onSelect={() => later(() => setConfirming(true))}>
            删除
          </MenuItem>
        </MenuSurface>
      </MenuRoot>

      <PopupSurface
        align="end"
        aria-label={`删除「${tag.name}」`}
        className="w-75 p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          triggerRef.current?.focus()
        }}
        sideOffset={4}
      >
        <p className="text-body font-medium wrap-anywhere">删除「{tag.name}」？</p>
        <p className="mt-1 text-ui text-on-surface-variant">{consequenceOf(tag)}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={() => setConfirming(false)} size="compact" variant="ghost">
            取消
          </Button>
          <Button
            loading={remove.isPending}
            onClick={() => void confirmDelete()}
            size="compact"
            variant="danger"
          >
            删除
          </Button>
        </div>
      </PopupSurface>
    </PopupRoot>
  )
}

const consequenceOf = (tag: LibraryTag): string => {
  const below = descendantCountOf(tag)
  const children = below === 0 ? '' : `其下 ${below} 个标签将一并删除，`
  const videos =
    tag.count === 0
      ? '目前没有视频使用'
      : `灵感库 ${tag.count} 条视频将去掉${below === 0 ? '该标签' : '这些标签'}`
  return `${children}${videos}。此操作无法撤销。`
}
