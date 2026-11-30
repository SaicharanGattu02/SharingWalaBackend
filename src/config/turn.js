import crypto from 'crypto';

/**
 * ICE servers for calls. STUN finds a direct path; TURN relays the audio when
 * there is none (typical between two mobile networks).
 *
 *   TURN_URLS        comma separated, e.g. turn:turn.example.com:3478?transport=udp
 *   TURN_SECRET      coturn "static-auth-secret": every user gets a password that
 *                    expires by itself, so the secret never leaves the server
 *   TURN_USERNAME + TURN_CREDENTIAL   instead of TURN_SECRET, for hosted providers
 *                    with fixed credentials
 */
const STUN = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['stun:stun.services.mozilla.com'] },
];
const TTL_SECONDS = 12 * 60 * 60; // longer than any call

const read = (name) => (process.env[name] || '').trim();
let warned = false;

export const getIceServers = (userId) => {
  const urls = read('TURN_URLS')
    .split(',')
    .map((url) => url.trim())
    .filter((url) => /^turns?:/i.test(url));
  const secret = read('TURN_SECRET');
  let username = read('TURN_USERNAME');
  let credential = read('TURN_CREDENTIAL');

  if (secret) {
    // coturn REST API scheme: "<expiry>:<user>" signed with the shared secret.
    username = `${Math.floor(Date.now() / 1000) + TTL_SECONDS}:${userId}`;
    credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  }

  const hasTurn = urls.length > 0 && Boolean(username && credential);
  if (!hasTurn && !warned) {
    warned = true;
    console.warn('⚠️ [TURN] Not configured: some calls between mobile networks will not connect');
  }
  return {
    iceServers: hasTurn ? [...STUN, { urls, username, credential }] : STUN,
    hasTurn,
    // Without TURN, ask again soon so a newly configured server is picked up.
    ttlSeconds: hasTurn ? TTL_SECONDS : 5 * 60,
  };
};
