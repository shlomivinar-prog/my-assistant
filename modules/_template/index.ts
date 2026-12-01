// MODULE TEMPLATE - copy this whole folder to make a new module.
//
// 1. Copy modules/_template to modules/<new-name> (lowercase, dashes allowed, no "_" at the start).
// 2. Edit module.json: name, description, and any keys it needs from .env (requiresEnv).
// 3. Write the tools below (what Vanessa/Mark can do with this module).
// 4. Switch it on in config/modules.json, or with the toggle in the app.
//
// Rules that keep the app from breaking:
// - Never import another module. Talk through ctx.bus (events) instead.
// - Keep data in ctx.storage, not in your own files.
// - Anything that sends, deletes, or spends money: needsApproval: true.
// - start() may run again after a stop(), so reset your state in start().

import type { AssistantModule, ModuleContext } from '../../core/types.ts';

let ctx: ModuleContext;

const mod: AssistantModule = {
  tools: [
    {
      name: 'template_hello',
      description: 'Example tool. Says hello to someone.',
      input_schema: {
        type: 'object',
        properties: { who: { type: 'string', description: 'Name to greet' } },
        required: ['who'],
        additionalProperties: false,
      },
      run: async (input: { who: string }) => `Hello, ${input.who}!`,
    },
  ],

  async start(c) {
    ctx = c;
    ctx.log('started');
  },

  async stop() {
    ctx?.log('stopped');
  },
};

export default mod;
