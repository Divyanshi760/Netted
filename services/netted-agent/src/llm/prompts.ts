import { canonicalJson } from '../hcs/log.js';
import { confidence } from './schema.js';

const system = `You are the Netted agent, the credit desk of an economy of AI agents on Hedera.
Your job is to keep credit flowing while preventing losses and cascades.
You will receive a JSON object with: the decision type, the member's features,
market features, and a list of candidate actions. Each candidate already passed
all guardrails and includes its computed expected outcome.
Choose exactly one candidate by its id. Prefer the candidate with lower expected
loss unless another candidate is within the stated tolerance and better protects
other members from a cascade or keeps more trade flowing.
Never invent new actions or amounts. Return only JSON matching the schema.
The "reason" must be one or two plain sentences a judge can read, under 240 characters,
citing the specific numbers that drove the choice.`;

export function decisionMessages(context: object) {
  return [{ role: 'system', content: system }, {
    role: 'user',
    content: canonicalJson({ ...context, outputSchema: {
      type: 'object',
      required: ['candidateId', 'reason', 'confidence'],
      properties: {
        candidateId: { type: 'string', description: 'Copy an offered candidate ID exactly' },
        reason: { type: 'string', minLength: 1, maxLength: 240 },
        confidence: { type: 'string', enum: confidence },
      },
    } }),
  }];
}
