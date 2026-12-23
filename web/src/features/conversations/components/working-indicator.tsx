import { cn } from '@/shared/lib/utils'
import './working-indicator.css'

type WorkingIndicatorProps = {
  label: string
  /** 停着等人（如等待审批）时不动。 */
  still?: boolean | undefined
}

/** 对话末尾的进行中提示：一开一合的场记板加一句状态。 */
export function WorkingIndicator({ label, still = false }: WorkingIndicatorProps) {
  return (
    <div className="inline-flex items-center gap-2 text-body-sm text-chat-muted-text" role="status">
      <Clapperboard still={still} />
      <span className={cn(!still && 'animate-pulse')}>{label}</span>
    </div>
  )
}

function Clapperboard({ still }: { still: boolean }) {
  return (
    <svg
      aria-hidden
      className={cn(
        'size-(--icon-lg) shrink-0 overflow-visible text-on-surface-muted',
        still && 'opacity-60',
      )}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.6}
      viewBox="0 0 24 24"
    >
      <path d="M3 10.6h17.2a.8.8 0 0 1 .8.8v7.2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <g className="working-clapper-arm" data-still={still || undefined}>
        <path d="M3 10.6V8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1.8a.8.8 0 0 1-.8.8z" />
        <path d="m7.7 6 1.9 4.6M14 6l1.9 4.6" />
      </g>
    </svg>
  )
}
