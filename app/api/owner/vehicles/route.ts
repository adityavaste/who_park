// app/api/owner/vehicles/route.ts
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { db } from '@/db';
import { vehicles, qrTags, alertLogs, users, vehicleMembers } from '@/db/schema';
import { eq, desc, inArray, and, gte, or, sql } from 'drizzle-orm';
import { getSession } from '@/lib/auth';
import { getAllowedVehicleLimit, isPlanActive } from '@/lib/plans';

export async function GET() {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, session.userId))
      .limit(1);

    const userEmail = user?.email?.trim().toLowerCase() || '';

    // Auto-link any pending sticker assigned to this Google email ID
    if (userEmail) {
      await db
        .update(vehicleMembers)
        .set({ memberUserId: session.userId })
        .where(sql`LOWER(${vehicleMembers.memberEmail}) = ${userEmail}`);
    }

    const rows = await db
      .select({
        id: vehicles.id,
        ownerId: vehicles.userId,
        plateNumber: vehicles.plateNumber,
        makeModel: vehicles.makeModel,
        emergencyContact: vehicles.emergencyContact,
        tagSlug: qrTags.publicSlug,
        tagId: qrTags.id,
        sharedWithEmail: vehicleMembers.memberEmail,
        notifyOwnerToo: vehicleMembers.notifyOwnerToo,
      })
      .from(vehicles)
      .leftJoin(qrTags, eq(vehicles.id, qrTags.vehicleId))
      .leftJoin(vehicleMembers, eq(vehicles.id, vehicleMembers.vehicleId))
      .where(
        or(
          eq(vehicles.userId, session.userId),
          eq(vehicleMembers.memberUserId, session.userId),
          ...(userEmail ? [sql`LOWER(${vehicleMembers.memberEmail}) = ${userEmail}`] : [])
        )
      );

    // Deduplicate vehicles and attach ownership / sharing metadata
    const vehicleMap = new Map<string, any>();
    for (const r of rows) {
      if (!vehicleMap.has(r.id)) {
        vehicleMap.set(r.id, {
          id: r.id,
          plateNumber: r.plateNumber,
          makeModel: r.makeModel,
          emergencyContact: r.emergencyContact,
          tagSlug: r.tagSlug,
          tagId: r.tagId,
          isOwner: r.ownerId === session.userId,
          sharedWithEmail: r.sharedWithEmail || null,
          notifyOwnerToo: r.notifyOwnerToo ?? false,
        });
      }
    }

    const userVehicles = Array.from(vehicleMap.values());
    const ownedCount = userVehicles.filter((v) => v.isOwner).length;

    const tagIds = userVehicles
      .map((v) => v.tagId)
      .filter((id): id is string => Boolean(id));

    let alerts: any[] = [];

    if (tagIds.length > 0) {
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

      alerts = await db
        .select({
          id: alertLogs.id,
          tagId: alertLogs.tagId,
          alertType: alertLogs.alertType,
          status: alertLogs.status,
          ownerReply: alertLogs.ownerReply,
          createdAt: alertLogs.createdAt,
          plateNumber: vehicles.plateNumber,
        })
        .from(alertLogs)
        .innerJoin(qrTags, eq(alertLogs.tagId, qrTags.id))
        .innerJoin(vehicles, eq(qrTags.vehicleId, vehicles.id))
        .where(
          and(
            inArray(alertLogs.tagId, tagIds),
            gte(alertLogs.createdAt, twentyFourHoursAgo)
          )
        )
        .orderBy(desc(alertLogs.createdAt))
        .limit(20);
    }

    const activePlan = isPlanActive(user || {});
    const maxVehicles = getAllowedVehicleLimit(user || {});

    const response = NextResponse.json({
      success: true,
      user: {
        phone: session.phone,
        email: user?.email || null,
        fullName: user?.fullName || null,
        plan: user?.plan || 'NONE',
        planExpiresAt: user?.planExpiresAt || null,
        isPlanActive: activePlan,
        maxVehicles,
        ownedVehiclesCount: ownedCount,
      },
      vehicles: userVehicles,
      alerts,
    });

    // Sliding 400-day cookie renewal
    const cookieStore = await cookies();
    const existingToken = cookieStore.get('whopark_session')?.value;
    if (existingToken) {
      const FOUR_HUNDRED_DAYS = 400 * 24 * 60 * 60;
      response.cookies.set('whopark_session', existingToken, {
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        path: '/',
        maxAge: FOUR_HUNDRED_DAYS,
      });
    }

    return response;
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}