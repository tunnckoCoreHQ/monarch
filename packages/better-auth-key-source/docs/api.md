---
updated: 2026-12-08
---

# Key source API

> Last updated: 2026-12-08

The Better Auth `keySource` plugin authenticates a key holder and returns a Better Auth session. ML-DSA-65 is the recommended key type. The plugin also accepts ML-DSA-44, ML-DSA-87, Ed25519, and P-256 through Web Crypto.

## Key documents

Use minimal public JWKs. Ed25519 uses `kty`, `crv`, and `x`. EC uses `kty`, `crv`, `x`, and `y`. ML-DSA uses `kty: "AKP"`, `alg`, and `pub` as specified by [RFC 9964](https://www.rfc-editor.org/rfc/rfc9964). Omit JWK metadata and private fields. Encode coordinates, public key bytes, and signatures as unpadded base64url. P-256 uses ECDSA with SHA-256 and a fixed-width `r || s` signature.

Sign the UTF-8 bytes of each document in [RFC 8785](https://datatracker.ietf.org/doc/html/rfc8785) canonical JSON. Encode SHA-256 digests as lowercase hex. The plugin exports `keyDocumentBytes` and `keyDocumentDigest` for these operations.

| Event | Fields |
| --- | --- |
| Inception | `kind: "inception"`, `sequence: 0`, `publicKey`, `nextKeyDigest` |
| Rotation | `kind: "rotation"`, `sequence`, `publicKey`, `previousEventDigest`, `nextKeyDigest` |
| Deactivation | `kind: "deactivation"`, `sequence`, `publicKey`, `previousEventDigest` |

The inception digest is the account identifier. The previous event digest covers the event object itself. The next key digest covers the minimal public JWK. The key in `publicKey` signs the event. For rotation and deactivation, this key must match the preceding commitment and the sequence must increase by one.

## Sign in

1. POST `/key-source/nonce` with an empty body or `{}`. The response contains a single-use `nonce` that expires after five minutes.
2. Build the message with `kind: "key-sign-in"`, the server-configured `domain`, the `nonce`, and a fresh UTC ISO 8601 `issuedAt`. Add `accountId` to the canonical document before signing it with the current key.
3. POST `/key-source/sign-in` with `message`, `signature`, and `accountId`. For the first sign-in replace the top-level `accountId` with `inception: { event, signature }`. The server adds the account identifier to the signed document in both cases.
4. Save the session cookie from the response. In Triad, use it on the OAuth authorization and consent requests with the `openid` scope. Exchange the code using the usual PKCE token request.

POST `/key-source/event` with `accountId`, `event`, and `signature` to rotate or deactivate. The response has the accepted sequence and event digest. A Deactivation Event ends open sessions and permanently closes the Key Event Log.

## Server options

Set `domain` to the value clients must sign. Use `verifiers` to add verification for another key type such as Ed448 or secp256k1. Its callback receives the public JWK, canonical message bytes, and signature bytes. Each custom verifier must validate one canonical public JWK shape. Triad uses SHA-256 and compact low-S ECDSA for secp256k1. The optional `userData` callback maps the account identifier to app-specific user fields.

Apply the plugin schema before enabling the endpoints. The database must enforce uniqueness of `user.keySourceId` and of `keyEvent(accountId, sequence)`. Keep event rows after deactivation. Use uncached database sessions and an adapter that supports transactions and serializes writes to the same row. Sign-in and event changes acquire a write lock on the Inception Event row. Deactivation commits the event and session deletion together. Triad's D1 migration also ends sessions on the deactivation write and rejects session creation for a Deactivated Account.

## Changes Log

- 2026-12-08. Added key sign-in, rotation, and deactivation.
- 2026-12-08. Documented how sign-in and deactivation share a database lock.
