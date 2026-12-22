/** 系统是否要求减少动态效果；每次调用读当时的设置。 */
export const prefersReducedMotion = (): boolean =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches
