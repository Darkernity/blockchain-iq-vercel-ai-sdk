import { check } from './policy.mjs'
import { normalize, recipes } from './recipes.mjs'
import { run } from './run.mjs'

// The host fixes one task before a model can see the tools. No URL, budget or pay field is model-controlled.
export function bindSelection(input, execute) {
  const task = normalize(input)
  const toolName = 'biq_' + task.id
  const spec = recipes[task.id]
  return {
    toolName, activeTools: [toolName], toolChoice: {type: 'tool', toolName},
    description: spec.when + ' Avoid for ' + spec.avoid + ' Return source, cap and declined calls.',
    async execute(args) {
      check(args && typeof args === 'object' && !Array.isArray(args) && !Object.keys(args).length, 'HOST_FIELDS_LOCKED')
      return { ...await execute(), tool: toolName }
    }
  }
}

export const host = {
  slot: 'Vercel AI SDK',
  async execute(options, deps, flags) {
    check(!flags.horizon, 'SOLANA_ONLY')
    if (flags.native) {
      const { dispatch } = await import('../native/tools.mjs')
      return dispatch(options, deps)
    }
    return bindSelection(options, () => run(options, deps)).execute({})
  }
}
