import type { LucideProps } from 'lucide-react'

export const LoadingGlyph = ({ strokeWidth: _strokeWidth, ...props }: LucideProps) => (
  <svg fill="none" viewBox="0 0 24 24" {...props}>
    <circle
      cx={12}
      cy={12}
      r={9}
      strokeWidth={2.2}
      style={{ stroke: 'var(--color-chat-hairline)' }}
    />
    <circle
      cx={12}
      cy={12}
      r={9}
      stroke="currentColor"
      strokeDasharray="56 56"
      strokeDashoffset={38}
      strokeLinecap="round"
      strokeWidth={2.2}
    />
  </svg>
)

export const CopyGlyph = ({ strokeWidth: _strokeWidth, ...props }: LucideProps) => (
  <svg fill="none" viewBox="0 0 16 16" {...props}>
    <path
      d="M13.3334 5.33301H6.66671C5.93033 5.33301 5.33337 5.92996 5.33337 6.66634V13.333C5.33337 14.0694 5.93033 14.6663 6.66671 14.6663H13.3334C14.0698 14.6663 14.6667 14.0694 14.6667 13.333V6.66634C14.6667 5.92996 14.0698 5.33301 13.3334 5.33301Z"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.3}
    />
    <path
      d="M2.66671 10.6663C1.93337 10.6663 1.33337 10.0663 1.33337 9.33301V2.66634C1.33337 1.93301 1.93337 1.33301 2.66671 1.33301H9.33337C10.0667 1.33301 10.6667 1.93301 10.6667 2.66634"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.3}
    />
  </svg>
)
