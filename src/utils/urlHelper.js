import os from 'os';
import { env } from '../config/env.js';

export const getNetworkIp = () => {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
};

export const getServerBaseUrl = (req = null) => {
  if (process.env.BASE_URL && process.env.BASE_URL.trim().length > 0) {
    const raw = process.env.BASE_URL.replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '');
    if (raw.includes('sharingwala.com') && raw.startsWith('http://')) {
      return raw.replace('http://', 'https://');
    }
    return raw;
  }
  if (req && typeof req.get === 'function') {
    const host = req.get('host');
    if (host) {
      const isDomain = !host.includes('localhost') && !host.includes('127.0.0.1') && !host.startsWith('192.168.') && !host.startsWith('10.') && !host.startsWith('172.');
      const protocol = isDomain || req.get('x-forwarded-proto') === 'https' ? 'https' : (req.protocol || 'http');
      return `${protocol}://${host}`;
    }
  }
  const ip = getNetworkIp();
  return `http://${ip}:${env.port}`;
};

export const toAbsoluteUrl = (url, req = null) => {
  if (!url || typeof url !== 'string') return '';
  const clean = url.trim();
  if (clean.length === 0) return '';

  // Already a full network URL
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    return clean;
  }

  // Relative uploaded asset (/uploads/... or uploads/...)
  if (clean.startsWith('/uploads/') || clean.startsWith('uploads/')) {
    const cleanPath = clean.startsWith('/') ? clean : `/${clean}`;
    return `${getServerBaseUrl(req)}${cleanPath}`;
  }

  return clean;
};

/**
 * Resolves a reel's video to a playable absolute URL.
 * Returns '' when there is no real uploaded video (missing, or a path that only
 * exists on the poster's phone). Never substitutes a stock clip.
 */
export const toAbsoluteVideoUrl = (videoUrl, vibe = '', seed = '', req = null) => {
  if (!videoUrl || typeof videoUrl !== 'string') return '';

  const clean = videoUrl.trim();
  if (!clean) return '';

  // A path on the poster's own device cannot be played by anyone else.
  if (
    clean.startsWith('/data/user/') ||
    clean.startsWith('/storage/emulated/') ||
    clean.startsWith('/var/mobile/') ||
    (!clean.startsWith('http') && clean.includes('/cache/')) ||
    clean.startsWith('file://')
  ) {
    return '';
  }

  // If it's a relative backend upload (/uploads/...)
  if (clean.startsWith('/uploads/') || clean.startsWith('uploads/')) {
    const cleanPath = clean.startsWith('/') ? clean : `/${clean}`;
    return `${getServerBaseUrl(req)}${cleanPath}`;
  }

  // If already absolute URL
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    // Old placeholder clip: treat as no video.
    if (clean.includes('oceans.mp4')) return '';
    // Upgrade remote domain from http to https to avoid Android cleartext block & 301 redirects
    if (
      clean.startsWith('http://') &&
      !clean.startsWith('http://localhost') &&
      !clean.startsWith('http://127.0.0.1') &&
      !clean.startsWith('http://192.168.') &&
      !clean.startsWith('http://10.') &&
      !clean.startsWith('http://172.')
    ) {
      return clean.replace('http://', 'https://');
    }
    return clean;
  }

  return toAbsoluteUrl(clean, req);
};

