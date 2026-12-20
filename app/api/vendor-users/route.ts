/**
 * [GET /api/vendor-users] — list team members (Vector team).
 * [POST /api/vendor-users] — invite a team member by name + email. Admin-only.
 *
 * Used by the Owner picker on tasks and the Team section in /settings. Note
 * that POST does NOT create a Supabase auth account; the new member can sign
 * up later with the same email and `getOrCreateVendorUser` will link them.
 */

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { listVendorUsers, createVendorUser, getOrCreateVendorUser } from "@/lib/db";
import type { VendorRole } from "@/lib/types";

export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const users = await listVendorUsers();
  return NextResponse.json({ users });
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Admin-only — non-admins can't invite teammates.
  const me = await getOrCreateVendorUser({
    authUserId: user.id,
    email: user.email,
    name: user.user_metadata?.full_name ?? user.email,
  });
  if (me.role !== "admin") {
    return NextResponse.json(
      { error: "Only admins can invite team members" },
      { status: 403 }
    );
  }

  let body: { name?: string; email?: unknown; role?: VendorRole } | null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { name, email, role } = body ?? {};
  if (!email || typeof email !== "string") {
    return NextResponse.json({ error: "email is required" }, { status: 400 });
  }
  // Length cap first, then a pattern with no overlapping repeats, so a long
  // crafted string can't make the check take seconds (ReDoS).
  if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    return NextResponse.json({ error: "invalid email" }, { status: 400 });
  }

  try {
    const created = await createVendorUser({ name, email, role });
    return NextResponse.json({ user: created }, { status: 201 });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      return NextResponse.json({ error: "A team member with that email already exists" }, { status: 409 });
    }
    console.error("[POST /api/vendor-users]", err);
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}
