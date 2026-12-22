import { Toaster as SonnerToaster, toast } from 'sonner'

export { toast }

export function Toaster() {
  return (
    <SonnerToaster
      duration={4000}
      position="top-center"
      toastOptions={{
        unstyled: true,
        classNames: {
          // sonner 直接拼接基础与状态类名，需通过 data-type 属性选择器提升状态背景色优先级。
          // 顶部有页签等入口：报错以外的提示不拦鼠标，盖住的仍能点；报错停在上面不消失，便于看完。
          toast:
            'not-data-[type=error]:pointer-events-none flex w-full items-center gap-2 rounded-md bg-inverse-surface py-2 pr-2.5 pl-4 text-label text-inverse-on-surface shadow-[var(--shadow-3)] data-[type=error]:bg-error-container data-[type=error]:text-on-error-container',
          actionButton:
            'pointer-events-auto ui-focus ml-auto cursor-pointer rounded-sm px-2 py-1 font-semibold whitespace-nowrap text-inverse-primary in-data-[type=error]:text-on-error-container in-data-[type=error]:underline in-data-[type=error]:underline-offset-3',
          closeButton: 'ui-focus cursor-pointer rounded-full',
        },
      }}
    />
  )
}
