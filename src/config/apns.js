import fs from 'fs';
import http2 from 'http2';
import jwt from 'jsonwebtoken';

/**
 * Direct APNs sender for iOS VoIP (PushKit) pushes. FCM cannot send these, and
 * only a VoIP push can make a killed iPhone ring with the system call screen.
 *
 * Needs an APNs auth key (.p8) from the Apple Developer account:
 *   APNS_KEY (file contents, \n allowed) or APNS_KEY_PATH, APNS_KEY_ID, APNS_TEAM_ID
 *   APNS_BUNDLE_ID (default com.sharingwala)
 * Without them VoIP is off and iPhones get the normal FCM alert.
 */
const HOSTS = {
  production: 'https://api.push.apple.com',
  sandbox: 'https://api.sandbox.push.apple.com',
};
const REQUEST_TIMEOUT_MS = 4000;
const JWT_LIFETIME_MS = 40 * 60 * 1000; // Apple accepts 20-60 minutes

const readConfig = () => {
  let key = (process.env.APNS_KEY || '').replace(/\\n/g, '\n').trim();
  if (!key && process.env.APNS_KEY_PATH) {
    try {
      key = fs.readFileSync(process.env.APNS_KEY_PATH, 'utf8').trim();
    } catch (err) {
      console.warn('⚠️ [APNs] Cannot read APNS_KEY_PATH:', err.message);
    }
  }
  const keyId = (process.env.APNS_KEY_ID || '').trim();
  const teamId = (process.env.APNS_TEAM_ID || '').trim();
  const bundleId = (process.env.APNS_BUNDLE_ID || 'com.sharingwala').trim();
  return key && keyId && teamId ? { key, keyId, teamId, bundleId } : null;
};

let config;
const getConfig = () => (config === undefined ? (config = readConfig()) : config);

export const isVoipConfigured = () => Boolean(getConfig());

let cachedJwt = null;
const providerToken = ({ key, keyId, teamId }) => {
  if (!cachedJwt || Date.now() - cachedJwt.at > JWT_LIFETIME_MS) {
    cachedJwt = {
      at: Date.now(),
      value: jwt.sign({}, key, { algorithm: 'ES256', keyid: keyId, issuer: teamId }),
    };
  }
  return cachedJwt.value;
};

const clients = new Map();
const getClient = (environment) => {
  const existing = clients.get(environment);
  if (existing && !existing.closed && !existing.destroyed) return existing;
  const client = http2.connect(process.env.APNS_HOST || HOSTS[environment] || HOSTS.production);
  const drop = () => clients.get(environment) === client && clients.delete(environment);
  client.on('error', (err) => {
    console.warn('⚠️ [APNs] Connection error:', err.message);
    drop();
  });
  client.on('close', drop);
  client.on('goaway', drop);
  client.unref();
  clients.set(environment, client);
  return client;
};

/** Returns { ok, status, reason }. Never throws. */
export const sendVoipPush = ({ token, environment = 'production', data, expiresAtMs }) =>
  new Promise((resolve) => {
    const cfg = getConfig();
    if (!cfg) return resolve({ ok: false, status: 0, reason: 'NOT_CONFIGURED' });
    let request;
    const timer = setTimeout(() => {
      request?.close(http2.constants.NGHTTP2_CANCEL);
      resolve({ ok: false, status: 0, reason: 'TIMEOUT' });
    }, REQUEST_TIMEOUT_MS);
    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    try {
      request = getClient(environment).request({
        ':method': 'POST',
        ':path': `/3/device/${token}`,
        authorization: `bearer ${providerToken(cfg)}`,
        'apns-topic': `${cfg.bundleId}.voip`,
        'apns-push-type': 'voip',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor((expiresAtMs || Date.now()) / 1000)),
      });
      let status = 0;
      let body = '';
      request.setEncoding('utf8');
      request.on('response', (headers) => (status = headers[':status']));
      request.on('data', (chunk) => (body += chunk));
      request.on('error', (err) => finish({ ok: false, status, reason: err.message }));
      request.on('end', () => {
        let reason = '';
        try {
          reason = JSON.parse(body).reason || '';
        } catch (_) {}
        finish({ ok: status === 200, status, reason });
      });
      request.end(JSON.stringify({ aps: {}, ...data }));
    } catch (err) {
      finish({ ok: false, status: 0, reason: err.message });
    }
  });

/** True when Apple says this token will never work again. */
export const isDeadVoipToken = ({ status, reason }) =>
  status === 410 || (status === 400 && reason === 'BadDeviceToken');
