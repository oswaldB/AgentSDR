import "server-only";

import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";
import { linkedinSequenceError, normalizeLinkedinSequence } from "./campaignSequence";
import {
  campaignAccounts,
  campaigns as campaignsTable,
  linkedInAccounts,
  type CampaignStatus,
  type CampaignType,
} from "./schema";

/**
 * Creating a LinkedIn campaign, in one place: the app's route and the MCP
 * tool both call this, so the rules (a campaign is created paused, its
 * sequence must be valid, its senders must be this organization's) hold
 * wherever the request comes from.
 */

const ACCOUNT_SELECT = {
  id: linkedInAccounts.id,
  username: linkedInAccounts.username,
  name: linkedInAccounts.name,
  profilePictureUrl: linkedInAccounts.profilePictureUrl,
};

export type LinkedinCampaignSender = {
  id: string;
  username: string;
  name: string | null;
  profilePictureUrl: string | null;
};

export type CreateLinkedinCampaignInput = {
  name: string;
  description?: string | null;
  /** Ids from the LinkedIn accounts screen; empty means no sender yet (the campaign cannot launch). */
  linkedinAccountIds?: string[];
  type?: CampaignType;
  invitationMessage?: string | null;
  acceptanceMessage?: string | null;
  followUp1Message?: string | null;
  followUp2Message?: string | null;
  followUp3Message?: string | null;
};

export type LinkedinCampaignView = {
  id: string;
  name: string;
  description: string | null;
  status: CampaignStatus;
  type: CampaignType;
  invitationMessage: string | null;
  acceptanceMessage: string | null;
  followUp1Message: string | null;
  followUp2Message: string | null;
  followUp3Message: string | null;
  accounts: LinkedinCampaignSender[];
  totalLeads: number;
  statusCounts: Record<string, number>;
  createdAt: string;
  updatedAt: string;
};

/** A refusal the caller can act on (a missing name, an invalid sequence, an unknown sender). */
export class LinkedinCampaignError extends Error {}

/**
 * Always paused: leads are added and the campaign is launched from the app,
 * never by creating it.
 */
export async function createLinkedinCampaign(input: CreateLinkedinCampaignInput): Promise<LinkedinCampaignView> {
  const name = input.name?.trim();
  if (!name) throw new LinkedinCampaignError("Name is required");
  const ids = [...new Set((input.linkedinAccountIds ?? []).filter((id) => Boolean(id.trim())))];
  const campaignType: CampaignType = input.type === "PERSONAL" ? "PERSONAL" : "REGULAR";
  const sequence = normalizeLinkedinSequence({
    invitationMessage: input.invitationMessage,
    acceptanceMessage: input.acceptanceMessage,
    followUp1Message: input.followUp1Message,
    followUp2Message: input.followUp2Message,
    followUp3Message: input.followUp3Message,
  });
  const sequenceError = linkedinSequenceError(sequence);
  if (sequenceError) throw new LinkedinCampaignError(sequenceError);

  if (ids.length) {
    const connected = await db
      .select({ id: linkedInAccounts.id })
      .from(linkedInAccounts)
      .where(and(inOrg(linkedInAccounts), inArray(linkedInAccounts.id, ids)));
    if (connected.length !== ids.length) {
      throw new LinkedinCampaignError("One or more LinkedIn senders no longer exist");
    }
  }

  const created = await db.transaction(async (tx) => {
    const [campaign] = await tx
      .insert(campaignsTable)
      .values({
        organizationId: currentOrganizationId(),
        name,
        description: input.description?.trim() || null,
        type: campaignType,
        status: "PAUSED",
        invitationMessage: sequence.invitationMessage || null,
        acceptanceMessage: sequence.acceptanceMessage || null,
        followUp1Message: sequence.followUp1Message || null,
        followUp2Message: sequence.followUp2Message || null,
        followUp3Message: sequence.followUp3Message || null,
        updatedAt: new Date(),
      })
      .returning();
    if (!campaign) throw new Error("Campaign insert did not return a row");

    if (ids.length) {
      await tx
        .insert(campaignAccounts)
        .values(ids.map((id) => ({ campaignId: campaign.id, linkedinAccountId: id })));
    }
    return campaign;
  });

  const accounts = ids.length
    ? await db
        .select(ACCOUNT_SELECT)
        .from(campaignAccounts)
        .innerJoin(linkedInAccounts, eq(campaignAccounts.linkedinAccountId, linkedInAccounts.id))
        .where(eq(campaignAccounts.campaignId, created.id))
    : [];

  return {
    ...created,
    accounts,
    totalLeads: 0,
    statusCounts: {},
    createdAt: created.createdAt.toISOString(),
    updatedAt: created.updatedAt.toISOString(),
  };
}
