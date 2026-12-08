import { base64urlnopad } from "@scure/base";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";

import {
  canonicalKeyDocument,
  type KeyEvent,
  keyDocumentBytes,
  keyDocumentDigest,
  keySource,
  publicKeyDigestSchema,
  publicKeySchema,
} from "../src/index";

const ORIGIN = "https://keys.example";
const ALGORITHMS = [
  "Ed25519",
  { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" },
  "ML-DSA-44",
  "ML-DSA-65",
  "ML-DSA-87",
  "Ed448",
];

function createAuth() {
  const db = { user: [], session: [], keyEvent: [], verification: [] };
  let failSessionDeletion = false;
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: "test-secret-that-is-at-least-32-characters",
    database: memoryAdapter(db),
    databaseHooks: {
      session: {
        delete: {
          before: async () => {
            if (failSessionDeletion) {
              throw new Error("Session storage unavailable");
            }
          },
        },
      },
    },
    plugins: [
      keySource({
        domain: "keys.example",
        verifiers: new Map([
          [
            "Ed448",
            async ({ publicKey, message, signature }) => {
              const key = await crypto.subtle.importKey("jwk", publicKey, "Ed448", false, [
                "verify",
              ]);

              return crypto.subtle.verify("Ed448", key, signature, message);
            },
          ],
        ]),
      }),
    ],
  });
  const post = (path: string, body?: unknown) =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth/key-source/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  return {
    db,
    post,
    failSessionDeletion: (fail: boolean) => {
      failSessionDeletion = fail;
    },
  };
}

async function generateKey(algorithm: (typeof ALGORITHMS)[number]) {
  const pair = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]);
  if (!("privateKey" in pair)) {
    throw new Error("Expected an asymmetric key pair");
  }
  const { kty, crv, x, y, alg, ...jwk } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const publicKey = publicKeySchema.parse(
    kty === "AKP"
      ? { kty, alg, pub: "pub" in jwk ? jwk.pub : undefined }
      : kty === "EC"
        ? { kty, crv, x, y }
        : { kty, crv, x },
  );
  const sign = async (document: Parameters<typeof keyDocumentBytes>[0]) => {
    const signature = await crypto.subtle.sign(
      algorithm,
      pair.privateKey,
      keyDocumentBytes(document),
    );

    return base64urlnopad.encode(new Uint8Array(signature));
  };

  return { publicKey, sign };
}

async function inceptionRequest(
  auth: ReturnType<typeof createAuth>,
  current: Awaited<ReturnType<typeof generateKey>>,
  nextKeyDigest: Extract<KeyEvent, { kind: "inception" }>["nextKeyDigest"],
) {
  const event = {
    kind: "inception",
    sequence: 0,
    publicKey: current.publicKey,
    nextKeyDigest,
  } satisfies KeyEvent;
  const accountId = await keyDocumentDigest(event);
  const issued = await auth.post("nonce");
  expect(issued.status).toBe(200);
  const { nonce } = await issued.json<{ nonce: string }>();
  const message = {
    kind: "key-sign-in",
    domain: "keys.example",
    nonce,
    issuedAt: new Date().toISOString(),
  } as const;

  return {
    accountId,
    body: {
      message,
      signature: await current.sign({ ...message, accountId }),
      inception: { event, signature: await current.sign(event) },
    },
  };
}

describe("Key source plugin", () => {
  it.each(ALGORITHMS)("signs in with %j through Better Auth", async (algorithm) => {
    const auth = createAuth();
    const current = await generateKey(algorithm);
    const { accountId, body } = await inceptionRequest(
      auth,
      current,
      publicKeyDigestSchema.parse("a".repeat(64)),
    );

    const signedIn = await auth.post("sign-in", body);
    expect(signedIn.status).toBe(200);
    await expect(signedIn.json()).resolves.toMatchObject({ accountId, token: expect.any(String) });
    expect((await auth.post("sign-in", body)).status).toBe(401);
  });

  it("can retry deactivation after a session deletion fails", async () => {
    const auth = createAuth();
    const [current, next] = await Promise.all([generateKey("Ed25519"), generateKey("Ed25519")]);
    const { accountId, body } = await inceptionRequest(
      auth,
      current,
      await keyDocumentDigest(next.publicKey),
    );
    expect((await auth.post("sign-in", body)).status).toBe(200);

    const deactivation = {
      kind: "deactivation",
      sequence: 1,
      previousEventDigest: accountId,
      publicKey: next.publicKey,
    } satisfies KeyEvent;
    const eventBody = { accountId, event: deactivation, signature: await next.sign(deactivation) };

    auth.failSessionDeletion(true);
    expect((await auth.post("event", eventBody)).status).toBe(500);
    expect(auth.db.keyEvent).toHaveLength(1);
    expect(auth.db.session).toHaveLength(1);

    auth.failSessionDeletion(false);
    expect((await auth.post("event", eventBody)).status).toBe(200);
    expect(auth.db.keyEvent).toHaveLength(2);
    expect(auth.db.session).toHaveLength(0);
  });

  it("uses JCS member order at both levels and refuses private JWK fields", () => {
    const x = "A".repeat(43);
    const publicKey = publicKeySchema.parse({ x, kty: "OKP", crv: "Ed25519" });
    const nextKeyDigest = publicKeyDigestSchema.parse("0".repeat(64));
    expect(canonicalKeyDocument({ sequence: 0, publicKey, nextKeyDigest, kind: "inception" })).toBe(
      `{"kind":"inception","nextKeyDigest":"${nextKeyDigest}","publicKey":{"crv":"Ed25519","kty":"OKP","x":"${x}"},"sequence":0}`,
    );
    expect(publicKeySchema.safeParse({ ...publicKey, d: x }).success).toBe(false);
  });
});
