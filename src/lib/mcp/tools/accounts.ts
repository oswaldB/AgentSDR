import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { db } from "@/lib/db";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";
import { linkedInAccounts } from "@/lib/linkedin/schema";
import { hostedAuthCallbackUrls } from "@/lib/linkedin/hostedAuthUrls";
import { requirePlatformCredentials } from "@/lib/platform/credentials";
import { connectMailbox } from "@/lib/outreach/mailboxes";
import { parseCreateStationRequest, createStation } from "@/lib/calls/stations";
import { STATION_LAUNCHERS } from "@/lib/calls/stationContract";
import { syncWhatsappAccounts } from "@/lib/whatsapp/accounts";
import { createLinkedInHostedAuthLink } from "@/services/unipile.service";
import type { ApiScope } from "@/lib/publicApi/scopes";
import { appBaseUrl } from "../oauth";
import { listSenders, SENDER_CHANNELS } from "../senders";
import { dropUnscopedTools, runTool as run, ToolError } from "../toolkit";

/**
 * Sending accounts as MCP tools: see what each channel sends from, add an
 * email mailbox, start connecting a LinkedIn account, re-read the WhatsApp
 * numbers from Unipile, and create a cloud calling number.
 *
 * Two of these cannot be finished from a chat, and say so instead of
 * pretending: a LinkedIn account is connected in Unipile's hosted wizard
 * (the tool returns the single-use URL), and a WhatsApp number is linked by
 * scanning a QR code in the Unipile dashboard before it is synced here.
 */

export const ACCOUNTS_TOOL_SCOPES = {
  accounts_list: "accounts:manage",
  accounts_add_mailbox: "accounts:manage",
  accounts_add_linkedin: "accounts:manage",
  accounts_sync_whatsapp: "accounts:manage",
  accounts_add_calling_number: "accounts:manage",
} as const satisfies Record<string, ApiScope>;

export function registerAccountsTools(server: McpServer, granted: readonly ApiScope[]) {
  dropUnscopedTools(registerAllAccountsTools(server), ACCOUNTS_TOOL_SCOPES, granted);
}

function registerAllAccountsTools(server: McpServer) {
  const baseUrl = appBaseUrl();
  const tools: Record<string, { remove: () => void }> = {};

  tools["accounts_list"] = server.registerTool(
    "accounts_list",
    {
      title: "List sending accounts",
      description:
        "Everything this organization sends from, with the ids other tools take: email mailboxes (status, daily limit, last error), LinkedIn accounts, WhatsApp numbers (status, warm-up, default) and cloud calling numbers (status, whether a call is running). Settings → Channels shows the same lists.",
      inputSchema: z.object({
        channel: z.enum(["email", "linkedin", "whatsapp", "calling"]).optional().describe("Only this channel; omit for all of them."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "accounts:manage", async () =>
        listSenders(input.channel ? [input.channel] : [...SENDER_CHANNELS], baseUrl)),
  );

  tools["accounts_add_mailbox"] = server.registerTool(
    "accounts_add_mailbox",
    {
      title: "Add an email mailbox",
      description: [
        "Connect an IMAP/SMTP mailbox as a sending account: the address, its password (an app password for Gmail or Google Workspace), and optionally a display name and an HTML signature. Rahan stores the password encrypted, then tests SMTP and IMAP right away and reports what failed.",
        "The secret goes through this chat to the server; if the user would rather not paste it, they can add the mailbox in Settings → Email accounts instead.",
      ].join("\n\n"),
      inputSchema: z.object({
        emailAddress: z.string().trim().email().describe("The mailbox address, e.g. sales@acme.com."),
        password: z.string().min(1).max(4096).describe("The mailbox password (app password when the provider requires one)."),
        displayName: z.string().trim().max(120).optional().describe("The name recipients see."),
        signatureHtml: z.string().max(20_000).optional().describe("HTML signature appended to sent mail."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input, ctx) =>
      run(ctx, "accounts:manage", async () => {
        const result = await connectMailbox({
          emailAddress: input.emailAddress,
          password: input.password,
          displayName: input.displayName ?? null,
          signatureHtml: input.signatureHtml ?? null,
        });
        if (!result.ok) throw new ToolError(result.error);
        return {
          mailboxId: result.mailboxId,
          address: input.emailAddress.toLowerCase(),
          status: result.status,
          settingsUrl: `${baseUrl}/settings/email-accounts`,
          next: "The mailbox can send now. Its daily limit and sending hours are under Settings → Email rules.",
        };
      }),
  );

  tools["accounts_add_linkedin"] = server.registerTool(
    "accounts_add_linkedin",
    {
      title: "Connect a LinkedIn account",
      description: [
        "Start connecting a LinkedIn account. Unipile's hosted wizard does the sign-in in a browser, so this returns a single-use link: give it to the user and ask them to open it and finish the wizard.",
        "The account appears in accounts_list (channel linkedin) once Unipile reports it; the Settings → LinkedIn accounts page syncs it automatically. Pass `reconnectAccountId` only to sign a disconnected account back in.",
      ].join("\n\n"),
      inputSchema: z.object({
        label: z.string().trim().max(80).default("rahan").describe("A name for this connection, shown in the Unipile wizard."),
        reconnectAccountId: z
          .string()
          .uuid()
          .optional()
          .describe("Only to sign an existing, disconnected LinkedIn account back in: its id from accounts_list."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input, ctx) =>
      run(ctx, "accounts:manage", async () => {
        const credentials = await requirePlatformCredentials("unipile");
        let reconnectUnipileId: string | null = null;
        if (input.reconnectAccountId) {
          const [account] = await db
            .select({ linkedinId: linkedInAccounts.linkedinId })
            .from(linkedInAccounts)
            .where(and(inOrg(linkedInAccounts), eq(linkedInAccounts.id, input.reconnectAccountId)))
            .limit(1);
          if (!account) throw new ToolError("No LinkedIn account with that id in this organization — take it from accounts_list.");
          reconnectUnipileId = account.linkedinId;
        }
        const url = await createLinkedInHostedAuthLink({
          name: input.label,
          ...hostedAuthCallbackUrls(baseUrl, credentials.notifySecret, currentOrganizationId()),
          reconnectAccountId: reconnectUnipileId,
        });
        return {
          url,
          expiresInMinutes: 15,
          next: "Open this link now, sign in to LinkedIn and finish Unipile's wizard. The link is single-use and expires quickly.",
        };
      }),
  );

  tools["accounts_sync_whatsapp"] = server.registerTool(
    "accounts_sync_whatsapp",
    {
      title: "Sync WhatsApp numbers",
      description: [
        "Re-read the WhatsApp numbers from Unipile, which is how a newly linked number reaches Rahan: they are linked by scanning a QR code in the Unipile dashboard (Accounts → Connect → WhatsApp), not from here.",
        "Returns the numbers now known: their status, phone, whether each is the default sender and when its new-chat warm-up ends.",
      ].join("\n\n"),
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (_input, ctx) =>
      run(ctx, "accounts:manage", async () => {
        const numbers = await syncWhatsappAccounts();
        return {
          numbers: numbers.map((row) => ({
            id: row.id,
            name: row.name,
            phone: row.phone,
            status: row.status,
            isDefault: row.isDefault,
            warmUpEndsAt: row.warmUpEndsAt,
          })),
          settingsUrl: `${baseUrl}/settings/whatsapp-accounts`,
        };
      }),
  );

  tools["accounts_add_calling_number"] = server.registerTool(
    "accounts_add_calling_number",
    {
      title: "Add a cloud calling number",
      description: [
        "Create a cloud calling number: a WhatsApp number whose WhatsApp Web runs in a remote browser that places the calls. Give the E.164 number and a name; `launcher` says how the browser opens (default `cloak`, Rahan's stealth Chromium with a saved profile).",
        "A GoLogin number (`gologin_sdk` / `gologin_cloud`) also needs `gologinProfileId`. The number is created in onboarding status: the worker links WhatsApp Web on its first call.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().min(1).max(80),
        phone: z.string().trim().min(4).max(32).describe("With its country code, e.g. +33612345678."),
        launcher: z.enum(STATION_LAUNCHERS).default("cloak"),
        gologinProfileId: z.string().trim().max(120).optional(),
        proxyId: z.string().uuid().optional().describe("The IP this number's browser goes out from, if one is assigned."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input, ctx) =>
      run(ctx, "accounts:manage", async () => {
        const request = parseCreateStationRequest({
          name: input.name,
          phone: input.phone,
          launcher: input.launcher,
          gologinProfileId: input.gologinProfileId ?? null,
          proxyId: input.proxyId ?? null,
        });
        const station = await createStation(request);
        return {
          callingNumberId: station.id,
          name: station.name,
          phone: station.phone,
          status: station.status,
          settingsUrl: `${baseUrl}/settings/whatsapp-stations`,
          next: "The worker links WhatsApp Web on its first call. Add it to a calling campaign, or let it send WhatsApp messages.",
        };
      }),
  );

  return tools;
}
