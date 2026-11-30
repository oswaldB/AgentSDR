import { SettingsPage } from "@/components/settings/SettingsPage";

export const metadata = { title: "Email connection" };
export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <SettingsPage
      title="Email connection"
      description="Infomaniak SMTP sending and IMAP reply sync."
      width="narrow"
    >
      <section className="rounded-xl border border-stroke-soft-200 bg-bg-white-0 p-5">
        <h2 className="text-label-md text-text-strong-950">Infomaniak mail servers</h2>
        <dl className="mt-4 grid gap-3 text-paragraph-sm sm:grid-cols-[9rem_1fr]">
          <dt className="text-text-sub-600">SMTP</dt>
          <dd className="text-text-strong-950">mail.infomaniak.com · port 465 · TLS</dd>
          <dt className="text-text-sub-600">IMAP</dt>
          <dd className="text-text-strong-950">mail.infomaniak.com · port 993 · TLS</dd>
        </dl>
        <p className="mt-4 text-paragraph-sm text-text-sub-600">
          Your server administrator configures mailbox addresses and mailbox passwords outside the app. Use Email → Mailboxes to test and manage a configured address. This connection test authenticates SMTP and opens INBOX read-only; it sends nothing.
        </p>
      </section>
    </SettingsPage>
  );
}
