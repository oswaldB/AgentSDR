import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { encryptIntegrationCredential } from "@/lib/integrations/credentials";
import { channelRules } from "@/lib/channels/rules.server";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";
import { testMailboxConnection } from "./emailTransport";
import { infomaniakMailboxCredentials, mailboxes, outreachEmails, outreachLeads, outreachMailboxQueue } from "./schema";
import { mailboxHoursFromWeekly } from "./workingHours";

export async function listMailboxes() {
  return db.select().from(mailboxes).where(inOrg(mailboxes)).orderBy(mailboxes.createdAt);
}

export async function getMailbox(id: string) {
  const [row] = await db.select().from(mailboxes).where(and(inOrg(mailboxes), eq(mailboxes.id, id))).limit(1);
  return row ?? null;
}

export type ConnectMailboxResult =
  | { ok: true; mailboxId: string; status: "connected" }
  | { ok: false; error: string };

function passwordError(password: unknown): string | null {
  if (typeof password !== "string" || password.length === 0) return "Mailbox password is required";
  if (password.length > 4096) return "Mailbox password is too long";
  return null;
}

async function savePassword(mailboxId: string, password: string) {
  const encryptedPassword = encryptIntegrationCredential(password);
  await db.insert(infomaniakMailboxCredentials)
    .values({ mailboxId, encryptedPassword, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: infomaniakMailboxCredentials.mailboxId,
      set: { encryptedPassword, updatedAt: new Date() },
    });
}

async function testAndRecord(mailbox: NonNullable<Awaited<ReturnType<typeof getMailbox>>>): Promise<ConnectMailboxResult> {
  const test = await testMailboxConnection(mailbox.emailAddress);
  if (test.ok) {
    await db.update(mailboxes)
      .set({
        status: "connected",
        lastError: null,
        lastTestedAt: new Date(),
        lastHistoryId: mailbox.lastHistoryId?.startsWith("imap:") ? mailbox.lastHistoryId : test.historyId,
        updatedAt: new Date(),
      })
      .where(and(inOrg(mailboxes), eq(mailboxes.id, mailbox.id)));
    return { ok: true, mailboxId: mailbox.id, status: "connected" };
  }

  await db.update(mailboxes)
    .set({ status: "failed", lastError: test.error, lastTestedAt: new Date(), updatedAt: new Date() })
    .where(and(inOrg(mailboxes), eq(mailboxes.id, mailbox.id)));
  return { ok: false, error: test.error };
}

/** Adds or updates an Infomaniak mailbox. The password is encrypted before it is persisted. */
export async function connectMailbox(input: {
  emailAddress: string;
  password: string;
  displayName?: string | null;
  signatureHtml?: string | null;
}): Promise<ConnectMailboxResult> {
  const emailAddress = input.emailAddress.trim().toLowerCase();
  if (!emailAddress || !emailAddress.includes("@")) return { ok: false, error: "Invalid email address" };
  const invalidPassword = passwordError(input.password);
  if (invalidPassword) return { ok: false, error: invalidPassword };

  const [existing] = await db.select().from(mailboxes)
    .where(and(inOrg(mailboxes), eq(mailboxes.emailAddress, emailAddress))).limit(1);
  if (!existing) {
    // Mailbox addresses are globally unique, so they cannot be assigned to two organizations.
    const [elsewhere] = await db.select({ id: mailboxes.id }).from(mailboxes)
      .where(eq(mailboxes.emailAddress, emailAddress)).limit(1);
    if (elsewhere) return { ok: false, error: `${emailAddress} is already connected to another organization` };
  }

  const rules = existing ? null : await channelRules("email");
  const mailboxId = existing?.id ?? (
    await db.insert(mailboxes).values({
      organizationId: currentOrganizationId(),
      emailAddress,
      displayName: input.displayName?.trim() || null,
      signatureHtml: input.signatureHtml?.trim() || null,
      status: "connecting",
      dailySendLimit: rules!.dailySendLimit,
      workingHours: mailboxHoursFromWeekly(rules!.sendingHours),
    }).returning({ id: mailboxes.id })
  )[0].id;

  // Persist the encrypted password before testing, so a failed test can be retried
  // or corrected from the app without ever returning the secret to the browser.
  await savePassword(mailboxId, input.password);
  if (existing) {
    await db.update(mailboxes).set({
      displayName: input.displayName?.trim() || existing.displayName,
      ...(input.signatureHtml !== undefined ? { signatureHtml: input.signatureHtml?.trim() || null } : {}),
      updatedAt: new Date(),
    }).where(and(inOrg(mailboxes), eq(mailboxes.id, mailboxId)));
  }

  const mailbox = await getMailbox(mailboxId);
  if (!mailbox) return { ok: false, error: "Mailbox could not be loaded after saving" };
  return testAndRecord(mailbox);
}

/** Re-runs SMTP/IMAP authentication using the saved encrypted credential. */
export async function retestMailbox(id: string): Promise<ConnectMailboxResult> {
  const mailbox = await getMailbox(id);
  if (!mailbox) return { ok: false, error: "mailbox not found" };
  return testAndRecord(mailbox);
}

/** Replaces the saved password and immediately validates SMTP and IMAP without sending email. */
export async function updateMailboxPassword(id: string, password: string): Promise<ConnectMailboxResult> {
  const invalidPassword = passwordError(password);
  if (invalidPassword) return { ok: false, error: invalidPassword };
  const mailbox = await getMailbox(id);
  if (!mailbox) return { ok: false, error: "mailbox not found" };
  await savePassword(mailbox.id, password);
  return testAndRecord(mailbox);
}

export async function deleteMailbox(id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [mailbox] = await tx.select({ id: mailboxes.id }).from(mailboxes)
      .where(and(inOrg(mailboxes), eq(mailboxes.id, id))).limit(1).for("update");
    if (!mailbox) return false;

    // Preserve history, release pending leads for another sender, and cancel
    // in-progress follow-ups tied to the removed sender before deleting it.
    await tx.delete(outreachMailboxQueue).where(eq(outreachMailboxQueue.mailboxId, id));
    await tx.update(outreachEmails).set({
      status: "failed",
      error: "Mailbox removed before send",
      mailboxId: null,
    }).where(and(eq(outreachEmails.mailboxId, id), eq(outreachEmails.status, "scheduled")));
    await tx.update(outreachEmails).set({ mailboxId: null }).where(eq(outreachEmails.mailboxId, id));
    await tx.update(outreachLeads).set({
      mailboxId: null,
      sequenceStatus: "sequence_completed",
      nextSendAt: null,
      updatedAt: new Date(),
    }).where(and(
      eq(outreachLeads.mailboxId, id),
      inArray(outreachLeads.sequenceStatus, ["initial_sent", "in_follow_up"]),
    ));
    await tx.update(outreachLeads).set({ mailboxId: null, updatedAt: new Date() })
      .where(eq(outreachLeads.mailboxId, id));
    await tx.delete(mailboxes).where(and(inOrg(mailboxes), eq(mailboxes.id, id)));
    return true;
  });
}
