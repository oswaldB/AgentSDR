import "server-only";
import { infomaniakMailbox } from "./infomaniakConfig";
import { fetchInfomaniakInbound, sendInfomaniakEmail, testInfomaniakConnection } from "./infomaniak";
import MailComposer from "nodemailer/lib/mail-composer";
import type { EmailAddress } from "@/lib/email/recipients";

export type MailboxConnectionTest =
  | { ok: true; profileEmail: string; historyId: string | null }
  | { ok: false; error: string };

/** Tests only the configured Infomaniak SMTP and IMAP credentials; it never sends mail. */
export async function testMailboxConnection(emailAddress: string): Promise<MailboxConnectionTest> {
  if (!(await infomaniakMailbox(emailAddress))) {
    return { ok: false, error: "This mailbox password is not configured for Infomaniak in this organization" };
  }
  return testInfomaniakConnection(emailAddress);
}

export type SendEmailResult = {
  id: string | null;
  messageId: string | null;
  threadId: string | null;
};

export type SendEmailParams = {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string;
  references?: string[];
  threadId?: string;
  cc?: string[];
  bcc?: string[];
  fromName?: string | null;
  unsubscribeUrl?: string;
};

/** Builds a MIME message for SMTP. Bcc recipients are sent in the SMTP envelope, never in message headers. */
export async function buildRawEmailMessage(params: SendEmailParams): Promise<Buffer> {
  const { from, to, subject, text, html, inReplyTo, references, cc, bcc, unsubscribeUrl, fromName } = params;
  const mail = new MailComposer({
    from: fromName ? `"${fromName.replace(/["\\]/g, "\\$&")}" <${from}>` : from,
    to,
    cc,
    bcc,
    subject,
    text,
    html: html ?? text,
    headers: {
      ...(inReplyTo ? { "In-Reply-To": inReplyTo } : {}),
      ...(references && references.length ? { References: references.join(" ") } : {}),
      ...(unsubscribeUrl
        ? {
            "List-Unsubscribe": `<${unsubscribeUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }
        : {}),
    },
  });
  return new Promise<Buffer>((resolve, reject) =>
    mail.compile().build((err, raw) => (err ? reject(err) : resolve(raw))),
  );
}

/** Sends only through the organization's configured Infomaniak SMTP mailbox. */
export async function sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
  if (!(await infomaniakMailbox(params.from))) {
    throw new Error("This mailbox password is not configured for Infomaniak in this organization");
  }
  return sendInfomaniakEmail(params);
}

/** Legacy database/API field names are retained; message IDs and cursors are IMAP-derived. */
export type InboundMessage = {
  gmailMessageId: string;
  threadId: string | null;
  fromEmail: string | null;
  fromName: string | null;
  toEmail: string | null;
  to: EmailAddress[];
  cc: EmailAddress[];
  replyTo: EmailAddress[];
  ccEmails: string[];
  subject: string | null;
  bodyText: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  internalDate: Date | null;
};

/** Fetches new messages from Infomaniak INBOX using the persisted IMAP cursor. */
export async function fetchNewInboundMessages(
  emailAddress: string,
  cursor: string,
): Promise<{ messages: InboundMessage[]; newHistoryId: string | null }> {
  if (!(await infomaniakMailbox(emailAddress))) {
    throw new Error("This mailbox is not configured for Infomaniak in this organization");
  }
  return fetchInfomaniakInbound(emailAddress, cursor);
}
