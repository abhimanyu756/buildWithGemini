// Single entry point for executing a tool: validation, role check, audit log, live event.
import type { SourceRef } from '@saathi/shared';
import { pool } from '../db/client.js';
import { log } from '../lib/log.js';
import { toolByName } from './index.js';
import { allowedFor, ToolError, type ToolCtx } from './registry.js';

export interface RunOutcome { ok: boolean; result: unknown; latencyMs: number }

export function sourcesOf(name: string, result: any): SourceRef[] | undefined {
  if (name === 'search_knowledge') return result?.results;
  // Every SourceRef must carry string citation/snippet: the UI renders them directly.
  if (name === 'lookup_alarm' && result?.found)
    return [{ citation: result.citation, sourceType: 'manual', snippet: `${result.code}: ${result.message}. ${result.remedy}`, score: 1 },
      ...(result.recent_tickets_on_this_machine ?? []).map((t: any) => ({ citation: `Ticket ${t.ticket}`, sourceType: 'ticket', date: t.date, snippet: t.notes ?? '', score: 0.5 }))];
  if (name === 'get_loto_procedure') return [{ citation: result.citation, sourceType: 'sop', snippet: `${result.steps?.length} isolation steps`, score: 1 }];
  return undefined;
}

export async function runTool(name: string, rawArgs: unknown, ctx: ToolCtx): Promise<RunOutcome> {
  const t0 = performance.now();
  const tool = toolByName.get(name);
  let ok = false;
  let result: unknown;
  if (!tool) result = { error: `Unknown tool ${name}` };
  else if (!allowedFor(tool, ctx.role)) result = { error: `Tool ${name} is not allowed for role ${ctx.role}` };
  else {
    const parsed = tool.args.safeParse(rawArgs ?? {});
    if (!parsed.success) {
      result = { error: 'Invalid arguments: ' + parsed.error.issues.map((i) => `${i.path.join('.') || 'args'}: ${i.message}`).join('; ') };
    } else {
      try {
        result = await tool.handler(parsed.data, ctx);
        ok = !(result && typeof result === 'object' && 'ok' in result && (result as any).ok === false);
      } catch (e) {
        if (e instanceof ToolError) result = { error: e.message };
        else {
          log.error({ err: e, tool: name }, 'tool failed');
          result = { error: 'Internal error in tool. Tell the user the system had a problem and offer to escalate.' };
        }
      }
    }
  }
  const latencyMs = Math.round(performance.now() - t0);
  pool
    .query('INSERT INTO ops.audit_log (session_id, user_id, tool, args, result, ok, latency_ms) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
      ctx.sessionId, ctx.userId, name, JSON.stringify(rawArgs ?? {}), JSON.stringify(result), ok, latencyMs,
    ])
    .catch((e) => log.warn({ err: e.message }, 'audit insert failed'));
  ctx.emit('tool_call', { sessionId: ctx.sessionId, name, args: rawArgs, result, ok, latencyMs, sources: ok ? sourcesOf(name, result) : undefined, at: new Date().toISOString() });
  return { ok, result, latencyMs };
}
