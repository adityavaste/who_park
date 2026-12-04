// app/api/vehicles/[vehicleId]/share/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/db';
import { vehicles, vehicleMembers, users } from '@/db/schema';
import { and, eq, sql } from 'drizzle-orm';
import { getSession } from '@/lib/auth';

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ vehicleId: string }> }
) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { vehicleId } = await context.params;
    const { memberEmail, notifyOwnerToo = false } = await req.json();

    const normalizedEmail = String(memberEmail || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return NextResponse.json(
        { error: 'Please enter a valid Google email address.' },
        { status: 400 }
      );
    }

    // Verify caller owns this vehicle
    const [vehicle] = await db
      .select()
      .from(vehicles)
      .where(and(eq(vehicles.id, vehicleId), eq(vehicles.userId, session.userId)))
      .limit(1);

    if (!vehicle) {
      return NextResponse.json(
        { error: 'Vehicle not found or you are not the owner.' },
        { status: 404 }
      );
    }

    // Check if the family member already logged in with this Google email
    const [existingUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`LOWER(${users.email}) = ${normalizedEmail}`)
      .limit(1);

    // Replace existing share for this sticker (1 primary driver per sticker)
    await db
      .delete(vehicleMembers)
      .where(eq(vehicleMembers.vehicleId, vehicleId));

    const [created] = await db
      .insert(vehicleMembers)
      .values({
        vehicleId,
        memberEmail: normalizedEmail,
        memberUserId: existingUser?.id || null,
        notifyOwnerToo: Boolean(notifyOwnerToo),
      })
      .returning();

    return NextResponse.json({ success: true, share: created });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to assign email to sticker' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  context: { params: Promise<{ vehicleId: string }> }
) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { vehicleId } = await context.params;

    const [vehicle] = await db
      .select()
      .from(vehicles)
      .where(and(eq(vehicles.id, vehicleId), eq(vehicles.userId, session.userId)))
      .limit(1);

    if (!vehicle) {
      return NextResponse.json({ error: 'Not authorized' }, { status: 403 });
    }

    await db
      .delete(vehicleMembers)
      .where(eq(vehicleMembers.vehicleId, vehicleId));

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Failed to remove shared access' },
      { status: 500 }
    );
  }
}