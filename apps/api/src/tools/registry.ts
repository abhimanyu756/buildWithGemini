import { Behavior, type FunctionDeclaration } from '@google/genai';
import type { Role, ServerEvents } from '@saathi/shared';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

export type ToolKind = 'read' | 'write' | 'prepare' | 'commit';
export type Emit = <E extends keyof ServerEvents>(event: E, payload: Parameters<ServerEvents[E]>[0]) => void;

export interface ToolCtx {
  sessionId: string;
  userId: string;
  role: Role;
  emit: Emit;
}

export interface ToolDef<A extends z.ZodTypeAny = z.ZodTypeAny, R = unknown> {
  name: string;
  description: string; // include "Use when ..." and "Do NOT ..." lines
  kind: ToolKind;
  blocking?: boolean;
  roles?: Role[]; // default: all roles
  args: A;
  handler: (args: z.infer<A>, ctx: ToolCtx) => Promise<R>;
}

export function defineTool<A extends z.ZodTypeAny, R>(t: ToolDef<A, R>): ToolDef<A, R> {
  return t;
}

/** Thrown by handlers for user-fixable problems; the message goes back to the model verbatim. */
export class ToolError extends Error {}

export function toDeclaration(t: ToolDef): FunctionDeclaration {
  const schema = zodToJsonSchema(t.args, { target: 'openApi3', $refStrategy: 'none' }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: t.name,
    description: t.description,
    parametersJsonSchema: schema,
    // Live API: commit tools block the model until the result arrives; everything else may run async.
    ...(t.blocking ? { behavior: Behavior.BLOCKING } : {}),
  };
}

export const allowedFor = (t: ToolDef, role: Role) => !t.roles || t.roles.includes(role);
