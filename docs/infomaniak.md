# Infomaniak mailboxes

AgentSDR uses Infomaniak SMTP for sending and IMAP for reply polling. Email transport does not use Google Workspace or a forwarding service.

## Add a mailbox

1. Create the mailbox in Infomaniak. Use its **mailbox password**, not the Infomaniak Manager password.
2. In AgentSDR, open **Settings → Email → Mailboxes → Add mailbox**.
3. Enter the full email address and mailbox password, then choose **Connect & test**. The test authenticates to SMTP and opens INBOX read-only; it sends nothing and does not mark messages read.
4. After connecting, use the mailbox row's **Update password** action to rotate the credential. AgentSDR never displays a saved password again.

Passwords are sent to the authenticated application over HTTPS and stored encrypted in Postgres with AES-256-GCM, using the persistent `INTEGRATION_CREDENTIALS_KEY`. Keep that key stable and include it in encrypted backups alongside PostgreSQL; without it, saved credentials cannot be decrypted. The password is never returned by mailbox APIs, written to the repository, or included in application error messages. A legacy `INFOMANIAK_MAILBOXES_FILE` configuration remains supported for existing self-hosted installs, but is not needed for mailboxes added in the app.

## Connection settings

The host and TLS settings are fixed in the adapter:

| Service | Server | Port | Security |
| --- | --- | ---: | --- |
| SMTP | `mail.infomaniak.com` | 465 | TLS |
| IMAP | `mail.infomaniak.com` | 993 | TLS |

The username is the full email address. Allow those outbound ports from the server. Reference: https://www.infomaniak.com/en/support/faq/468/understanding-mail-server-ports-and-protocols

## Reception and safety

- The single-instance outreach scheduler polls connected mailboxes about once a minute, including accounts without a pending outgoing queue. Keep it enabled.
- Initial connection starts at the current end of INBOX. Old messages are not imported. New arrivals are fetched by UID in batches of up to 100, read-only, without marking them read. Mail moved out of INBOX before polling is not seen.
- Cursor advancement happens only after the existing reply pipeline successfully handles the entire batch. Mailbox-scoped identities deduplicate retries.
- Before an Infomaniak campaign send, replies are synced again. If sync fails, that account's campaign send is skipped for the cycle.
- Retesting an account preserves its existing IMAP cursor. A UIDVALIDITY change stops sync instead of silently discarding replies. Reconcile the affected INBOX and pending campaigns before an administrator resets its cursor.
- The existing database/API names `gmailMessageId`, `lastHistoryId` and the CRM provider label `gmail` are retained for compatibility. IMAP IDs are namespaced `imap:<uid-validity>:<uid>`; RFC Message-ID/References provide threading.
- Bcc is sent through the SMTP envelope and stripped from MIME headers. TLS certificate checks remain enabled. Mail credentials are scoped to the mailbox's organization.

## Limits

The adapter does not import old mail, copy sent messages to the remote Sent folder, synchronize read/delete state, or add attachment support to the existing reply pipeline. SMTP-sent messages are recorded in AgentSDR. Partial recipient acceptance is treated as an accepted send to avoid resending to recipients who already received it, matching the existing adapter's one-result interface. A test email is a real send; use only an address you control.
