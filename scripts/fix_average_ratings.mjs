// One-time fix: driver profiles used to default to averageRating = 5.00 even
// with no ratings. Recompute every driver's average from the Rating table;
// drivers with no ratings get 0 (shown as "New" in the app).
// Run from the backend folder:  node scripts/fix_average_ratings.mjs
import { prisma } from '../src/config/db.js';

const drivers = await prisma.driverProfile.findMany({ select: { id: true, userId: true } });
const grouped = await prisma.rating.groupBy({
  by: ['toUserId'],
  where: { toUserId: { in: drivers.map((d) => d.userId) } },
  _avg: { rating: true },
});
const avgByUser = new Map(grouped.map((g) => [g.toUserId, g._avg.rating]));

let updated = 0;
for (const d of drivers) {
  const avg = avgByUser.get(d.userId);
  await prisma.driverProfile.update({
    where: { id: d.id },
    data: { averageRating: avg != null ? Number(avg.toFixed(2)) : 0 },
  });
  updated++;
}
console.log(`Recomputed averageRating for ${updated} driver profiles.`);
await prisma.$disconnect();
