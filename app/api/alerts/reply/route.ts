// app/api/alerts/reply/route.ts
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/db';
import { alertLogs, qrTags, vehicles, vehicleMembers, users } from '@/db/schema';
import { eq, and, or, sql } from 'drizzle-orm';
import { getSession } from '@/lib/auth';

export async function POST(req: NextRequest) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { alertId, replyMessage } = await req.json();
    if (!alertId || !replyMessage) {
      return NextResponse.json(
        { error: 'Alert ID and reply message are required.' },
        { status: 400 }
      );
    }

    const [currentUser] = await db
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    const userEmail = currentUser?.email?.trim().toLowerCase() || '';

    // Allow either the root vehicle owner OR the assigned family driver (by userId or Google email) to reply
    const authorizedAlert = await db
      .select({ id: alertLogs.id })
      .from(alertLogs)
      .innerJoin(qrTags, eq(alertLogs.tagId, qrTags.id))
      .innerJoin(vehicles, eq(qrTags.vehicleId, vehicles.id))
      .leftJoin(vehicleMembers, eq(vehicles.id, vehicleMembers.vehicleId))
      .where(
        and(
          eq(alertLogs.id, alertId),
          or(
            eq(vehicles.userId, session.userId),
            eq(vehicleMembers.memberUserId, session.userId),
            ...(userEmail ? [sql`LOWER(${vehicleMembers.memberEmail}) = ${userEmail}`] : [])
          )
        )
      )
      .limit(1);

    if (!authorizedAlert.length) {
      return NextResponse.json({ error: 'Alert not found.' }, { status: 404 });
    }

    await db
      .update(alertLogs)
      .set({
        ownerReply: replyMessage,
        status: 'REPLIED',
      })
      .where(eq(alertLogs.id, alertId));

    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}