import { delay, http, HttpResponse } from 'msw'
import apparelImage from './assets/apparel.webp'
import backpackImage from './assets/backpack.webp'
import loafersImage from './assets/loafers.webp'

type MockCatalogImage = { path: string; url: string; colorName: string }

/** 固定读取失败的款号。 */
export const MOCK_FAILING_STYLE_NO = 'DEMO-ERR'

const image = (name: string, url: string, colorName: string): MockCatalogImage => ({
  colorName,
  path: `/catalog-images/ERP/demo/${name}.webp`,
  url,
})

// 演示用的假款号：单色款四张图；多色款三种颜色，黑色里有一张读不到的图。
// 另给演示需求单里的款号配图，颜色与演示需求单里的颜色对得上，新建和编辑需求单时品牌、商品图与颜色能同时出现。
// 其余款号（如 SBLS2407M、NMUMHB2505）查不到，颜色要自己填
const STYLES: Readonly<Record<string, readonly MockCatalogImage[]>> = {
  SDLS26012W: [
    image('sdls26012w-a', apparelImage, 'BEIGE'),
    image('sdls26012w-b', loafersImage, 'BEIGE'),
    image('sdls26012w-c', backpackImage, 'OLIVE'),
    image('sdls26012w-d', loafersImage, 'BLACK'),
  ],
  SDFA24014W: [
    image('sdfa24014w-a', loafersImage, 'WHITE'),
    image('sdfa24014w-b', apparelImage, 'BEIGE'),
    image('sdfa24014w-c', loafersImage, 'OLIVE'),
  ],
  SBWS2510M: [
    image('sbws2510m-a', apparelImage, 'NAVY'),
    image('sbws2510m-b', loafersImage, 'GREY'),
    image('sbws2510m-c', apparelImage, 'BLACK'),
  ],
  DWUMSB2520: [
    image('dwumsb2520-a', backpackImage, 'BLACK'),
    image('dwumsb2520-b', backpackImage, 'GREY'),
    image('dwumsb2520-c', backpackImage, 'IVORY'),
  ],
  SDPU26016W: [
    image('sdpu26016w-a', loafersImage, 'PINK'),
    image('sdpu26016w-b', loafersImage, 'WHITE'),
  ],
  SDKB2307W: [
    image('sdkb2307w-a', loafersImage, 'BLACK'),
    image('sdkb2307w-b', apparelImage, 'BROWN'),
  ],
  'DEMO-01': [
    image('demo-01-a', apparelImage, 'BLACK'),
    image('demo-01-b', backpackImage, 'BLACK'),
    image('demo-01-c', loafersImage, 'BLACK'),
    image('demo-01-d', apparelImage, 'BLACK'),
  ],
  'DEMO-02': [
    image('demo-02-a', apparelImage, 'BLACK'),
    image('demo-02-b', '/mock-missing/catalog-image.webp', 'BLACK'),
    image('demo-02-c', backpackImage, 'KHAKI'),
    image('demo-02-d', loafersImage, 'NAVY'),
  ],
}

const imagesOf = (styleNo: string) => STYLES[styleNo.trim()] ?? []

/** 提交时这个颜色有没有封面，照后端：对得上商品图的颜色才有，「不限颜色」用这款的第一张。 */
export const mockColorHasImage = (styleNo: string, color: string) =>
  imagesOf(styleNo).some(
    ({ colorName }) =>
      color === '不限颜色' || colorName.toLowerCase() === color.trim().toLowerCase(),
  )

export const catalogImageHandlers = [
  http.get('*/api/catalog-images', async ({ request }) => {
    await delay()
    const styleNo = new URL(request.url).searchParams.get('styleNo') ?? ''
    if (styleNo.trim() === MOCK_FAILING_STYLE_NO)
      return HttpResponse.json({ detail: '商品图读取失败' }, { status: 502 })
    return HttpResponse.json({ images: imagesOf(styleNo) })
  }),
  http.post(/\/api\/catalog-images:import$/, async ({ request }) => {
    await delay()
    const body = (await request.json()) as { styleNo: string; path: string }
    const found = imagesOf(body.styleNo).find((item) => item.path === body.path)
    // 转存后是本系统的完整地址；需求单只收 http(s) 地址
    return found === undefined
      ? HttpResponse.json({ detail: '该款号下没有这张商品图' }, { status: 404 })
      : HttpResponse.json({ url: new URL(found.url, globalThis.location.origin).href })
  }),
]
