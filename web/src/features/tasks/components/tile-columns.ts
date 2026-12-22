/** 选款、选颜色的图格排几列：格子多时排密一些，一屏放得下就不必滚动。 */
export const tileColumns = (count: number, least: number): number =>
  count > 6 ? 4 : count > 4 ? 3 : least
