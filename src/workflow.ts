export const stages = ['scripts', 'review', 'shooting', 'editing', 'completed'] as const
export type Stage = typeof stages[number]

export const stageLabels: Record<Stage, string> = {
  scripts: 'Сценарии', review: 'Отсмотр', shooting: 'Съёмка', editing: 'Монтаж', completed: 'Завершённые',
}

export const nextLabels: Record<Stage, string> = {
  scripts: 'Далее · на отсмотр', review: 'Далее · на съёмку', shooting: 'Далее · на монтаж',
  editing: 'Завершить ролик', completed: '',
}

export function isStage(value: unknown): value is Stage {
  return stages.some(stage => stage === value)
}
