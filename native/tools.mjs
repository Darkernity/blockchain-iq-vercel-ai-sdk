import { generateText, tool } from 'ai'
import { z } from 'zod'
import { run } from '../src/run.mjs'
import { bindSelection } from '../src/host.mjs'

function settings(binding) {
  const { activeTools, toolChoice, toolName, description, execute } = binding
  const chosen = tool({ description, inputSchema: z.object({}).strict(), execute })
  return { tools: { [toolName]: chosen }, activeTools, toolChoice, maxRetries: 0 }
}

// Public AI surface is always unsigned, including when the host accidentally passes mode.
export function quoteTools(input, deps = {}) {
  return settings(bindSelection(input, () => run({...input, mode: 'quote'}, deps)))
}

export async function ask(model, input, deps) {
  return generateText({ model, prompt: 'Show one BIQ quote with alternatives. Use the selected tool.',
    ...quoteTools(input, deps) })
}

// CLI dispatch goes through the same AI SDK tool object without a provider bill or a model-held key.
export async function dispatch(options, deps) {
  const binding = bindSelection(options, async () => run(options, {
    ...deps, wallet: async (...args) => (await import('./wallet.mjs')).wallet(...args)
  }))
  const {tools} = settings(binding)
  return tools[binding.toolName].execute({}, { toolCallId: 'local', messages: [] })
}
