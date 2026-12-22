import { Button } from '@/shared/ui/button'
import { ListEmpty } from '@/shared/ui/list-state'

export function LibraryNoMatch({ noun, onClear }: { noun: string; onClear: () => void }) {
  return (
    <div className="flex flex-col items-center">
      <ListEmpty>暂无匹配的{noun}，请更换关键词或清除筛选</ListEmpty>
      <Button className="-mt-10" onClick={onClear} size="md" variant="outlined">
        清除筛选
      </Button>
    </div>
  )
}
