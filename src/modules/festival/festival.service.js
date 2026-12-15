import { prisma } from '../../config/db.js';

const defaults = {
  enabled: false, motif: 'christmas', greeting: 'Merry Christmas!',
  accent: '#FFD278', brand: '#095641', secondary: '#A71D37',
  startsAt: null, endsAt: null,
};

export async function getFestival() {
  const row = await prisma.festivalTheme.findUnique({ where: { id: 1 } });
  return row?.config ?? defaults;
}

export async function saveFestival(config) {
  const row = await prisma.festivalTheme.upsert({
    where: { id: 1 }, create: { id: 1, config }, update: { config },
  });
  return row.config;
}
