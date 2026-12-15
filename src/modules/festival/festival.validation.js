import { z } from 'zod';

const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
function luminance(hex) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
}

export const festivalUpdate = {
  body: z.object({
    enabled: z.boolean(),
    motif: z.enum(['christmas', 'diwali', 'holi', 'newYear', 'custom']),
    greeting: z.string().trim().min(1).max(60),
    accent: hex.refine(v => luminance(v) >= 0.4, 'Use a lighter highlight'),
    brand: hex.refine(v => luminance(v) <= 0.18, 'Use a darker brand colour'),
    secondary: hex.refine(v => luminance(v) <= 0.18, 'Use a darker secondary colour'),
    startsAt: z.string().datetime().nullable(),
    endsAt: z.string().datetime().nullable(),
  }).strict().refine(v => !v.startsAt || !v.endsAt || Date.parse(v.endsAt) > Date.parse(v.startsAt),
    'End must follow start'),
};
