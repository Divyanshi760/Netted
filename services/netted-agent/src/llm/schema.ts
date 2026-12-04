import { z } from 'zod';

export const confidence = ['low', 'medium', 'high'] as const;

export const choice = z.object({
  candidateId: z.string(), reason: z.string().min(1).max(240),
  confidence: z.enum(confidence),
});

