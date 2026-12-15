import { prisma } from '../../config/db.js';

export async function getMarker(kind) {
  const row = await prisma.vehicleMarker.findUnique({ where: { kind } });
  return { kind, png: row ? Buffer.from(row.png).toString('base64') : null };
}

export async function setMarker({ kind, png }) {
  if (png === null) {
    await prisma.vehicleMarker.deleteMany({ where: { kind } });
    return;
  }
  const bytes = Buffer.from(png, 'base64');
  await prisma.vehicleMarker.upsert({
    where: { kind }, create: { kind, png: bytes }, update: { png: bytes },
  });
}
