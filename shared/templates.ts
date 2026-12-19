import { type Flow, type Step, step } from './model.ts'

export const sample = () =>
  Array.from({ length: 240 }, (_, i) => ({
    id: i + 1,
    region: ['上海', '深圳', '成都', '杭州'][(i * 7) % 4],
    route: ['/search', '/notes', '/export', '/feed', '/users'][i % 5],
    status: i % 13 ? 200 : 503,
    ms: 20 + ((i * 171 + i * i) % 360) + (i % 5 === 2 ? 180 : 0) + (i % 4 === 1 ? 60 : 0),
  }))
const delay = (s: Step, ms: number, failFirst = 0, retries = 2) => ({ ...s, delay: ms, failFirst, retries })

export function examples(): Flow[] {
  return [
    {
      name: '接口耗时分析',
      description: '筛选正常响应，按区域和接口并行统计平均耗时，再合并排序。区域统计首次执行会模拟失败。',
      rows: sample(),
      steps: [
        delay(step('input', '读取访问记录', 'source'), 800),
        delay(
          step('filter', '筛选成功请求', 'ok', ['source'], { field: 'status', op: 'eq', value: '200' }),
          1000,
        ),
        delay(
          step('group', '按区域统计', 'region', ['ok'], { field: 'region', op: 'mean', measure: 'ms' }),
          1600,
          1,
        ),
        delay(
          step('group', '按接口统计', 'route', ['ok'], { field: 'route', op: 'mean', measure: 'ms' }),
          1900,
        ),
        delay(step('merge', '汇合结果', 'merge', ['region', 'route']), 1100),
        delay(step('sort', '按耗时降序', 'sorted', ['merge'], { field: 'value', order: 'desc' }), 900),
      ],
    },
    {
      name: '阅读记录清洗',
      description: '去掉多余空格和重复书目，汇总各类别的阅读分钟数。',
      rows: Array.from({ length: 96 }, (_, i) => ({
        书目: ' 书目 ' + ((i % 83) + 1) + ' ',
        分类: ['技术', '艺术', '自然', '历史'][i % 4],
        时长: 10 + (i % 40),
      })),
      steps: [
        delay(step('input', '加载书单', 'books'), 550),
        delay(step('trim', '清理空格', 'clean', ['books']), 700),
        delay(step('distinct', '按书目去重', 'unique', ['clean'], { field: '书目' }), 800),
        delay(
          step('group', '累计阅读时间', 'total', ['unique'], { field: '分类', op: 'sum', measure: '时长' }),
          850,
        ),
      ],
    },
    {
      name: '故障恢复演练',
      description: '一个分支耗尽重试，另一个正常完成。可在异常列表排除模拟故障后续跑。',
      rows: sample().slice(0, 60),
      steps: [
        delay(step('input', '载入探测数据', 'source'), 500),
        delay(step('group', '状态码统计', 'codes', ['source'], { field: 'status', op: 'count' }), 800, 3, 1),
        delay(step('group', '区域请求数', 'regions', ['source'], { field: 'region', op: 'count' }), 950),
        delay(step('merge', '合并统计', 'final', ['codes', 'regions']), 600),
      ],
    },
  ]
}
export const blank = (): Flow => ({
  name: '新建工作流',
  description: '',
  rows: [
    { name: 'A', score: 81 },
    { name: 'B', score: 98 },
  ],
  steps: [step('input', '输入数据', 'input')],
})
