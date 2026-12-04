// lib/vehicleRecipients.ts
import { db } from '@/db';
import { vehicles, vehicleMembers, users } from '@/db/schema';
import { eq, sql } from 'drizzle-orm';

export async function getRecipientUserIdsForVehicle(vehicleId: string): Promise<string[]> {
  const [vehicle] = await db
    .select({ ownerId: vehicles.userId })
    .from(vehicles)
    .where(eq(vehicles.id, vehicleId))
    .limit(1);

  if (!vehicle) return [];

  const members = await db
    .select()
    .from(vehicleMembers)
    .where(eq(vehicleMembers.vehicleId, vehicleId));

  // Unshared sticker -> notify only root owner
  if (members.length === 0) {
    return [vehicle.ownerId];
  }

  const recipientIds = new Set<string>();

  for (const m of members) {
    if (m.notifyOwnerToo) {
      recipientIds.add(vehicle.ownerId);
    }

    if (m.memberUserId) {
      recipientIds.add(m.memberUserId);
    } else {
      const normalizedEmail = m.memberEmail.trim().toLowerCase();
      const [memberUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(sql`LOWER(${users.email}) = ${normalizedEmail}`)
        .limit(1);

      if (memberUser?.id) {
        recipientIds.add(memberUser.id);
        await db
          .update(vehicleMembers)
          .set({ memberUserId: memberUser.id })
          .where(eq(vehicleMembers.id, m.id));
      }
    }
  }

  // Fallback to owner if the assigned family member hasn't logged in yet
  if (recipientIds.size === 0) {
    recipientIds.add(vehicle.ownerId);
  }

  return Array.from(recipientIds);
}