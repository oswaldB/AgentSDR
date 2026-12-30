import "server-only";

import { z } from "zod";
import type { ServerContext } from "@modelcontextprotocol/server";
import { CallApiError } from "@/lib/calls/sessions";
import { crmOperationErrorResponse } from "@/lib/crm/api";
import { AuthContextError } from "@/lib/auth/context";
import { isPlatformNotConnectedError } from "@/lib/platform/credentials";
import { API_SCOPES, type ApiScope } from "@/lib/publicApi/scopes";
import { runInOrganization } from "@/lib/tenancy/scope";
import { WhatsappApiError } from "@/lib/whatsapp/errors";
import type { McpCaller } from "./caller";
import { errorResult, jsonResult } from "./format";

/**
 * The part every MCP tool group shares: resolve the caller, run its body in
 * that caller's organization, and turn any failure into an `isError` result
 * the model can read and act on — never a protocol error.
 *
 * A tool calls the same lib functions the app's routes call, inside
 * runInOrganization, so every rule the UI obeys holds here too.
 */

/** A refusal raised by a tool itself; its message goes to the model as is. */
export class ToolError extends Error {}

/** The caller the route put on this request (see src/app/api/mcp/route.ts). */
export function callerOf(ctx: ServerContext): McpCaller {
  const caller = ctx.http?.authInfo?.extra?.caller as McpCaller | undefined;
  if (!caller) throw new Error("MCP request reached a tool without an authenticated caller");
  return caller;
}

/**
 * Runs a tool body in the caller's organization. Tools outside the caller's
 * scopes are not even listed (each register*Tools drops them); the check here
 * is the backstop for a client calling one by name anyway.
 */
export async function runTool(
  ctx: ServerContext,
  scope: ApiScope,
  body: (caller: McpCaller) => Promise<Record<string, unknown>>,
) {
  const caller = callerOf(ctx);
  if (!caller.scopes.includes(scope)) {
    return errorResult(
      `This connection was not given permission to ${API_SCOPES[scope].label.toLowerCase()} (scope ${scope}). Reconnect AgentSDR and allow it, or use a key that has it.`,
    );
  }
  try {
    return jsonResult(await runInOrganization(caller.organizationId, () => body(caller)));
  } catch (error) {
    return errorResult(await describeError(error));
  }
}

/** Drops the tools the caller's scopes do not cover, so clients only list what they may run. */
export function dropUnscopedTools(
  tools: Record<string, { remove: () => void }>,
  scopes: Record<string, ApiScope>,
  granted: readonly ApiScope[],
): void {
  for (const [name, tool] of Object.entries(tools)) {
    if (!granted.includes(scopes[name]!)) tool.remove();
  }
}

async function describeError(error: unknown): Promise<string> {
  if (error instanceof ToolError) return error.message;
  if (error instanceof CallApiError || error instanceof WhatsappApiError) return error.message;
  if (error instanceof AuthContextError) return error.message;
  if (isPlatformNotConnectedError(error)) return `${error.message}. An admin connects it in AgentSDR Settings first.`;
  if (error instanceof z.ZodError) return error.issues.map((issue) => issue.message).join("; ");
  const response = crmOperationErrorResponse(error);
  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (response.status >= 500) {
    console.error("[mcp] tool failed", error);
    return "AgentSDR hit an internal error doing this. Try once more; if it fails again, do it in the app.";
  }
  const message = payload.error ?? "The request was refused.";
  switch (payload.code) {
    case "STALE_CONTEXT":
      return `${message}. The record changed since you read it (a new reply, or someone else acted). Call crm_get_record again and retry with the new contextVersion.`;
    case "NOT_FOUND":
      return `${message}. Check the id — it must come from a list tool in this organization.`;
    case "PLATFORM_NOT_CONNECTED":
      return `${message}. An admin has to connect it in AgentSDR Settings first.`;
    default:
      return message;
  }
}
