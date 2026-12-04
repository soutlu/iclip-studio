import type { KeyboardEvent, ReactNode } from 'react'
import { DialogRoot, DialogSurface } from '@/shared/ui/dialog'
import { ConfirmScopeProvider, useConfirmScope } from './inline-confirm-scope'

type LibraryViewerFrameProps = {
  onClose: () => void
  onRestoreFocus: () => boolean
  onKeyDown?: ((event: KeyboardEvent<HTMLDivElement>) => void) | undefined
  /** 没有展开中的就地确认时，Esc 先交给它；它 `preventDefault` 就不关详情。 */
  onEscapeKeyDown?: ((event: globalThis.KeyboardEvent) => void) | undefined
  children: ReactNode
  outside?: ReactNode
}

export function LibraryViewerFrame({
  onClose,
  onRestoreFocus,
  onKeyDown,
  onEscapeKeyDown,
  children,
  outside,
}: LibraryViewerFrameProps) {
  const confirms = useConfirmScope()
  return (
    <DialogRoot
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      open
    >
      <DialogSurface
        aria-describedby={undefined}
        bare
        className="inset-0 top-0 left-0 grid h-full max-h-none w-full max-w-none translate-x-0 translate-y-0 place-items-center max-sm:top-0 max-sm:max-h-none md:p-6 lg:px-22 lg:py-8"
        onCloseAutoFocus={(event) => {
          if (onRestoreFocus()) event.preventDefault()
        }}
        onEscapeKeyDown={(event) => {
          if (confirms.open !== null) {
            event.preventDefault()
            confirms.cancel()
            return
          }
          onEscapeKeyDown?.(event)
        }}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
        overlayClassName="bg-scrim/60 backdrop-blur-sm"
      >
        {/* 手机宽整页一起滚、底栏吸底：scroll-padding 留出底栏的高度，聚焦或滚到的控件不会落在底栏后面。 */}
        <div className="relative flex size-full max-h-215 min-h-0 max-w-310 overflow-hidden bg-surface-container-lowest text-on-surface shadow-[var(--shadow-3)] max-md:scroll-pb-[calc(var(--control-height-lg)+var(--spacing)*8+env(safe-area-inset-bottom))] max-md:flex-col max-md:overflow-y-auto md:rounded-2xl">
          <ConfirmScopeProvider value={confirms}>{children}</ConfirmScopeProvider>
        </div>
        {outside}
      </DialogSurface>
    </DialogRoot>
  )
}
