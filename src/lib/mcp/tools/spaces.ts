import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { db } from "@/lib/db";
import { auth } from "@/lib/auth/server";
import { can } from "@/lib/auth/context";
import { roles, type OrgRole } from "@/lib/auth/permissions";
import { inviteMember, InvitationError, listPendingInvitations } from "@/lib/auth/invitations.server";
import { members, organizations, users } from "@/lib/auth/schema";
import { mayCreateOrganization } from "@/lib/auth/signup";
import type { ApiScope } from "@/lib/publicApi/scopes";
import { appBaseUrl } from "../oauth";
import { dropUnscopedTools, runTool as run, ToolError } from "../toolkit";

/**
 * Workspaces and the people in them, as MCP tools.
 *
 * A workspace is what the app calls an organization: a tenant with its own
 * leads, campaigns, accounts and members. Creating one is a person's act, not
 * an organization's — so these tools refuse an API-key caller, and the
 * instance's signup mode still decides who may create one
 * (src/lib/auth/signup.ts, mayCreateOrganization).
 *
 * Everyone they create is recorded under the person whose connection ran them.
 */

const ROLE_KEYS = Object.keys(roles) as [OrgRole, ...OrgRole[]];

export const SPACES_TOOL_SCOPES = {
  spaces_list: "spaces:manage",
  spaces_create: "spaces:manage",
  members_invite: "members:add",
} as const satisfies Record<string, ApiScope>;

export function registerSpacesTools(server: McpServer, granted: readonly ApiScope[]) {
  dropUnscopedTools(registerAllSpacesTools(server), SPACES_TOOL_SCOPES, granted);
}

/** The workspace's slug: lower-case, dashes, no accents or punctuation. */
function slugify(value: string): string {
  const slug = value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "workspace";
}

async function uniqueSlug(name: string): Promise<string> {
  const base = slugify(name);
  const taken = new Set(
    (await db.select({ slug: organizations.slug }).from(organizations)).map((row) => row.slug),
  );
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function registerAllSpacesTools(server: McpServer) {
  const baseUrl = appBaseUrl();
  const tools: Record<string, { remove: () => void }> = {};

  tools["spaces_list"] = server.registerTool(
    "spaces_list",
    {
      title: "List my workspaces",
      description:
        "The workspaces (the app's organizations) the connected person belongs to, with their role in each. This connection works in one of them — the one picked when it was connected; the others are listed so the user can tell you which to use, and switching means connecting again from that workspace.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_input, ctx) =>
      run(ctx, "spaces:manage", async (caller) => {
        if (!caller.userId) throw new ToolError("An API key acts for one workspace and belongs to no person. Connect with an account (OAuth) to list workspaces.");
        const rows = await db
          .select({ id: organizations.id, name: organizations.name, slug: organizations.slug, role: members.role, createdAt: organizations.createdAt })
          .from(members)
          .innerJoin(organizations, eq(organizations.id, members.organizationId))
          .where(eq(members.userId, caller.userId))
          .orderBy(asc(members.createdAt));
        return {
          currentWorkspaceId: caller.organizationId,
          workspaces: rows.map((row) => ({
            id: row.id,
            name: row.name,
            slug: row.slug,
            role: row.role,
            current: row.id === caller.organizationId,
            createdAt: row.createdAt?.toISOString() ?? null,
            url: `${baseUrl}/analytics`,
          })),
        };
      }),
  );

  tools["spaces_create"] = server.registerTool(
    "spaces_create",
    {
      title: "Create a workspace",
      description: [
        "Create a new workspace (organization) on this Rahan instance, with the connected person as its owner. It starts empty: no leads, campaigns, accounts or members.",
        "Creating a workspace is a person's act: it needs an OAuth connection, not an API key. On an invite-only instance only the first workspace's owners and admins may create one — the tool says so when they may not.",
        "This connection keeps working in its current workspace; the new one is reachable by switching to it in the app.",
      ].join("\n\n"),
      inputSchema: z.object({
        name: z.string().trim().min(2).max(80).describe("The workspace's name, e.g. \"Acme France\"."),
        slug: z
          .string()
          .trim()
          .max(48)
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be lower-case letters, digits and single dashes")
          .optional()
          .describe("Its URL name; derived from the name when omitted."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input, ctx) =>
      run(ctx, "spaces:manage", async (caller) => {
        if (!caller.userId) throw new ToolError("An API key acts for one workspace and belongs to no person. Connect with an account (OAuth) to create a workspace.");
        if (!(await mayCreateOrganization(caller.userId))) {
          throw new ToolError(
            "People in this instance may not create workspaces: signup is invite-only and only the first workspace's owners and admins can add one. Ask an owner or admin, or open the instance's signup (AUTH_SIGNUP=open).",
          );
        }
        const slug = input.slug ?? (await uniqueSlug(input.name));
        let created: { id: string; name: string; slug: string };
        try {
          created = await auth.api.createOrganization({
            body: { name: input.name, slug, userId: caller.userId },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/slug|already exists/i.test(message)) throw new ToolError(`The slug "${slug}" is taken. Try another one.`);
          if (/not allowed|forbidden/i.test(message)) throw new ToolError("This instance does not allow creating a workspace from here.");
          throw error;
        }
        return {
          workspaceId: created.id,
          name: created.name,
          slug: created.slug,
          role: "owner",
          url: `${baseUrl}/analytics`,
          next: "Invite people with members_invite, then connect the workspace's accounts and campaigns from the app.",
        };
      }),
  );

  tools["members_invite"] = server.registerTool(
    "members_invite",
    {
      title: "Invite someone to the workspace",
      description: [
        "Invite someone by email to join this workspace. They get an email with a link to accept (it expires in 7 days) and, on an invite-only instance, that same invitation is what lets them create an account.",
        "Needs the owner, admin or member role's invitation permission — an admin or owner in practice. `member` can work the CRM; `admin` also manages settings, accounts and people; `owner` can also delete the workspace.",
        "Inviting again replaces the pending invitation instead of stacking a second one.",
      ].join("\n\n"),
      inputSchema: z.object({
        email: z.string().trim().email().describe("The person's email address."),
        role: z.enum(ROLE_KEYS).default("member").describe("What they can do once they join."),
        includePending: z.boolean().default(false).describe("Also return who is already invited and has not accepted yet."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input, ctx) =>
      run(ctx, "members:add", async (caller) => {
        if (!caller.userId) throw new ToolError("An API key acts for the workspace, not a person, so it cannot invite anyone. Connect with an account (OAuth) instead.");
        const [membership] = await db
          .select({ role: members.role, name: users.name, email: users.email })
          .from(members)
          .innerJoin(users, eq(users.id, members.userId))
          .where(and(eq(members.organizationId, caller.organizationId), eq(members.userId, caller.userId)))
          .limit(1);
        if (!membership) throw new ToolError("Your account is no longer a member of this workspace.");
        const heldRoles = membership.role
          .split(",")
          .map((role) => role.trim())
          .filter((role): role is OrgRole => role in roles);
        if (!can({ roles: heldRoles }, { invitation: ["create"] })) {
          throw new ToolError("Your role in this workspace cannot invite people: ask an admin or the owner.");
        }
        let result: Awaited<ReturnType<typeof inviteMember>>;
        try {
          result = await inviteMember({
            organizationId: caller.organizationId,
            inviter: { id: caller.userId, name: membership.name || membership.email, email: membership.email },
            email: input.email,
            role: input.role,
          });
        } catch (error) {
          if (error instanceof InvitationError) throw new ToolError(error.message);
          throw error;
        }
        return {
          invitationId: result.invitationId,
          email: result.email,
          role: result.role,
          expiresAt: result.expiresAt.toISOString(),
          emailSent: result.emailSent,
          membersUrl: `${baseUrl}/settings/members`,
          ...(input.includePending
            ? {
                pending: (await listPendingInvitations(caller.organizationId)).map((row) => ({
                  email: row.email,
                  role: row.role,
                  expiresAt: row.expiresAt?.toISOString() ?? null,
                })),
              }
            : {}),
        };
      }),
  );

  return tools;
}
