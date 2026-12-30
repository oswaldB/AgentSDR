import "server-only";

import { desc } from "drizzle-orm";
import { db } from "@/lib/db";
import { inOrg } from "@/lib/tenancy/scope";
import { linkedInAccounts } from "@/lib/linkedin/schema";
import { listMailboxes } from "@/lib/outreach/mailboxes";
import { listStations } from "@/lib/calls/stations";
import { listWhatsappAccounts } from "@/lib/whatsapp/accounts";

/**
 * What each channel sends from, as the MCP tools report it: the same lists
 * Settings → Channels shows, with the ids a campaign takes and a link to the
 * screen that edits them. One implementation for both `accounts_list` and
 * `campaigns_list_senders`.
 */

export const SENDER_CHANNELS = ["email", "linkedin", "whatsapp", "calling"] as const;
export type SenderChannel = (typeof SENDER_CHANNELS)[number];

export type SenderLists = Partial<Record<SenderChannel, Record<string, unknown>[]>>;

export async function listSenders(channels: readonly SenderChannel[], baseUrl: string): Promise<SenderLists> {
  const result: SenderLists = {};

  if (channels.includes("email")) {
    result.email = (await listMailboxes()).map((row) => ({
      id: row.id,
      address: row.emailAddress,
      name: row.displayName,
      status: row.status,
      dailySendLimit: row.dailySendLimit,
      todayEmailsSent: row.todayEmailsSent,
      lastTestedAt: row.lastTestedAt?.toISOString() ?? null,
      lastError: row.lastError,
      settingsUrl: `${baseUrl}/settings/email-accounts`,
    }));
  }

  if (channels.includes("linkedin")) {
    const rows = await db
      .select({ id: linkedInAccounts.id, name: linkedInAccounts.name, username: linkedInAccounts.username, createdAt: linkedInAccounts.createdAt })
      .from(linkedInAccounts)
      .where(inOrg(linkedInAccounts))
      .orderBy(desc(linkedInAccounts.createdAt));
    result.linkedin = rows.map((row) => ({
      id: row.id,
      name: row.name,
      username: row.username,
      connectedAt: row.createdAt.toISOString(),
      settingsUrl: `${baseUrl}/settings/linkedin-accounts`,
    }));
  }

  if (channels.includes("whatsapp")) {
    result.whatsapp = (await listWhatsappAccounts()).map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      status: row.status,
      isDefault: row.isDefault,
      connectedAt: row.connectedAt,
      warmUpEndsAt: row.warmUpEndsAt,
      settingsUrl: `${baseUrl}/settings/whatsapp-accounts`,
    }));
  }

  if (channels.includes("calling")) {
    result.calling = (await listStations()).map((row) => ({
      id: row.id,
      name: row.name,
      phone: row.phone,
      status: row.status,
      busyCallId: row.busyCallId,
      lastError: row.lastError,
      settingsUrl: `${baseUrl}/settings/whatsapp-stations`,
    }));
  }

  return result;
}
