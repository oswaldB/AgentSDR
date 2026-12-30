import "server-only";

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { upsertManualPerson } from "@/lib/leads/manualImport";
import type { ApiScope } from "@/lib/publicApi/scopes";
import { appBaseUrl } from "../oauth";
import { dropUnscopedTools, runTool as run, ToolError } from "../toolkit";

/**
 * The lead database as MCP tools: adding a person without opening the app.
 * Same lib the "New lead" form posts to (POST /api/leads/people), so identity
 * rules (one person per email / LinkedIn profile, company matched by domain)
 * and the organization scope are the ones the app already enforces.
 */

export const LEADS_TOOL_SCOPES = {
  leads_create: "leads:write",
} as const satisfies Record<string, ApiScope>;

export function registerLeadsTools(server: McpServer, granted: readonly ApiScope[]) {
  dropUnscopedTools(registerAllLeadsTools(server), LEADS_TOOL_SCOPES, granted);
}

function registerAllLeadsTools(server: McpServer) {
  const baseUrl = appBaseUrl();
  const tools: Record<string, { remove: () => void }> = {};

  tools["leads_create"] = server.registerTool(
    "leads_create",
    {
      title: "Add a lead",
      description: [
        "Add a person to this organization's lead database (the app's Leads screen, \"New lead\"). Give their email and/or their LinkedIn profile URL, plus whatever else is known.",
        "The person is matched on email or LinkedIn profile: if they already exist, their details are updated and `created` is false. Companies are matched on the domain, so give `companyDomain` when you know it.",
        "Adding a lead does not email them, add them to a campaign, create a CRM record or start any sequence — do that in the app (or with the campaign tools) once the list is right.",
      ].join("\n\n"),
      inputSchema: z.object({
        email: z.string().trim().email().optional().describe("Work email address."),
        linkedinUrl: z
          .string()
          .trim()
          .max(400)
          .optional()
          .describe("LinkedIn profile URL (https://www.linkedin.com/in/…) or just the profile slug."),
        fullName: z.string().trim().max(200).optional().describe("Full name, when it is not split into first and last."),
        firstName: z.string().trim().max(100).optional(),
        lastName: z.string().trim().max(100).optional(),
        title: z.string().trim().max(200).optional().describe("Job title, e.g. \"Head of Growth\"."),
        companyName: z.string().trim().max(200).optional(),
        companyDomain: z.string().trim().max(200).optional().describe("Their company's domain, e.g. acme.com — how companies are matched."),
        phone: z.string().trim().max(40).optional().describe("With country code when possible; an unusable number is dropped rather than rejected."),
        notes: z.string().trim().max(2000).optional().describe("Anything worth keeping on the lead."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "leads:write", async () => {
        if (!input.email && !input.linkedinUrl) throw new ToolError("Give at least an email or a LinkedIn profile URL: that is how a person is identified.");
        let result: Awaited<ReturnType<typeof upsertManualPerson>>;
        try {
          result = await upsertManualPerson({
            email: input.email ?? null,
            linkedinUrl: input.linkedinUrl ?? null,
            fullName: input.fullName ?? null,
            firstName: input.firstName ?? null,
            lastName: input.lastName ?? null,
            title: input.title ?? null,
            companyName: input.companyName ?? null,
            companyDomain: input.companyDomain ?? null,
            phone: input.phone ?? null,
            notes: input.notes ?? null,
          });
        } catch (error) {
          // normalizeManualPersonInput refuses a malformed email or LinkedIn URL with a readable message.
          throw new ToolError(error instanceof Error ? error.message : String(error));
        }
        return {
          personId: result.personId,
          created: result.created,
          name: input.fullName ?? ([input.firstName, input.lastName].filter(Boolean).join(" ") || null),
          email: input.email ?? null,
          linkedinUrl: input.linkedinUrl ?? null,
          notes: result.created
            ? "Added to the lead database. Not contacted, not in a campaign, no CRM record yet."
            : "This person already existed (same email or LinkedIn profile): their details were updated.",
          leadsUrl: `${baseUrl}/leads`,
        };
      }),
  );

  return tools;
}
