import { and, eq } from "drizzle-orm";

import { db, schema } from "@/db/client";
import { findValidInvite, redeemInvite } from "@/lib/invites";

import type { SsoProfile } from "./oidc";
import { findUserByEmail } from "./users";

export type SsoSignInResult =
  | { ok: true; userId: string; destination?: string }
  | { ok: false; error: "no_account" | "disabled" | "invite_invalid" | "invite_email" };

async function linkIdentity(profile: SsoProfile, userId: string): Promise<void> {
  await db
    .insert(schema.userIdentities)
    .values({ issuer: profile.issuer, subject: profile.subject, userId, email: profile.email, lastLoginAt: new Date() })
    .onConflictDoUpdate({
      target: [schema.userIdentities.issuer, schema.userIdentities.subject],
      set: { email: profile.email, lastLoginAt: new Date() },
    });
}

/**
 * Finds the account for an SSO login: first by provider subject, then by verified email
 * (linking the identity on first use). Never creates accounts.
 */
export async function signInWithSso(profile: SsoProfile): Promise<SsoSignInResult> {
  const [linked] = await db
    .select({ user: schema.users })
    .from(schema.userIdentities)
    .innerJoin(schema.users, eq(schema.users.id, schema.userIdentities.userId))
    .where(and(eq(schema.userIdentities.issuer, profile.issuer), eq(schema.userIdentities.subject, profile.subject)))
    .limit(1);
  const user = linked?.user ?? (await findUserByEmail(profile.email));
  if (!user) return { ok: false, error: "no_account" };
  if (user.disabledAt) return { ok: false, error: "disabled" };
  await linkIdentity(profile, user.id);
  return { ok: true, userId: user.id };
}

/** Redeems an invite with an SSO identity: joins with the matching account or creates one without a password. */
export async function acceptInviteWithSso(profile: SsoProfile, inviteToken: string): Promise<SsoSignInResult> {
  const found = await findValidInvite(inviteToken);
  if (!found) return { ok: false, error: "invite_invalid" };
  if (found.invite.email && found.invite.email !== profile.email) return { ok: false, error: "invite_email" };

  const [linked] = await db
    .select({ userId: schema.userIdentities.userId })
    .from(schema.userIdentities)
    .where(and(eq(schema.userIdentities.issuer, profile.issuer), eq(schema.userIdentities.subject, profile.subject)))
    .limit(1);
  const existing = linked
    ? (await db.select().from(schema.users).where(eq(schema.users.id, linked.userId)).limit(1))[0]
    : await findUserByEmail(profile.email);
  if (existing?.disabledAt) return { ok: false, error: "disabled" };

  const userId = existing?.id ?? crypto.randomUUID();
  const newUser = existing ? undefined : { email: profile.email, name: profile.name, passwordHash: "" };
  if (!(await redeemInvite(found.invite.id, userId, newUser))) return { ok: false, error: "invite_invalid" };
  await linkIdentity(profile, userId);
  return { ok: true, userId, destination: found.workspace ? `/w/${found.workspace.slug}` : "/" };
}
