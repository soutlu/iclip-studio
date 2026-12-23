import { useState } from 'react'
import { METRICS } from './publication-format'
import type { MetricKey, MetricValues } from './publications.api'

/** 趋势图在看哪一项：点过的那一项，它没有值时取第一项有值的；`charted` 是能看趋势又有值的各项。 */
export const useTrendMetric = (metrics: readonly MetricKey[], values: MetricValues | undefined) => {
  const [picked, setPicked] = useState<MetricKey>('views')
  const charted = metrics.filter((key) => METRICS[key].additive && values?.[key] !== undefined)
  return { charted, select: setPicked, selected: charted.includes(picked) ? picked : charted[0] }
}
