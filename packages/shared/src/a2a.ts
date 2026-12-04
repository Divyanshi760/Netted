import { randomUUID } from 'node:crypto';
import { AgentCard, Message, type AgentSkill } from '@a2a-js/sdk';
import { AgentEvent, DefaultRequestHandler, InMemoryTaskStore, JsonRpcTransportHandler, ServerCallContext } from '@a2a-js/sdk/server';

export function createDataMessageAgent(options: {
  name: string; description: string; endpoint: string;
  skills: Pick<AgentSkill, 'id' | 'name' | 'description' | 'tags'>[];
  execute: (data: unknown) => Promise<unknown>;
}) {
  const card = AgentCard.fromJSON({
    name: options.name, description: options.description, version: '1.0.0',
    supportedInterfaces: [{ url: options.endpoint, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }],
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ['application/json'], defaultOutputModes: ['application/json'], skills: options.skills,
  });
  const handler = new JsonRpcTransportHandler(new DefaultRequestHandler(card, new InMemoryTaskStore(), {
    async execute(context, bus) {
      const input = context.userMessage.parts.find(part => part.content?.$case === 'data')?.content;
      if (input?.$case !== 'data') throw new Error('A data part is required');
      const result = await options.execute(input.value).catch(() => { throw new Error('Request could not be processed'); });
      bus.publish(AgentEvent.message(Message.fromJSON({
        messageId: randomUUID(), contextId: context.contextId, role: 'ROLE_AGENT',
        parts: [{ data: result, mediaType: 'application/json' }],
      })));
      bus.finished();
    },
    async cancelTask() {},
  }));
  return {
    card: () => Response.json(AgentCard.toJSON(card)),
    async rpc(request: Request) {
      const version = request.headers.get('a2a-version') ?? '1.0';
      const raw = await request.text();
      if (raw.length > 64_000) return new Response(null, { status: 413 });
      const result = await handler.handle(raw, new ServerCallContext({ requestedVersion: version }));
      if (Symbol.asyncIterator in result) {
        await result.return(undefined);
        return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32004, message: 'Streaming is unavailable' } });
      }
      return Response.json(result);
    },
  };
}
