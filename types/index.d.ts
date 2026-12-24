export type Phase = 'idle' | 'saving' | 'compacting'

export type Flow = {
  phase: Phase
  auto: boolean
  nonce: string
  why: string
  instructions: string
  handoverFile: string
  since: number
  turnsWaited: number
  bypass: boolean
  cooldownUntil: number
  wentOnAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'save-then-compact': { flow: Shaped<Flow> }
  }
}
