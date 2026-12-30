import "server-only";

import { randomUUID } from "node:crypto";
import { desc } from "drizzle-orm";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { db } from "@/lib/db";
import { inOrg } from "@/lib/tenancy/scope";
import { campaigns as linkedinCampaigns } from "@/lib/linkedin/schema";
import { createLinkedinCampaign, LinkedinCampaignError } from "@/lib/linkedin/campaigns.server";
import {
  createCampaign as createEmailCampaign,
  listCampaigns as listEmailCampaigns,
  updateCampaignSequence,
} from "@/lib/outreach/campaigns";
import type { SequenceStep } from "@/lib/outreach/schema";
import {
  addManualCandidates,
  createCampaign as createProspectingCampaign,
  listCampaigns as listProspectingCampaigns,
  lookupManualDomains,
} from "@/lib/qualification";
import type { CampaignFilters, CampaignInputMode, CampaignTargetMode } from "@/lib/qualification";
import { createCampaign as createCallCampaign, listCampaigns as listCallCampaigns } from "@/lib/calls/campaigns";
import {
  createAiCampaign,
  listAiCampaigns,
  parseCreateAiCampaignRequest,
} from "@/lib/calls/aiCampaigns/campaigns.server";
import { createWhatsappCampaign, listWhatsappCampaigns } from "@/lib/whatsapp/campaigns/campaigns.server";
import { WHATSAPP_CAMPAIGN_MAX_STEPS } from "@/lib/whatsapp/campaigns/contract";
import type { ApiScope } from "@/lib/publicApi/scopes";
import { appBaseUrl } from "../oauth";
import { listSenders, SENDER_CHANNELS } from "../senders";
import { dropUnscopedTools, runTool as run, ToolError } from "../toolkit";

/**
 * Campaigns as MCP tools: what exists (any channel), which senders can carry
 * a campaign, and creating one. Every campaign is created paused or as a
 * draft — launching stays a deliberate act in the app, where the audience,
 * the sequence and the sending rules are in front of you.
 *
 * The tools call the same lib functions as the app's routes, inside the
 * caller's organization, so channel rules (a WhatsApp campaign needs a
 * connected number, a LinkedIn sequence must be complete, …) apply here too.
 */

const CHANNELS = ["email", "linkedin", "whatsapp", "prospecting", "calling"] as const;

export const CAMPAIGNS_TOOL_SCOPES = {
  campaigns_list: "campaigns:read",
  campaigns_list_senders: "campaigns:read",
  campaigns_create_email: "campaigns:create",
  campaigns_create_linkedin: "campaigns:create",
  campaigns_create_whatsapp: "campaigns:create",
  campaigns_create_prospecting: "campaigns:create",
  campaigns_create_calling: "campaigns:create",
} as const satisfies Record<string, ApiScope>;

export function registerCampaignsTools(server: McpServer, granted: readonly ApiScope[]) {
  dropUnscopedTools(registerAllCampaignsTools(server), CAMPAIGNS_TOOL_SCOPES, granted);
}

function registerAllCampaignsTools(server: McpServer) {
  const baseUrl = appBaseUrl();
  const tools: Record<string, { remove: () => void }> = {};

  tools["campaigns_list"] = server.registerTool(
    "campaigns_list",
    {
      title: "List campaigns",
      description:
        "The organization's campaigns, newest first, per channel: `email` (sequences), `linkedin`, `whatsapp`, `prospecting` (domain qualification) and `calling` (dialer campaigns, AI or hand-run). Leave `channel` out for all of them. Each item has its id, name, status and a `url` that opens it in Rahan.",
      inputSchema: z.object({
        channel: z.enum(CHANNELS).optional().describe("Only this channel; omit for every channel."),
        limit: z.number().int().min(1).max(50).default(25).describe("Items per channel (max 50)."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:read", async () => {
        const wanted = input.channel ? [input.channel] : [...CHANNELS];
        const limit = input.limit;
        const result: Record<string, unknown> = {};

        if (wanted.includes("email")) {
          result.email = (await listEmailCampaigns()).slice(0, limit).map((row) => ({
            id: row.id,
            name: row.name,
            status: row.status,
            steps: row.sequence.length,
            leads: row.leadCount,
            createdAt: row.createdAt?.toISOString() ?? null,
            url: `${baseUrl}/outreach/campaigns/${row.id}`,
          }));
        }
        if (wanted.includes("linkedin")) {
          const rows = await db
            .select({ id: linkedinCampaigns.id, name: linkedinCampaigns.name, status: linkedinCampaigns.status, type: linkedinCampaigns.type, createdAt: linkedinCampaigns.createdAt })
            .from(linkedinCampaigns)
            .where(inOrg(linkedinCampaigns))
            .orderBy(desc(linkedinCampaigns.createdAt))
            .limit(limit);
          result.linkedin = rows.map((row) => ({
            id: row.id,
            name: row.name,
            status: row.status,
            type: row.type,
            createdAt: row.createdAt.toISOString(),
            url: `${baseUrl}/linkedin/campaigns/${row.id}`,
          }));
        }
        if (wanted.includes("whatsapp")) {
          result.whatsapp = (await listWhatsappCampaigns()).slice(0, limit).map((row) => ({
            id: row.id,
            name: row.name,
            status: row.status,
            steps: row.stepCount,
            senders: row.senders.map((sender) => sender.phone ?? sender.name),
            stats: row.stats,
            createdAt: row.createdAt,
            url: `${baseUrl}/whatsapp/campaigns/${row.id}`,
          }));
        }
        if (wanted.includes("prospecting")) {
          result.prospecting = (await listProspectingCampaigns()).slice(0, limit).map((row) => ({
            id: row.id,
            name: row.name,
            inputMode: row.inputMode,
            targetMode: row.targetMode,
            jobTitles: row.jobTitles,
            createdAt: row.createdAt?.toISOString() ?? null,
            url: `${baseUrl}/campaigns/${row.id}`,
          }));
        }
        if (wanted.includes("calling")) {
          const [manual, ai] = await Promise.all([listCallCampaigns(), listAiCampaigns()]);
          result.calling = {
            hand_run: manual.slice(0, limit).map((row) => ({
              id: row.id,
              name: row.name,
              status: row.status,
              url: `${baseUrl}/calling/campaigns/${row.id}`,
            })),
            ai: ai.slice(0, limit).map((row) => ({
              id: row.id,
              name: row.name,
              status: row.status,
              url: `${baseUrl}/calling/campaigns/ai/${row.id}`,
            })),
          };
        }
        return result;
      }),
  );

  tools["campaigns_list_senders"] = server.registerTool(
    "campaigns_list_senders",
    {
      title: "List sending accounts",
      description:
        "The accounts a campaign can send from, per channel, with the ids the create tools take: email mailboxes, LinkedIn accounts, WhatsApp numbers (linked in Unipile) and cloud calling numbers. Empty lists mean nothing is connected on that channel yet — connect first (accounts_add_* tools or Settings).",
      inputSchema: z.object({
        channel: z.enum(["email", "linkedin", "whatsapp", "calling"]).optional().describe("Only this channel; omit for all."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:read", async () => listSenders(input.channel ? [input.channel] : [...SENDER_CHANNELS], baseUrl)),
  );

  tools["campaigns_create_email"] = server.registerTool(
    "campaigns_create_email",
    {
      title: "Create an email campaign",
      description: [
        "Create an email sequence campaign, as a draft. Give a name and, if you have them, the steps: each `{ subject, body, waitDays }` (`waitDays` = days after the previous step; 0 for the first).",
        "Merge fields in a step come from the lead and their company, e.g. {{firstName}}, {{company}} — write the sequence editor's own tokens, or leave the steps for the app.",
        "Nothing is sent and no lead is added: add leads and launch the campaign in the app.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200),
        steps: z
          .array(
            z.object({
              subject: z.string().trim().min(1).max(300),
              body: z.string().trim().min(1).max(20_000),
              waitDays: z.number().min(0).max(90).default(0).describe("Days after the previous step; 0 for the first."),
            }),
          )
          .max(10)
          .optional()
          .describe("The sequence, in order. Omit to write it in the app."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:create", async () => {
        const campaign = await createEmailCampaign({ name: input.name });
        if (input.steps?.length) {
          const sequence: SequenceStep[] = input.steps.map((step, index) => ({
            stepNumber: index + 1,
            subject: step.subject,
            body: step.body,
            waitDays: index === 0 ? 0 : step.waitDays,
          }));
          await updateCampaignSequence(campaign.id, sequence);
        }
        return {
          campaignId: campaign.id,
          name: campaign.name,
          status: campaign.status,
          steps: input.steps?.length ?? 0,
          url: `${baseUrl}/outreach/campaigns/${campaign.id}`,
          next: "Add leads and mailboxes' sending rules, then launch it in the app.",
        };
      }),
  );

  tools["campaigns_create_linkedin"] = server.registerTool(
    "campaigns_create_linkedin",
    {
      title: "Create a LinkedIn campaign",
      description: [
        "Create a LinkedIn outreach campaign, always paused. The sequence is `invitationMessage` (sent with the connection request), then `acceptanceMessage` (on acceptance), then up to three follow-ups one and two days apart — later follow-ups need the earlier ones filled in.",
        "Give `accountIds` from campaigns_list_senders (channel linkedin) so the campaign has senders; without them it cannot launch.",
        "Add leads and launch it in the app.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200),
        description: z.string().trim().max(2000).optional(),
        type: z.enum(["REGULAR", "PERSONAL"]).default("REGULAR").describe("PERSONAL marks a campaign run as its sender's own account."),
        accountIds: z.array(z.string().uuid()).max(20).optional().describe("LinkedIn account ids (campaigns_list_senders)."),
        invitationMessage: z.string().trim().max(300).optional().describe("Note with the connection request; blank sends the request without a note."),
        acceptanceMessage: z.string().trim().max(2000).optional(),
        followUp1Message: z.string().trim().max(2000).optional(),
        followUp2Message: z.string().trim().max(2000).optional(),
        followUp3Message: z.string().trim().max(2000).optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:create", async () => {
        let campaign;
        try {
          campaign = await createLinkedinCampaign({
            name: input.name,
            description: input.description ?? null,
            linkedinAccountIds: input.accountIds ?? [],
            type: input.type,
            invitationMessage: input.invitationMessage ?? null,
            acceptanceMessage: input.acceptanceMessage ?? null,
            followUp1Message: input.followUp1Message ?? null,
            followUp2Message: input.followUp2Message ?? null,
            followUp3Message: input.followUp3Message ?? null,
          });
        } catch (error) {
          if (error instanceof LinkedinCampaignError) throw new ToolError(error.message);
          throw error;
        }
        return {
          campaignId: campaign.id,
          name: campaign.name,
          status: campaign.status,
          type: campaign.type,
          senders: campaign.accounts.map((account) => ({ id: account.id, name: account.name, username: account.username })),
          url: `${baseUrl}/linkedin/campaigns/${campaign.id}`,
          next: "Add leads in the app, then launch it.",
        };
      }),
  );

  tools["campaigns_create_whatsapp"] = server.registerTool(
    "campaigns_create_whatsapp",
    {
      title: "Create a WhatsApp campaign",
      description: [
        "Create a WhatsApp message campaign, always paused. `steps` are the messages in order: the first is sent immediately, each later one `delayHours` after the previous message.",
        `Give \`accountIds\` from campaigns_list_senders (channel whatsapp) so it has numbers to send from; at most ${WHATSAPP_CAMPAIGN_MAX_STEPS} steps.`,
        "Add leads (with a phone number) and launch it in the app.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200),
        description: z.string().trim().max(2000).optional(),
        accountIds: z.array(z.string().uuid()).max(20).optional().describe("WhatsApp number ids (campaigns_list_senders)."),
        steps: z
          .array(
            z.object({
              body: z.string().trim().min(1).max(4096),
              delayHours: z.number().min(1).max(720).default(48).describe("Hours after the previous message; ignored for the first step."),
            }),
          )
          .max(WHATSAPP_CAMPAIGN_MAX_STEPS)
          .optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:create", async () => {
        const campaign = await createWhatsappCampaign({
          name: input.name,
          description: input.description ?? null,
          accountIds: input.accountIds ?? [],
          steps: (input.steps ?? []).map((step, index) => ({
            id: randomUUID(),
            body: step.body,
            delayHours: index === 0 ? 0 : step.delayHours,
          })),
        });
        return {
          campaignId: campaign.id,
          name: campaign.name,
          status: campaign.status,
          steps: campaign.stepCount,
          senders: campaign.senders.map((sender) => ({ id: sender.accountId, phone: sender.phone, name: sender.name })),
          url: `${baseUrl}/whatsapp/campaigns/${campaign.id}`,
          next: "Add leads and launch it in the app.",
        };
      }),
  );

  tools["campaigns_create_prospecting"] = server.registerTool(
    "campaigns_create_prospecting",
    {
      title: "Create a prospecting campaign",
      description: [
        "Create a prospecting campaign, which finds companies and the people to contact in them (the app's Prospecting screen). Two ways in:",
        "`filters` — search the instance's company database: `{ countryCode, c1, c2, c3, platform, app, minRevenue, maxRevenue }` (categories and platforms are installation-specific; leave blank for any).",
        "`manual` — a list of `domains` you already have; they are looked up and the ones the database knows are staged.",
        "Give `jobTitles` (who to look for, e.g. [\"Head of Growth\"]) and either `targetLeadCount` (stop at that many verified leads) or `targetMode: \"domains\"` with `targetDomainCount`.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().max(200).optional().describe("Omit to name it after the filters."),
        inputMode: z.enum(["filters", "manual"]).describe("`filters` searches the company database; `manual` takes domains you paste."),
        jobTitles: z.array(z.string().trim().min(1).max(120)).max(20).optional().describe("Who to find in each company."),
        filters: z
          .object({
            countryCode: z.string().trim().length(2).optional().describe("ISO country code, e.g. US, GB, FR."),
            c1: z.string().trim().max(120).optional(),
            c2: z.string().trim().max(120).optional(),
            c3: z.string().trim().max(120).optional(),
            platform: z.string().trim().max(120).optional(),
            app: z.string().trim().max(120).optional(),
            minRevenue: z.string().trim().max(40).optional().describe("e.g. 1000000"),
            maxRevenue: z.string().trim().max(40).optional(),
          })
          .optional()
          .describe("inputMode filters only."),
        domains: z.array(z.string().trim().min(3).max(200)).max(2000).optional().describe("inputMode manual only."),
        targetMode: z.enum(["leads", "domains"]).default("leads"),
        targetLeadCount: z.number().int().min(1).max(1000).optional().describe("Stop at this many verified leads (default from the instance's settings)."),
        targetDomainCount: z.number().int().min(1).max(5000).optional().describe("targetMode domains: stop after this many qualified domains."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:create", async () => {
        if (input.inputMode === "manual" && !input.domains?.length) throw new ToolError("inputMode manual needs `domains` (the companies to look up).");
        if (input.inputMode === "filters" && !input.filters) throw new ToolError("inputMode filters needs `filters` (at least `countryCode`).");
        const campaign = await createProspectingCampaign({
          name: input.name,
          inputMode: input.inputMode as CampaignInputMode,
          jobTitles: input.jobTitles ?? [],
          targetMode: input.targetMode as CampaignTargetMode,
          targetLeadCount: input.targetLeadCount,
          targetDomainCount: input.targetDomainCount,
          filters: input.inputMode === "filters" ? (input.filters as CampaignFilters) : undefined,
        });
        let staged: number | null = null;
        let lookup: Awaited<ReturnType<typeof lookupManualDomains>> | null = null;
        if (input.inputMode === "manual") {
          lookup = await lookupManualDomains(input.domains ?? []);
          staged = await addManualCandidates(campaign.id, lookup.found);
        }
        return {
          campaignId: campaign.id,
          name: campaign.name,
          inputMode: campaign.inputMode,
          targetMode: campaign.targetMode,
          ...(lookup ? { lookup, staged } : {}),
          url: `${baseUrl}/campaigns/${campaign.id}`,
          next: "The campaign qualifies companies in the background; check it in the app.",
        };
      }),
  );

  tools["campaigns_create_calling"] = server.registerTool(
    "campaigns_create_calling",
    {
      title: "Create a calling campaign",
      description: [
        "Create a dialer campaign. `ai: true` makes an AI calling campaign: the agent calls the leads, follows the reach/chase steps and books meetings. It is created paused and blocked until it has a calling number, instructions and leads — set its goal, voice, booking link, steps and leads in the app.",
        "`ai: false` makes a hand-run campaign where a rep dials each lead. Like the app's New campaign, it is created active with no contacts; add contacts and a number before anyone dials.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(2000).optional(),
        ai: z.boolean().default(false).describe("true = an AI agent places the calls; false = a rep dials."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "campaigns:create", async () => {
        if (input.ai) {
          const campaign = await createAiCampaign(parseCreateAiCampaignRequest({ name: input.name, description: input.description }));
          return {
            campaignId: campaign.id,
            name: campaign.name,
            kind: "ai",
            status: campaign.status,
            blocker: campaign.blocker,
            url: `${baseUrl}/calling/campaigns/ai/${campaign.id}`,
            next: "Set its goal, instructions, voice and steps and add leads in the app, then launch it.",
          };
        }
        const campaign = await createCallCampaign({ name: input.name, description: input.description ?? null });
        return {
          campaignId: campaign.id,
          name: campaign.name,
          kind: "hand_run",
          status: campaign.status,
          url: `${baseUrl}/calling/campaigns/${campaign.id}`,
          next: "Add contacts and a calling number in the app; the campaign is already active.",
        };
      }),
  );

  return tools;
}
