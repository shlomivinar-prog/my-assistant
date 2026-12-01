// To-do list module.
// Gives Vanessa tools to add / list / complete / delete to-dos,
// and gives the app screen the same actions through /api/m/todo/...

import { randomUUID } from 'node:crypto';
import type { AssistantModule, ModuleContext } from '../../core/types.ts';

interface Todo {
  id: string;
  text: string;
  done: boolean;
  list: string;
  createdAt: string;
  doneAt?: string;
}

let ctx: ModuleContext;

const load = () => ctx.storage.get<Todo[]>('items', []);
const save = (items: Todo[]) => ctx.storage.set('items', items);

async function add(text: string, list = 'general'): Promise<Todo> {
  const clean = String(text ?? '').trim();
  if (!clean) throw new Error('A to-do needs some text');
  const items = await load();
  const todo: Todo = { id: randomUUID(), text: clean, done: false, list, createdAt: new Date().toISOString() };
  items.push(todo);
  await save(items);
  await ctx.bus.emit('todo.added', todo);
  return todo;
}

async function list(includeDone = false, listName?: string): Promise<Todo[]> {
  return (await load()).filter((t) => (includeDone || !t.done) && (!listName || t.list === listName));
}

async function complete(id: string): Promise<Todo> {
  const items = await load();
  const todo = items.find((t) => t.id === id);
  if (!todo) throw new Error('No to-do with that id');
  todo.done = true;
  todo.doneAt = new Date().toISOString();
  await save(items);
  await ctx.bus.emit('todo.completed', todo);
  return todo;
}

async function remove(id: string): Promise<{ deleted: string }> {
  const items = await load();
  if (!items.some((t) => t.id === id)) throw new Error('No to-do with that id');
  await save(items.filter((t) => t.id !== id));
  return { deleted: id };
}

const mod: AssistantModule = {
  tools: [
    {
      name: 'todo_add',
      description: 'Add a to-do item. Use "list" to group items (e.g. "shopping", "work"). Works in Hebrew and English.',
      input_schema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'What needs doing' },
          list: { type: 'string', description: 'Which list; default "general"' },
        },
        required: ['text'],
        additionalProperties: false,
      },
      run: (i: { text: string; list?: string }) => add(i.text, i.list),
    },
    {
      name: 'todo_list',
      description: 'Show to-do items. By default only open ones.',
      input_schema: {
        type: 'object',
        properties: {
          include_done: { type: 'boolean' },
          list: { type: 'string' },
        },
        additionalProperties: false,
      },
      run: (i: { include_done?: boolean; list?: string }) => list(i.include_done, i.list),
    },
    {
      name: 'todo_complete',
      description: 'Mark a to-do item as done, by its id.',
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      run: (i: { id: string }) => complete(i.id),
    },
    {
      name: 'todo_delete',
      description: 'Permanently delete a to-do item, by its id.',
      needsApproval: true,
      input_schema: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
        additionalProperties: false,
      },
      run: (i: { id: string }) => remove(i.id),
    },
  ],

  start(c) {
    ctx = c;
    const wrap = async (fn: () => Promise<unknown>) => {
      try {
        return { body: await fn() };
      } catch (err) {
        return { status: 400, body: { error: String((err as Error).message) } };
      }
    };
    ctx.route('GET', 'list', (r) => wrap(() => list(r.query.get('all') === '1')));
    ctx.route('POST', 'add', (r) => wrap(() => add(r.body.text, r.body.list)));
    ctx.route('POST', 'done', (r) => wrap(() => complete(r.body.id)));
    // The app screen's delete button is the user's own click, so it counts as approval.
    ctx.route('POST', 'delete', (r) => wrap(() => remove(r.body.id)));
  },
};

export default mod;
