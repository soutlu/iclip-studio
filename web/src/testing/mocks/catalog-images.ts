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

// 演示用的假款号：单色款四张图；多色款三种颜色，黑色里有一张读不到的图。其余款号查不到
const STYLES: Readonly<Record<string, readonly MockCatalogImage[]>> = {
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
    return found === undefined
      ? HttpResponse.json({ detail: '该款号下没有这张商品图' }, { status: 404 })
      : HttpResponse.json({ url: found.url })
  }),
]
