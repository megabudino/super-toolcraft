import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { db, schema } from "@/db/client";
import { adminFromGroups, groupsFromClaims, profileFromClaims } from "@/lib/auth/oidc";
import { verifyPassword } from "@/lib/auth/password";
import { acceptInviteWithSso, signInWithSso } from "@/lib/auth/sso-accounts";
import { createInvite } from "@/lib/invites";

const ISSUER = "https://id.example.com";

async function createUser(email: string) {
  const id = crypto.randomUUID();
  await db.insert(schema.users).values({ id, email, name: email, passwordHash: "" });
  return id;
}

describe("SSO profile", () => {
  it("requires a verified email", () => {
    expect(profileFromClaims(ISSUER, { sub: "1", email: "a@example.com" })).toBeNull();
    expect(profileFromClaims(ISSUER, { sub: "1", email: "A@Example.com ", email_verified: true })).toMatchObject({ email: "a@example.com", name: "a" });
  });
});

describe("SSO admin groups", () => {
  const config = { adminGroups: ["staff"] };

  it("reads arrays, Keycloak paths and Zitadel role objects", () => {
    expect(groupsFromClaims({ groups: ["Staff", "/team/dev"] }, "groups")).toEqual(["staff", "team/dev"]);
    expect(groupsFromClaims({ roles: { staff: { "123": "org" } } }, "roles")).toEqual(["staff"]);
    expect(adminFromGroups(config, groupsFromClaims({ groups: ["/staff"] }, "groups"))).toBe(true);
    expect(adminFromGroups(config, [])).toBe(false);
  });

  it("leaves the role alone without the claim or without group sync", () => {
    expect(adminFromGroups(config, groupsFromClaims({}, "groups"))).toBeNull();
    expect(adminFromGroups({ adminGroups: [] }, ["staff"])).toBeNull();
  });

  it("creates an admin account for group members only", async () => {
    const staff = await signInWithSso({ issuer: ISSUER, subject: "staff-1", email: "staff@example.com", name: "Staff", isAdmin: true });
    expect(staff.ok).toBe(true);
    const [user] = await db.select().from(schema.users).where(eq(schema.users.email, "staff@example.com"));
    expect(user).toMatchObject({ isAdmin: true, passwordHash: "" });
    expect(await signInWithSso({ issuer: ISSUER, subject: "member-1", email: "member@example.com", name: "M", isAdmin: false })).toEqual({ ok: false, error: "no_account" });
  });

  it("syncs the admin role both ways, and keeps disabled accounts out", async () => {
    const userId = await createUser("sync@example.com");
    const profile = { issuer: ISSUER, subject: "sync-1", email: "sync@example.com", name: "S" };
    const isAdmin = async () => (await db.select().from(schema.users).where(eq(schema.users.id, userId)))[0].isAdmin;

    await signInWithSso({ ...profile, isAdmin: true });
    expect(await isAdmin()).toBe(true);
    await signInWithSso({ ...profile, isAdmin: null });
    expect(await isAdmin()).toBe(true);
    await signInWithSso({ ...profile, isAdmin: false });
    expect(await isAdmin()).toBe(false);

    await db.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, userId));
    expect(await signInWithSso({ ...profile, isAdmin: true })).toEqual({ ok: false, error: "disabled" });
    expect(await isAdmin()).toBe(false);
  });
});

describe("SSO sign-in", () => {
  it("never creates accounts", async () => {
    const result = await signInWithSso({ issuer: ISSUER, subject: "nobody", email: "nobody@example.com", name: "Nobody" });
    expect(result).toEqual({ ok: false, error: "no_account" });
  });

  it("links by email first, then by subject even after the email changes", async () => {
    const userId = await createUser("linked@example.com");
    expect(await signInWithSso({ issuer: ISSUER, subject: "sub-1", email: "linked@example.com", name: "L" })).toEqual({ ok: true, userId });
    expect(await signInWithSso({ issuer: ISSUER, subject: "sub-1", email: "renamed@example.com", name: "L" })).toEqual({ ok: true, userId });
  });

  it("refuses disabled accounts", async () => {
    const userId = await createUser("disabled@example.com");
    await db.update(schema.users).set({ disabledAt: new Date() }).where(eq(schema.users.id, userId));
    expect(await signInWithSso({ issuer: ISSUER, subject: "sub-2", email: "disabled@example.com", name: "D" })).toEqual({ ok: false, error: "disabled" });
  });
});

describe("SSO invites", () => {
  it("creates a passwordless account and joins the workspace", async () => {
    const workspaceId = crypto.randomUUID();
    await db.insert(schema.workspaces).values({ id: workspaceId, slug: "sso-team", name: "SSO Team" });
    const token = await createInvite({ workspaceId, email: null, isAdmin: false, createdBy: await createUser("inviter@example.com") });

    const result = await acceptInviteWithSso({ issuer: ISSUER, subject: "new-sub", email: "new@example.com", name: "New Person" }, token);
    expect(result).toMatchObject({ ok: true, destination: "/w/sso-team" });
    const [user] = await db.select().from(schema.users).where(eq(schema.users.email, "new@example.com"));
    expect(user.name).toBe("New Person");
    expect(await verifyPassword("", user.passwordHash)).toBe(false);
    const members = await db.select().from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, user.id));
    expect(members).toHaveLength(1);
    // Single use.
    expect(await acceptInviteWithSso({ issuer: ISSUER, subject: "other", email: "other@example.com", name: "O" }, token)).toEqual({ ok: false, error: "invite_invalid" });
  });

  it("enforces the invite email", async () => {
    const token = await createInvite({ workspaceId: null, email: "target@example.com", isAdmin: false, createdBy: await createUser("inviter2@example.com") });
    expect(await acceptInviteWithSso({ issuer: ISSUER, subject: "x", email: "else@example.com", name: "E" }, token)).toEqual({ ok: false, error: "invite_email" });
  });
});
