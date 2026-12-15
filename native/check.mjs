import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MockLanguageModelV3 } from 'ai/test'
import { ask, dispatch } from './tools.mjs'
import './wallet.mjs'

const snapshot = JSON.parse(readFileSync(new URL('../evidence/catalog.json', import.meta.url)))
const example = await dispatch({recipe:'open'}, {snapshot})
assert.equal(example.tool, 'biq_open')
assert.equal(example.selected.atomic, '10000')
const model = new MockLanguageModelV3({
  doGenerate: async () => ({
    content: [{type:'tool-call', toolCallId:'rc1', toolName:'biq_events', input:'{}'}],
    finishReason: {unified:'tool-calls', raw:'tool_calls'},
    usage: {inputTokens:{total:0},outputTokens:{total:0}}, warnings:[]
  })
})
const reply = await ask(model, {task:'Fed calendar'}, {snapshot})
assert.equal(reply.toolResults[0].output.selected.id, 'calendar')
console.log('AI SDK dispatched the offline quote and executed a model tool call. No credentials used.')
