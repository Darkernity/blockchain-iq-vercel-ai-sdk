import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { MockLanguageModelV3 } from 'ai/test'
import { consumeClaim } from './claim-tool.mjs'

export function mockModel(inputs = [{}]) {
  return new MockLanguageModelV3({
    doGenerate: async () => ({
      content: [
        { type: 'text', text: 'UNCHECKED MODEL DRAFT' },
        ...inputs.map((input, i) => ({ type: 'tool-call', toolCallId: 'check' + i,
          toolName: 'biq_check_claim', input: JSON.stringify(input) }))
      ],
      finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
      usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } }, warnings: []
    })
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const card = JSON.parse(readFileSync(new URL('../evidence/settled-payment.json', import.meta.url)))
  const result = await consumeClaim(mockModel(), card, { mode: 'historical' })
  assert.deepEqual(result.claims.map(c => c.result), ['SUPPORTED', 'CONTRADICTED', 'UNKNOWN'])
  assert.equal(result.currentText, null)
  console.log('real SDK · mock model · offline · biq_check_claim · new spend 0')
  for (const c of result.claims) console.log(c.id, c.result, c.basis)
  console.log(result.historicalText)
}
