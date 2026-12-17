import { generateText, tool } from 'ai'
import { z } from 'zod'
import { checkClaims, validateRequest } from '../inspect/claims.mjs'

const name = 'biq_check_claim'
const inputSchema = z.object({}).strict()

// Neither the brief nor the host's question is part of the prompt or model input schema.
export function makeClaimTool(card, request, clock = Date.now) {
  validateRequest(request)
  const question = { ...request }
  const evidence = structuredClone(card)
  const bound = tool({
    description: 'Check the host-selected claim against one local Blockchain IQ brief.',
    inputSchema,
    async execute(input) {
      if (!inputSchema.safeParse(input).success || Object.keys(input).length) throw Error('HOST_FIELDS_LOCKED')
      return checkClaims(evidence, question, clock())
    }
  })
  return { tools: { [name]: bound }, activeTools: [name], toolChoice: { type: 'tool', toolName: name }, maxRetries: 0 }
}

export async function consumeClaim(model, card, request, clock = Date.now) {
  let executedAt
  const settings = makeClaimTool(card, request, () => {
    executedAt = clock()
    return executedAt
  })
  const reply = await generateText({ model, ...settings, prompt: 'Call the selected local check once with {}.' })
  const [result] = reply.toolResults
  if (reply.toolCalls.length !== 1 || reply.toolResults.length !== 1 || result.toolName !== name ||
      result.providerExecuted || result.toolCallId !== reply.toolCalls[0].toolCallId || executedAt === undefined)
    throw Error('EXPECTED_ONE_LOCAL_RESULT')

  // Discard model prose. A generation may cross the exclusive deadline after the tool returns.
  const checked = result.output
  const now = clock()
  if (checked.mode !== 'current' || !checked.claims.length) return checked
  const validClock = Number.isSafeInteger(now) && now >= executedAt && Number.isFinite(new Date(now).getTime())
  if (!validClock || now >= Date.parse(checked.cutoffExclusive)) {
    const status = validClock ? 'EXPIRED' : 'UNKNOWN'
    return { mode: checked.mode, payment: checked.payment, cutoffExclusive: checked.cutoffExclusive,
      atObservation: status, reuseNow: status, code: status,
      currentText: null, historicalText: null, needsReview: true, claims: [] }
  }
  return checked
}
