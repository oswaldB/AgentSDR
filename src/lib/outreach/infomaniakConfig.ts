import "server-only";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { decryptIntegrationCredential } from "@/lib/integrations/credentials";
import { currentOrganizationId, inOrg } from "@/lib/tenancy/scope";
import { infomaniakMailboxCredentials, mailboxes } from "./schema";

const configSchema = z.array(z.object({
  organizationId: z.string().min(1),
  emailAddress: z.email().transform((s) => s.toLowerCase()),
  password: z.string().min(1),
}));

export type InfomaniakMailboxConfig = {
  organizationId: string;
  emailAddress: string;
  password: string;
};

/** Legacy server-file support; new credentials are entered in the app and encrypted in Postgres. */
export function configuredInfomaniakMailboxes(): InfomaniakMailboxConfig[] {
  const path = process.env.INFOMANIAK_MAILBOXES_FILE;
  if (!path) return [];
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new Error("Cannot read Infomaniak mailbox secret file"); }
  const result = configSchema.safeParse(value);
  // Do not include Zod input/errors: these can contain passwords.
  if (!result.success) throw new Error("Invalid Infomaniak mailbox secret file");
  const emails = result.data.map((m) => m.emailAddress);
  if (new Set(emails).size !== emails.length) throw new Error("Duplicate address in Infomaniak mailbox secret file");
  return result.data;
}

/** Pure organization/address match, shared by tests and the legacy-file fallback. */
export function findInfomaniakMailbox(configs: InfomaniakMailboxConfig[], organizationId: string, emailAddress: string) {
  const email = emailAddress.trim().toLowerCase();
  return configs.find((m) => m.organizationId === organizationId && m.emailAddress === email);
}

function decryptPassword(payload: string): string {
  try { return decryptIntegrationCredential(payload); }
  catch { throw new Error("Unable to decrypt stored Infomaniak mailbox credential"); }
}

/** Server-only credential lookup, scoped to the active organization. */
export async function infomaniakMailbox(emailAddress: string): Promise<InfomaniakMailboxConfig | undefined> {
  const organizationId = currentOrganizationId();
  const email = emailAddress.trim().toLowerCase();
  const [stored] = await db
    .select({ encryptedPassword: infomaniakMailboxCredentials.encryptedPassword })
    .from(mailboxes)
    .innerJoin(infomaniakMailboxCredentials, eq(infomaniakMailboxCredentials.mailboxId, mailboxes.id))
    .where(and(inOrg(mailboxes), eq(mailboxes.emailAddress, email)))
    .limit(1);
  if (stored) return { organizationId, emailAddress: email, password: decryptPassword(stored.encryptedPassword) };
  return findInfomaniakMailbox(configuredInfomaniakMailboxes(), organizationId, email);
}

/** Whether this organization has any database-backed or legacy-file credentials. */
export async function hasInfomaniakMailboxes(): Promise<boolean> {
  const organizationId = currentOrganizationId();
  if (configuredInfomaniakMailboxes().some((m) => m.organizationId === organizationId)) return true;
  const [stored] = await db
    .select({ mailboxId: infomaniakMailboxCredentials.mailboxId })
    .from(infomaniakMailboxCredentials)
    .innerJoin(mailboxes, eq(infomaniakMailboxCredentials.mailboxId, mailboxes.id))
    .where(inOrg(mailboxes))
    .limit(1);
  return Boolean(stored);
}

/** All organizations' credentials for the server-side scheduler; callers must enter each organization scope. */
export async function configuredInfomaniakMailboxesForScheduler(): Promise<InfomaniakMailboxConfig[]> {
  const legacy = configuredInfomaniakMailboxes();
  const stored = await db
    .select({
      organizationId: mailboxes.organizationId,
      emailAddress: mailboxes.emailAddress,
      encryptedPassword: infomaniakMailboxCredentials.encryptedPassword,
    })
    .from(mailboxes)
    .innerJoin(infomaniakMailboxCredentials, eq(infomaniakMailboxCredentials.mailboxId, mailboxes.id));
  const merged = new Map<string, InfomaniakMailboxConfig>();
  for (const item of legacy) merged.set(`${item.organizationId}:${item.emailAddress}`, item);
  for (const item of stored) {
    merged.set(`${item.organizationId}:${item.emailAddress}`, {
      organizationId: item.organizationId,
      emailAddress: item.emailAddress,
      password: decryptPassword(item.encryptedPassword),
    });
  }
  return [...merged.values()];
}
