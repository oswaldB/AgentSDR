import { NextRequest, NextResponse } from "next/server";
import { getMailbox, retestMailbox, updateMailboxPassword, deleteMailbox } from "@/lib/outreach/mailboxes";
import { withOrgContext, authContextErrorResponse } from "@/lib/auth/context";

// GET /api/outreach/mailboxes/[id]
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await withOrgContext(_req, async () => {
      const { id } = await params;
      const mailbox = await getMailbox(id);
      if (!mailbox) return NextResponse.json({ error: "not found" }, { status: 404 });
      return NextResponse.json({ mailbox });
    });
  } catch (error) {
    const response = authContextErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

// POST /api/outreach/mailboxes/[id] — re-test, or replace the password and re-test.
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await withOrgContext(_req, async () => {
      const { id } = await params;
      const raw = await _req.text();
      let body: { password?: string } = {};
      if (raw.trim()) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("invalid JSON body");
          body = parsed as { password?: string };
        } catch { return NextResponse.json({ error: "invalid JSON body" }, { status: 400 }); }
      }
      const result = typeof body.password === "string"
        ? await updateMailboxPassword(id, body.password)
        : await retestMailbox(id);
      if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: 422 });
      return NextResponse.json(result);
    });
  } catch (error) {
    const response = authContextErrorResponse(error);
    if (response) return response;
    throw error;
  }
}

// DELETE /api/outreach/mailboxes/[id]
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await withOrgContext(_req, async () => {
      const { id } = await params;
      try {
        const deleted = await deleteMailbox(id);
        if (!deleted) return NextResponse.json({ error: "Mailbox not found" }, { status: 404 });
        return NextResponse.json({ ok: true });
      } catch {
        return NextResponse.json({ error: "Mailbox could not be removed safely. Refresh the page and try again." }, { status: 409 });
      }
    });
  } catch (error) {
    const response = authContextErrorResponse(error);
    if (response) return response;
    throw error;
  }
}
