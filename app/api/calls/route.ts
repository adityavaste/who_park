// app/api/calls/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/db';
import { callSessions, qrTags, users, vehicles, vehicleMembers } from '@/db/schema';
import { eq, and, gt, desc, or, isNull, sql } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { sendPushToOwner } from '@/lib/sendPush';
import { isPlanActive } from '@/lib/plans';
import { getRecipientUserIdsForVehicle } from '@/lib/vehicleRecipients';

// POST: Scanner initiates an anonymous WebRTC call (stores SDP Offer & sends background push)
export async function POST(req: NextRequest) {
  try {
    const { slug, offerSdp } = await req.json();

    if (!slug || !offerSdp) {
      return NextResponse.json({ error: 'Slug and offerSdp are required' }, { status: 400 });
    }

    const [record] = await db
      .select({
        tagId: qrTags.id,
        isEnabled: qrTags.isEnabled,
        vehicleId: vehicles.id,
        plateNumber: vehicles.plateNumber,
        ownerUserId: vehicles.userId,
        ownerPlan: users.plan,
        ownerPlanExpiresAt: users.planExpiresAt,
      })
      .from(qrTags)
      .innerJoin(vehicles, eq(qrTags.vehicleId, vehicles.id))
      .innerJoin(users, eq(vehicles.userId, users.id))
      .where(eq(qrTags.publicSlug, slug))
      .limit(1);

    if (!record || !record.isEnabled) {
      return NextResponse.json(
        { error: 'Vehicle sticker is inactive or not found' },
        { status: 404 }
      );
    }

    // Pause anonymous calls if owner's 1-year subscription has expired
    if (!isPlanActive({ plan: record.ownerPlan, planExpiresAt: record.ownerPlanExpiresAt })) {
      return NextResponse.json(
        {
          error:
            'This vehicle’s WHO PARK subscription has expired. The owner needs to renew their plan to receive calls.',
          planExpired: true,
        },
        { status: 403 }
      );
    }

    const [createdCall] = await db
      .insert(callSessions)
      .values({
        tagId: record.tagId,
        status: 'RINGING',
        offerSdp: JSON.stringify(offerSdp),
      })
      .returning({ id: callSessions.id });

    // Wake up assigned driver's phone (and owner's phone if notifyOwnerToo is enabled)
    const recipientUserIds = await getRecipientUserIdsForVehicle(record.vehicleId);

    await Promise.all(
      recipientUserIds.map((uid) =>
        sendPushToOwner(uid, {
          title: `📞 INCOMING ANONYMOUS CALL (${record.plateNumber})`,
          body: 'Someone scanned your QR sticker and is calling you. Tap to answer now!',
          url: '/dashboard',
        })
      )
    );

    return NextResponse.json({ success: true, callId: createdCall.id });
  } catch (error: any) {
    console.error('Start call error:', error);
    return NextResponse.json({ error: error.message || 'Failed to start call' }, { status: 500 });
  }
}

// GET: Owner or assigned family driver dashboard checks for active RINGING calls (within last 60 seconds)
export async function GET() {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const [currentUser] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    const userEmail = currentUser?.email?.trim().toLowerCase() || '';
    const sixtySecondsAgo = new Date(Date.now() - 60 * 1000);

    const activeCalls = await db
      .select({
        id: callSessions.id,
        tagId: callSessions.tagId,
        status: callSessions.status,
        offerSdp: callSessions.offerSdp,
        createdAt: callSessions.createdAt,
        plateNumber: vehicles.plateNumber,
      })
      .from(callSessions)
      .innerJoin(qrTags, eq(callSessions.tagId, qrTags.id))
      .innerJoin(vehicles, eq(qrTags.vehicleId, vehicles.id))
      .leftJoin(vehicleMembers, eq(vehicles.id, vehicleMembers.vehicleId))
      .where(
        and(
          eq(callSessions.status, 'RINGING'),
          gt(callSessions.createdAt, sixtySecondsAgo),
          or(
            eq(vehicleMembers.memberUserId, session.userId),
            ...(userEmail ? [sql`LOWER(${vehicleMembers.memberEmail}) = ${userEmail}`] : []),
            and(
              eq(vehicles.userId, session.userId),
              or(isNull(vehicleMembers.id), eq(vehicleMembers.notifyOwnerToo, true))
            )
          )
        )
      )
      .orderBy(desc(callSessions.createdAt))
      .limit(1);

    return NextResponse.json(
      { success: true, incomingCall: activeCalls[0] || null },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
        },
      }
    );
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}