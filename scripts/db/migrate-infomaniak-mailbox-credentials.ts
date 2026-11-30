/** Idempotent runtime migration for app-managed Infomaniak mailbox credentials. */
import { SQL } from "bun";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");

  const sql = new SQL(url, {
    max: 1,
    tls: process.env.DATABASE_SSL === "disable" ? false : { rejectUnauthorized: false },
  });
  try {
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS public.outreach_mailbox_credentials (
        mailbox_id uuid NOT NULL,
        encrypted_password text NOT NULL,
        created_at timestamp with time zone NOT NULL DEFAULT now(),
        updated_at timestamp with time zone NOT NULL DEFAULT now(),
        CONSTRAINT outreach_mailbox_credentials_pkey PRIMARY KEY (mailbox_id),
        CONSTRAINT outreach_mailbox_credentials_mailbox_fk
          FOREIGN KEY (mailbox_id) REFERENCES public.outreach_mailboxes(id) ON DELETE CASCADE
      );
    `).simple();
    console.log("Infomaniak mailbox credential storage is ready.");
  } finally {
    await sql.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Infomaniak credential migration failed");
  process.exit(1);
});
