import "server-only";

import { and, eq, gt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { publicAppUrl } from "@/lib/http/publicAppUrl";
import { authEmail, sendAuthEmail } from "./email";
import { roles, type OrgRole } from "./permissions";
import { invitations, members, organizations, users } from "./schema";

/**
 * Inviting someone into an organization, from server code with no browser
 * session (the MCP tools; Better Auth's own invite endpoint needs one).
 *
 * It writes the same `invitations` row the plugin writes and sends the same
 * email, so the recipient accepts at /accept-invitation/<id> exactly as they
 * would from the app: the accept endpoint reads the row, checks the address
 * and the expiry, and creates the membership.
 */

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type InviteMemberInput = {
  organizationId: string;
  /** The person sending the invitation; they appear in the email. */
  inviter: { id: string; name: string; email: string };
  email: string;
  role: OrgRole;
};

export type InviteMemberResult = {
  invitationId: string;
  email: string;
  role: OrgRole;
  expiresAt: Date;
  /** False when there is no Resend key: the email was logged instead of sent. */
  emailSent: boolean;
};

/** A refusal the inviter can act on, in their own words. */
export class InvitationError extends Error {}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function inviteMember(input: InviteMemberInput): Promise<InviteMemberResult> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) throw new InvitationError("That is not an email address.");
  if (!(input.role in roles)) throw new InvitationError(`Role must be one of ${Object.keys(roles).join(", ")}.`);

  const [organization] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, input.organizationId))
    .limit(1);
  if (!organization) throw new InvitationError("Organization not found.");

  const [alreadyMember] = await db
    .select({ id: users.id })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.organizationId, input.organizationId), sql`lower(${users.email}) = ${email}`))
    .limit(1);
  if (alreadyMember) throw new InvitationError(`${email} is already a member of ${organization.name}.`);

  // Like the plugin's cancelPendingInvitationsOnReInvite: inviting again
  // replaces the pending invitation instead of stacking a second one.
  await db
    .update(invitations)
    .set({ status: "canceled" })
    .where(
      and(
        eq(invitations.organizationId, input.organizationId),
        sql`lower(${invitations.email}) = ${email}`,
        eq(invitations.status, "pending"),
        gt(invitations.expiresAt, new Date()),
      ),
    );

  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const [created] = await db
    .insert(invitations)
    .values({
      organizationId: input.organizationId,
      email,
      role: input.role,
      status: "pending",
      expiresAt,
      inviterId: input.inviter.id,
    })
    .returning({ id: invitations.id });
  if (!created) throw new Error("invitations insert did not return a row");

  const baseUrl = publicAppUrl();
  if (!baseUrl) throw new InvitationError("BETTER_AUTH_URL is not set, so the invitation link cannot be built.");

  let emailSent = true;
  try {
    await sendAuthEmail(
      authEmail({
        to: email,
        subject: `${input.inviter.name} invited you to ${organization.name} on Rahan`,
        intro: `${input.inviter.name} (${input.inviter.email}) invited you to join ${organization.name} on Rahan.`,
        action: "Accept invitation",
        url: `${baseUrl}/accept-invitation/${created.id}`,
        outro: "This invitation expires in 7 days. If you weren't expecting it, you can ignore this email.",
      }),
    );
  } catch (error) {
    // The row stays: an admin can resend from the app once email is fixed.
    emailSent = false;
    console.error("[auth] invitation email failed:", error);
  }

  return { invitationId: created.id, email, role: input.role, expiresAt, emailSent };
}

/** The organization's pending invitations, for "who is still to join". */
export async function listPendingInvitations(organizationId: string) {
  return db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt })
    .from(invitations)
    .where(and(eq(invitations.organizationId, organizationId), eq(invitations.status, "pending"), gt(invitations.expiresAt, new Date())))
    .orderBy(invitations.expiresAt);
}
