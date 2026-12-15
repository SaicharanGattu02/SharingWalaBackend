import { z } from 'zod';

const kind = z.enum(['bike', 'car']);
export const markerQuery = { query: z.object({ kind }) };

function validPng(value) {
  if (value.length > 350000) return false;
  const png = Buffer.from(value, 'base64');
  if (png.length < 45 || png.length > 256 * 1024 || png.toString('base64') !== value) return false;
  if (png.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') return false;
  const size = png.readUInt32BE(16);
  return size >= 64 && size <= 512 && size === png.readUInt32BE(20)
    && png.subarray(-12).toString('hex') === '0000000049454e44ae426082';
}

export const markerUpdate = {
  body: z.object({
    kind,
    png: z.string().refine(validPng, 'Use a square 64-512 px PNG up to 256 KB').nullable(),
  }).strict(),
};
