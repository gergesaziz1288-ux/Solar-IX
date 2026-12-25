/* ============================================================================
   Web Push, with no dependencies.
   Implements the two specs a browser push needs:
     RFC 8291  Message Encryption for Web Push (aes128gcm)
     RFC 8292  Voluntary Application Server Identification (VAPID, ES256)

   Only Node's own crypto and https are used, so the site keeps its promise of
   running from a folder with nothing installed.

   Exports: generateKeys, publicKeyFromPrivate, sendPush, describeError
   ========================================================================= */

import crypto from "node:crypto";
import https from "node:https";
import http from "node:http";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const fromB64u = (str) => Buffer.from(str, "base64url");

/* ---------------------------------------------------------------- keys ---- */

export function generateKeys() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: b64u(ecdh.getPublicKey()), // 65 bytes, uncompressed point
    privateKey: b64u(ecdh.getPrivateKey()) // 32 bytes, the private scalar
  };
}

/** The JWK Node needs in order to sign with the VAPID private key. */
export function privateJwk(publicKey, privateKey) {
  const pub = fromB64u(publicKey);
  if (pub.length !== 65) throw new Error("VAPID public key must be a 65-byte uncompressed point");
  return {
    kty: "EC",
    crv: "P-256",
    x: b64u(pub.subarray(1, 33)),
    y: b64u(pub.subarray(33, 65)),
    d: privateKey
  };
}

/** Derive the public key from a private key, so env vars only need the secret. */
export function publicKeyFromPrivate(privateKey) {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.setPrivateKey(fromB64u(privateKey));
  return b64u(ecdh.getPublicKey());
}

/* ----------------------------------------------------------- VAPID JWT ---- */

function vapidJwt(audience, subject, jwk, ttlSeconds) {
  const header = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const payload = b64u(
    JSON.stringify({
      aud: audience,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
      sub: subject
    })
  );
  const data = `${header}.${payload}`;
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" });
  return `${data}.${b64u(sig)}`;
}

/* ------------------------------------------------- RFC 8291 encryption ---- */

export function encryptPayload(payload, subscription) {
  const uaPublic = fromB64u(subscription.keys.p256dh);
  const authSecret = fromB64u(subscription.keys.auth);
  if (uaPublic.length !== 65) throw new Error("subscription p256dh must be 65 bytes");
  if (authSecret.length !== 16) throw new Error("subscription auth must be 16 bytes");

  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);

  // IKM = HKDF(salt = auth_secret, ikm = ecdh_secret, info = key_info)
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync("sha256", shared, authSecret, keyInfo, 32));

  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16)
  );
  const nonce = Buffer.from(
    crypto.hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12)
  );

  const plaintext = Buffer.concat([
    Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload), "utf8"),
    Buffer.from([2]) // last-record delimiter
  ]);

  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, body]);
}

/* ---------------------------------------------------------------- send ---- */

/**
 * Deliver one push message.
 * @param {{endpoint:string, keys:{p256dh:string, auth:string}}} subscription
 * @param {object|string} payload
 * @param {{publicKey:string, privateKey:string, subject:string, urgency?:string, ttl?:number}} opts
 * @returns {Promise<{ok:boolean, status:number, gone?:boolean, error?:string}>}
 */
export function sendPush(subscription, payload, opts) {
  const url = new URL(subscription.endpoint);
  const audience = `${url.protocol}//${url.host}`;
  const jwk = privateJwk(opts.publicKey, opts.privateKey);
  const ttl = opts.ttl || 60 * 60 * 24 * 7;

  const body = encryptPayload(payload, subscription);
  const headers = {
    Authorization: `vapid t=${vapidJwt(audience, opts.subject, jwk, 12 * 3600)}, k=${opts.publicKey}`,
    "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream",
    "Content-Length": body.length,
    TTL: String(ttl),
    Urgency: opts.urgency || "normal"
  };
  if (opts.topic) headers.Topic = String(opts.topic).slice(0, 32);

  const lib = url.protocol === "http:" ? http : https;
  return new Promise((resolve) => {
    const req = lib.request(
      {
        method: "POST",
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "http:" ? 80 : 443),
        path: url.pathname + url.search,
        headers
      },
      (res) => {
        let text = "";
        res.on("data", (c) => { text += c; });
        res.on("end", () => {
          const gone = res.statusCode === 404 || res.statusCode === 410;
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            gone,
            error: res.statusCode >= 300 ? text.slice(0, 300) : undefined
          });
        });
      }
    );
    req.on("error", (err) => resolve({ ok: false, status: 0, error: err.message }));
    req.setTimeout(12000, () => { req.destroy(new Error("push request timed out")); });
    req.end(body);
  });
}

export function describeError(err) {
  return err && err.message ? err.message : String(err);
}
