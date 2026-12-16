import type { ReactNode } from 'react'

export function ConsentTitle({ children }: { children: ReactNode }) {
  return <h1 className="text-title font-semibold text-balance text-on-surface">{children}</h1>
}
