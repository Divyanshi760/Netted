export type Address = `0x${string}`;
export type HederaEntityId = `${bigint}.${bigint}.${bigint}`;

export interface EventEnvelope<Data = unknown> {
  type: string;
  ts: number;
  source: string;
  data: Data;
}
