import type { Role } from '@saathi/shared';
import { prepareTools } from './prepare.js';
import { readTools } from './read.js';
import { allowedFor, toDeclaration, type ToolDef } from './registry.js';

export const tools: ToolDef[] = [...readTools, ...prepareTools] as unknown as ToolDef[];
export const toolByName = new Map(tools.map((t) => [t.name, t]));

/** Role-based tool subsets: fewer tools = less confusion for the model. */
export function toolsForRole(role: Role) {
  return tools.filter((t) => allowedFor(t, role));
}
export function declarationsForRole(role: Role) {
  return toolsForRole(role).map(toDeclaration);
}
