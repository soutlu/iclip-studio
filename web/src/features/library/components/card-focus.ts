import { handBackFocus } from '@/shared/lib/hand-back-focus'

export const cardOpenerProps = (cardId: string) => ({ 'data-open-card': cardId })

export const focusCardOpener = (root: HTMLElement | null, cardId: string): boolean => {
  const button = root?.querySelector<HTMLElement>(`[data-open-card="${cardId}"]`)
  handBackFocus(button)
  return button != null
}
