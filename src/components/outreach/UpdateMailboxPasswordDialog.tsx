"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { RiKeyLine, RiLoader4Line } from "@remixicon/react";

import * as Button from "@/components/alignui/button";
import * as Input from "@/components/alignui/input";
import * as Modal from "@/components/alignui/modal";
import { Callout, Field } from "@/components/settings/SettingsKit";

type Stage = "form" | "testing" | "success" | "failed";

export default function UpdateMailboxPasswordDialog({
  mailboxId,
  emailAddress,
  onClose,
}: {
  mailboxId: string;
  emailAddress: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [stage, setStage] = useState<Stage>("form");
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setStage("testing");
    setError(null);
    try {
      const response = await fetch(`/api/outreach/mailboxes/${mailboxId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await response.json();
      if (!response.ok || data.ok === false) {
        setError(data.error ?? "The connection test failed");
        setStage("failed");
        return;
      }
      setStage("success");
      router.refresh();
    } catch {
      setError("Network error — please try again");
      setStage("failed");
    } finally {
      setPassword("");
    }
  }

  const testing = stage === "testing";
  return (
    <Modal.Root open onOpenChange={(open) => { if (!open && !testing) onClose(); }}>
      <Modal.Content size="max-w-lg" hideClose={testing} onEscapeKeyDown={(event) => testing && event.preventDefault()}>
        <Modal.Header icon={RiKeyLine}>
          <Modal.Title>Update mailbox password</Modal.Title>
          <Modal.Description>For {emailAddress}. AgentSDR stores it encrypted and never displays it again. The test authenticates SMTP and IMAP without sending email.</Modal.Description>
        </Modal.Header>

        {(stage === "form" || stage === "failed") && (
          <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
            <Modal.Body className="space-y-4">
              <Field label="Mailbox password" htmlFor="updated-mailbox-password" required description="Use the mailbox password, not the Infomaniak Manager password.">
                <Input.Root size="medium">
                  <Input.Wrapper>
                    <Input.Input
                      id="updated-mailbox-password"
                      type="password"
                      autoComplete="new-password"
                      required
                      autoFocus
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </Input.Wrapper>
                </Input.Root>
              </Field>
              {stage === "failed" && error && <Callout tone="error" title="The connection test failed">{error}</Callout>}
            </Modal.Body>
            <Modal.Footer>
              <Button.Root type="button" variant="neutral" mode="stroke" size="small" onClick={onClose}>Cancel</Button.Root>
              <Button.Root type="submit" variant="primary" mode="filled" size="small" disabled={!password}>
                {stage === "failed" ? "Try again" : "Save & test"}
              </Button.Root>
            </Modal.Footer>
          </form>
        )}

        {testing && (
          <Modal.Body>
            <div role="status" className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <RiLoader4Line className="size-6 animate-spin text-text-sub-600" aria-hidden="true" />
              <p className="text-paragraph-sm text-text-sub-600">Saving and testing the mailbox connection…</p>
            </div>
          </Modal.Body>
        )}

        {stage === "success" && (
          <>
            <Modal.Body>
              <p role="status" className="py-5 text-center text-paragraph-sm text-text-strong-950">Password saved encrypted and the mailbox connection is working.</p>
            </Modal.Body>
            <Modal.Footer>
              <Button.Root variant="primary" mode="filled" size="small" onClick={onClose}>Done</Button.Root>
            </Modal.Footer>
          </>
        )}
      </Modal.Content>
    </Modal.Root>
  );
}
