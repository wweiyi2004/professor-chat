export type HistoryRow = {
  id: string
  parentId: string | null
  role: 'user' | 'assistant'
  body: string
}

export type Frame =
  | { type: 'thinking' | 'text'; text: string }
  | { type: 'citation'; source: { id: string; title: string; page: number } }
  | { type: 'usage'; inputTokens: number; outputTokens: number }
  | { type: 'completed'; reason: 'end_turn' }
  | { type: 'failed'; code: string }
  | { type: 'interrupted'; reason: 'connection_lost' }

export const fixtureId = 'paper-review-v1'
export const intervalMs = 50

export const history: HistoryRow[] = Array.from({ length: 24 }, (_, index) => {
  const turn = index + 1
  const questionId = `q${turn}`
  const answerId = `a${turn}`
  return [
    {
      id: questionId,
      parentId: turn === 1 ? null : `a${turn - 1}`,
      role: 'user' as const,
      body: `第 ${turn} 轮。论文如何比较采样误差？`,
    },
    {
      id: answerId,
      parentId: questionId,
      role: 'assistant' as const,
      body: `第 ${turn} 轮。按相同样本规模重复观测，单独报告误差均值和离散程度。`,
    },
    ...(turn === 12
      ? [
          {
            id: 'a12-alt',
            parentId: questionId,
            role: 'assistant' as const,
            body: '另一模型的回答。先检查独立性，再比较不同采样方案。',
          },
        ]
      : []),
  ]
}).flat()

export const source = { id: 'paper-a', title: '采样方法对照（固定样例）', page: 6 }

const sections = Array.from({ length: 18 }, (_, index) => [
  `\n\n### 第 ${index + 1} 组观测\n\n`,
  '在相同样本数下比较两种采样方法。先给出误差区间，再检查独立重复是否给出一致方向。\n\n',
  '$$\\hat{\\mu} = \\frac{1}{n}\\sum_{i=1}^{n} x_i$$\n\n',
  '| 方法 | 样本 | 平均误差 |\n| --- | ---: | ---: |\n| A | 64 | 0.24 |\n| B | 64 | 0.19 |\n',
])
const firstFrames: Frame[] = [
  { type: 'thinking', text: '先核对实验方法与图表字段。' },
  { type: 'text', text: '先比较同一规模下的采样误差。' },
  { type: 'citation', source },
]

export const scenarios = {
  normal: [
    ...firstFrames,
    ...sections.flat().map((text): Frame => ({ type: 'text', text })),
    { type: 'usage', inputTokens: 1200, outputTokens: 980 },
    { type: 'completed', reason: 'end_turn' },
  ],
  failed: [...firstFrames, { type: 'failed', code: 'fixture_overloaded' }],
  interrupted: [...firstFrames, { type: 'interrupted', reason: 'connection_lost' }],
} satisfies Record<string, Frame[]>

export type Scenario = keyof typeof scenarios
