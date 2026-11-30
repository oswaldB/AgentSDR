import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { mailboxes } from "./schema";
import { inboundEvents } from "@/lib/inbox/schema";
import { fetchNewInboundMessages, type InboundMessage } from "./emailTransport";
import { ingestGmailReply } from "./replyBridge";
import { createStepLogger } from "@/lib/debugLog";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";

type SyncMailboxOptions = {
  fetch?: (emailAddress: string, cursor: string) => Promise<{ messages: InboundMessage[]; newHistoryId: string | null }>;
  ingest?: typeof ingestGmailReply;
};

/** Polls a configured Infomaniak mailbox and sends each new message through the existing reply pipeline. */
export async function syncMailboxInbox(mailboxId: string, options: SyncMailboxOptions = {}) {
  const [mailbox] = await db.select().from(mailboxes).where(and(inOrg(mailboxes), eq(mailboxes.id, mailboxId))).limit(1);
  if (!mailbox || mailbox.status !== "connected" || !mailbox.lastHistoryId) return { synced: 0 };

  let syncResult;
  try {
    syncResult = await (options.fetch ?? fetchNewInboundMessages)(mailbox.emailAddress, mailbox.lastHistoryId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.update(mailboxes).set({ lastError: `sync failed: ${message}` }).where(and(inOrg(mailboxes), eq(mailboxes.id, mailboxId)));
    throw err;
  }

  const { messages, newHistoryId } = syncResult;
  let synced = 0;
  const failures: string[] = [];
  for (const msg of messages) {
    const log = createStepLogger();
    log.info(`IMAP inbound message ${msg.gmailMessageId} — processing`);
    try {
      const result = await (options.ingest ?? ingestGmailReply)(mailbox.emailAddress, msg, log);
      log.finish(result.skipped ? "skipped" : "ok");
      await db.insert(inboundEvents).values({
        organizationId: currentOrganizationId(),
        source: "imap",
        eventType: "inbound_message",
        title: msg.fromName || msg.fromEmail || null,
        status: log.status,
        steps: log.steps,
        payload: msg as unknown as object,
        processed: true,
      });
      if (!result.skipped) synced += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(message);
      log.finish("error");
      await db.insert(inboundEvents).values({
        organizationId: currentOrganizationId(),
        source: "imap",
        eventType: "inbound_message",
        title: msg.fromName || msg.fromEmail || null,
        status: log.status,
        steps: log.steps,
        payload: msg as unknown as object,
        processed: false,
        error: message,
      });
      failures.push(`${msg.gmailMessageId}: ${message}`);
    }
  }

  if (failures.length > 0) {
    const message = `sync incomplete; ${failures.length} message(s) require retry: ${failures.join("; ")}`;
    await db.update(mailboxes).set({ lastError: message }).where(and(inOrg(mailboxes), eq(mailboxes.id, mailboxId)));
    throw new Error(message);
  }

  if (newHistoryId && newHistoryId !== mailbox.lastHistoryId) {
    await db.update(mailboxes).set({ lastHistoryId: newHistoryId, lastError: null }).where(and(inOrg(mailboxes), eq(mailboxes.id, mailboxId)));
  }

  return { synced };
}
