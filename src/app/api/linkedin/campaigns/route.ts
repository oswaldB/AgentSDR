import { NextRequest, NextResponse } from "next/server";
import { withLinkedinOrg } from "@/lib/linkedin/organizations.server";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { campaignAccounts, campaigns as campaignsTable, leads, linkedInAccounts } from "@/lib/linkedin/schema";
import { createLinkedinCampaign, LinkedinCampaignError } from "@/lib/linkedin/campaigns.server";
import { inOrg } from "@/lib/tenancy/scope";

const ACCOUNT_SELECT = {
  id: linkedInAccounts.id,
  username: linkedInAccounts.username,
  name: linkedInAccounts.name,
  profilePictureUrl: linkedInAccounts.profilePictureUrl,
};

type CampaignAccountRow = { id: string; username: string; name: string | null; profilePictureUrl: string | null };

/**
 * Accounts assigned to each campaign, keyed by campaignId. Replaces Prisma's
 * `accounts: { include: { linkedInAccount: { select: ACCOUNT_SELECT } } } }`.
 */
async function accountsByCampaignId(campaignIds: string[]): Promise<Map<string, CampaignAccountRow[]>> {
  const map = new Map<string, CampaignAccountRow[]>();
  if (campaignIds.length === 0) return map;

  const rows = await db
    .select({ campaignId: campaignAccounts.campaignId, ...ACCOUNT_SELECT })
    .from(campaignAccounts)
    .innerJoin(linkedInAccounts, eq(campaignAccounts.linkedinAccountId, linkedInAccounts.id))
    .where(and(inOrg(linkedInAccounts), inArray(campaignAccounts.campaignId, campaignIds)));

  for (const { campaignId, ...account } of rows) {
    const list = map.get(campaignId) ?? [];
    list.push(account);
    map.set(campaignId, list);
  }
  return map;
}

export async function GET(req: Request) {
  return withLinkedinOrg(req, async () => {
    const campaigns = await db
      .select()
      .from(campaignsTable)
      .where(inOrg(campaignsTable))
      .orderBy(desc(campaignsTable.createdAt));

    const campaignIds = campaigns.map((c) => c.id);
    const accountsByCampaign = await accountsByCampaignId(campaignIds);

    // Replaces `_count: { leads: true }` + `leads: { select: { status: true } }`:
    // one grouped count gives both the per-status tally and the total.
    const statusRows = campaignIds.length
      ? await db
          .select({ campaignId: leads.campaignId, status: leads.status, count: count() })
          .from(leads)
          .where(and(inOrg(leads), inArray(leads.campaignId, campaignIds)))
          .groupBy(leads.campaignId, leads.status)
      : [];

    const statusCountsByCampaign = new Map<string, Record<string, number>>();
    const totalLeadsByCampaign = new Map<string, number>();
    for (const row of statusRows) {
      if (!row.campaignId) continue;
      const counts = statusCountsByCampaign.get(row.campaignId) ?? {};
      counts[row.status] = (counts[row.status] ?? 0) + row.count;
      statusCountsByCampaign.set(row.campaignId, counts);
      totalLeadsByCampaign.set(row.campaignId, (totalLeadsByCampaign.get(row.campaignId) ?? 0) + row.count);
    }

    const data = campaigns.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      status: c.status,
      type: c.type,
      accounts: accountsByCampaign.get(c.id) ?? [],
      totalLeads: totalLeadsByCampaign.get(c.id) ?? 0,
      statusCounts: statusCountsByCampaign.get(c.id) ?? {},
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    }));

    return NextResponse.json({ ok: true, campaigns: data });
  });
}

export async function POST(req: NextRequest) {
  return withLinkedinOrg(req, async () => {
    try {
      const body = await req.json();
      if (body?.status === "ACTIVE") {
        return NextResponse.json(
          { ok: false, error: "Create the campaign paused, then add leads and launch it" },
          { status: 400 },
        );
      }
      const campaign = await createLinkedinCampaign({
        name: typeof body?.name === "string" ? body.name : "",
        description: body?.description,
        linkedinAccountIds: Array.isArray(body?.linkedinAccountIds)
          ? body.linkedinAccountIds.filter((id: unknown): id is string => typeof id === "string")
          : [],
        type: body?.type === "PERSONAL" ? "PERSONAL" : "REGULAR",
        invitationMessage: body?.invitationMessage,
        acceptanceMessage: body?.acceptanceMessage,
        followUp1Message: body?.followUp1Message,
        followUp2Message: body?.followUp2Message,
        followUp3Message: body?.followUp3Message,
      });
      return NextResponse.json({ ok: true, campaign });
    } catch (err) {
      if (err instanceof LinkedinCampaignError) {
        return NextResponse.json({ ok: false, error: err.message }, { status: 400 });
      }
      return NextResponse.json({ ok: false, error: String(err) }, { status: 500 });
    }
  });
}
