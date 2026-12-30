"use client";

import { useId, useState } from "react";
import { RiUserAddLine } from "@remixicon/react";
import * as Button from "@/components/alignui/button";
import * as Input from "@/components/alignui/input";
import * as Modal from "@/components/alignui/modal";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type FieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: string;
  required?: boolean;
  autoFocus?: boolean;
};

function Field({ label, value, onChange, placeholder, type = "text", required, autoFocus }: FieldProps) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-label-sm text-text-strong-950">
        {label}
        {required && <span className="ml-0.5 text-error-base" aria-hidden="true">*</span>}
      </label>
      <Input.Root size="small">
        <Input.Wrapper>
          <Input.Input
            id={id}
            type={type}
            value={value}
            required={required}
            autoFocus={autoFocus}
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
          />
        </Input.Wrapper>
      </Input.Root>
    </div>
  );
}

/** Creates a canonical Person (and its company) from the Leads screen. */
export function NewLeadModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [title, setTitle] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [companyDomain, setCompanyDomain] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedLinkedin = linkedinUrl.trim();
    if (!trimmedEmail && !trimmedLinkedin) {
      setError("Enter an email address or a LinkedIn profile URL.");
      return;
    }
    if (trimmedEmail && !EMAIL.test(trimmedEmail)) {
      setError("That email address does not look valid.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/leads/people", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName,
          lastName,
          email: trimmedEmail || undefined,
          linkedinUrl: trimmedLinkedin || undefined,
          title,
          companyName,
          companyDomain,
          phone,
        }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Could not create this lead");
      onCreated();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create this lead");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Modal.Content size="max-w-xl">
        <Modal.Header icon={RiUserAddLine}>
          <Modal.Title>New lead</Modal.Title>
          <Modal.Description>Adds a person to your leads. An email address or a LinkedIn URL identifies them.</Modal.Description>
        </Modal.Header>
        <form onSubmit={submit}>
          <Modal.Body>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="First name" value={firstName} onChange={setFirstName} placeholder="Oswald" autoFocus />
              <Field label="Last name" value={lastName} onChange={setLastName} placeholder="Bernard" />
              <Field label="Email" value={email} onChange={setEmail} type="email" placeholder="name@company.com" />
              <Field label="LinkedIn URL" value={linkedinUrl} onChange={setLinkedinUrl} placeholder="linkedin.com/in/…" />
              <Field label="Job title" value={title} onChange={setTitle} placeholder="Head of Sales" />
              <Field label="Phone" value={phone} onChange={setPhone} type="tel" placeholder="+33 6 12 34 56 78" />
              <Field label="Company" value={companyName} onChange={setCompanyName} placeholder="Marki Diags" />
              <Field label="Company domain" value={companyDomain} onChange={setCompanyDomain} placeholder="markidiags.com" />
            </div>
            {error && <p role="alert" className="mt-4 text-paragraph-sm text-error-base">{error}</p>}
          </Modal.Body>
          <Modal.Footer>
            <Button.Root variant="neutral" mode="stroke" size="small" type="button" onClick={onClose}>Cancel</Button.Root>
            <Button.Root variant="primary" mode="filled" size="small" type="submit" disabled={submitting}>
              {submitting ? "Creating…" : "Create lead"}
            </Button.Root>
          </Modal.Footer>
        </form>
      </Modal.Content>
    </Modal.Root>
  );
}
