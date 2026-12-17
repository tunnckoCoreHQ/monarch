import { secp256k1 } from "@noble/curves/secp256k1.js";
import { base64urlnopad } from "@scure/base";
import {
  type KeyEvent,
  keyDocumentBytes,
  keyDocumentDigest,
  keyEventDigestSchema,
  type PublicKey,
  publicKeySchema,
} from "@tunnckocore/better-auth-key-source";
import { eq } from "drizzle-orm";
import { decodeJwt } from "jose";
import { describe, expect, it } from "vitest";

import { createTriadAuth } from "../../src/better-auth/auth";
import { createTriadConfiguration } from "../../src/better-auth/configuration";
import { keyEvent, session, user } from "../../src/better-auth/drizzle-schema";
import type { TriadEnv } from "../../src/better-auth/env";
import { createTestDatabase } from "../database";

const ORIGIN = "https://auth.example.com";
const CALLBACK = "https://client.example.com/callback";

async function generateKey() {
  const keys = await crypto.subtle.generateKey("ML-DSA-65", true, ["sign", "verify"]);
  if (!("privateKey" in keys)) {
    throw new Error("Expected an ML-DSA-65 key pair");
  }
  const { kty, alg, ...jwk } = await crypto.subtle.exportKey("jwk", keys.publicKey);

  return {
    publicKey: publicKeySchema.parse({ kty, alg, pub: "pub" in jwk ? jwk.pub : undefined }),
    sign: async (document: Parameters<typeof keyDocumentBytes>[0]) =>
      base64urlnopad.encode(
        new Uint8Array(
          await crypto.subtle.sign("ML-DSA-65", keys.privateKey, keyDocumentBytes(document)),
        ),
      ),
  };
}

type Sign = Awaited<ReturnType<typeof generateKey>>["sign"];

async function createAuth() {
  const { binding, database } = await createTestDatabase();
  const env = {
    ASSETS: {} as Fetcher,
    DB: binding,
    AUTH_ORIGIN: ORIGIN,
    BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters",
    IDENTIFIER_SECRET: "identifier-secret-with-enough-entropy-1234567890",
    RATE_LIMIT_SECRET: "rate-limit-secret-with-enough-entropy-1234567890",
    ENCRYPTION_SECRETS:
      '{"active":"v1","secrets":{"v1":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}',
    GOOGLE_CLIENT_ID: "",
    GOOGLE_CLIENT_SECRET: "",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    TWITTER_CLIENT_ID: "",
    TWITTER_CLIENT_SECRET: "",
    AGENTID_CLIENT_ID: "",
    AGENTID_CLIENT_SECRET: "",
  } satisfies TriadEnv;
  const auth = createTriadAuth(env, createTriadConfiguration(env));

  const request = (path: string, init?: RequestInit) =>
    auth.handler(new Request(`${ORIGIN}/api/auth${path}`, init));
  const post = (path: string, body: unknown, cookie?: string) =>
    request(path, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    });

  return { auth, database, request, post };
}

type Auth = Awaited<ReturnType<typeof createAuth>>;
type Inception = Extract<KeyEvent, { kind: "inception" }>;

function readCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}

async function signIn(
  app: Auth,
  sign: Sign,
  target: { accountId: string } | { inception: { event: Inception; signature: string } },
) {
  const nonceResponse = await app.post("/key-source/nonce", {});
  expect(nonceResponse.status).toBe(200);
  const { nonce } = await nonceResponse.json<{ nonce: string }>();
  const message = {
    kind: "key-sign-in",
    domain: new URL(ORIGIN).host,
    nonce,
    issuedAt: new Date().toISOString(),
  } as const;
  const accountId =
    "accountId" in target
      ? keyEventDigestSchema.parse(target.accountId)
      : await keyDocumentDigest(target.inception.event);

  return app.post("/key-source/sign-in", {
    ...target,
    message,
    signature: await sign({ ...message, accountId }),
  });
}

async function authorizeClient(app: Auth, cookie: string, userId: string) {
  const clientId = "key-source-client";
  const { adapter } = await app.auth.$context;
  await adapter.create({
    model: "oauthClient",
    data: {
      clientId,
      redirectUris: [CALLBACK],
      scopes: ["openid"],
      tokenEndpointAuthMethod: "none",
      grantTypes: ["authorization_code"],
      responseTypes: ["code"],
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  const verifier = base64urlnopad.encode(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64urlnopad.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    scope: "openid",
    state: "headless-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authorization = await app.request(`/oauth2/authorize?${query}`, { headers: { cookie } });
  expect(authorization.status).toBe(302);
  const consent = new URL(authorization.headers.get("location") ?? "", ORIGIN);
  expect(consent.pathname).toBe("/consent");
  const approved = await app.post(
    "/oauth2/consent",
    {
      accept: true,
      scope: "openid",
      oauth_query: consent.search.slice(1),
    },
    cookie,
  );
  expect(approved.status).toBe(200);
  const { url } = await approved.json<{ url: string }>();
  const callback = new URL(url);
  expect(callback.origin + callback.pathname).toBe(CALLBACK);
  expect(callback.searchParams.get("state")).toBe("headless-state");
  const code = callback.searchParams.get("code");
  expect(code).toBeTruthy();

  const exchange = await app.request("/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      redirect_uri: CALLBACK,
      code: code ?? "",
      code_verifier: verifier,
    }),
  });
  expect(exchange.status).toBe(200);
  const { id_token } = await exchange.json<{ id_token: string }>();
  expect(decodeJwt(id_token)).toMatchObject({
    account_sub: userId,
    provider_sub: expect.stringMatching(/^pid_key_[0-9a-f]{64}$/),
  });
}

describe("Triad Key Identity Source", () => {
  it(
    "authorizes a client headlessly, rotates with the next key, and deactivates permanently",
    { timeout: 15_000 },
    async () => {
      const app = await createAuth();
      const [current, next, final] = await Promise.all([
        generateKey(),
        generateKey(),
        generateKey(),
      ]);
      const event = {
        kind: "inception",
        sequence: 0,
        publicKey: current.publicKey,
        nextKeyDigest: await keyDocumentDigest(next.publicKey),
      } satisfies Inception;
      const inception = { event, signature: await current.sign(event) };
      const first = await signIn(app, current.sign, { inception });
      expect(first.status).toBe(200);
      const {
        accountId,
        user: { id: userId },
      } = await first.json<{ accountId: string; user: { id: string } }>();
      expect(accountId).toBe(await keyDocumentDigest(event));
      expect(await app.database.query.user.findFirst({ where: eq(user.id, userId) })).toMatchObject(
        {
          provider: "key",
          keySourceId: accountId,
          providerSub: expect.stringMatching(/^pid_key_/),
        },
      );
      const firstCookie = readCookies(first);
      await authorizeClient(app, firstCookie, userId);

      const attachment = await app.request("/passkey/generate-register-options", {
        headers: { cookie: firstCookie },
      });
      expect(attachment.status).toBe(400);
      await expect(attachment.json()).resolves.toMatchObject({
        message: "Key Identity Sources cannot attach passkeys",
      });
      const deletion = await app.post("/delete-user", {}, firstCookie);
      expect(deletion.status).toBe(403);

      const rotation = {
        kind: "rotation",
        sequence: 1,
        previousEventDigest: keyEventDigestSchema.parse(accountId),
        publicKey: next.publicKey,
        nextKeyDigest: await keyDocumentDigest(final.publicKey),
      } satisfies KeyEvent;
      const append = async (event: KeyEvent, sign: Sign) =>
        app.post("/key-source/event", { accountId, event, signature: await sign(event) });

      expect((await append(rotation, current.sign)).status).toBe(401);
      const forks = await Promise.all([append(rotation, next.sign), append(rotation, next.sign)]);
      expect(forks.filter((response) => response.ok)).toHaveLength(1);
      expect((await signIn(app, current.sign, { accountId })).status).toBe(401);
      const rotated = await signIn(app, next.sign, { accountId });
      expect(rotated.status).toBe(200);
      await expect(rotated.json()).resolves.toMatchObject({ accountId, user: { id: userId } });
      const secondCookie = readCookies(rotated);

      const deactivation = {
        kind: "deactivation",
        sequence: 2,
        previousEventDigest: await keyDocumentDigest(rotation),
        publicKey: final.publicKey,
      } satisfies KeyEvent;
      expect((await append(deactivation, next.sign)).status).toBe(401);
      expect(
        await app.database.select().from(session).where(eq(session.userId, userId)),
      ).toHaveLength(2);
      expect((await append(deactivation, final.sign)).status).toBe(200);
      expect(await app.database.select().from(session).where(eq(session.userId, userId))).toEqual(
        [],
      );
      for (const cookie of [firstCookie, secondCookie]) {
        const existing = await app.request("/get-session", { headers: { cookie } });
        await expect(existing.json()).resolves.toBeNull();
      }
      expect((await signIn(app, next.sign, { accountId })).status).toBe(401);
      expect((await signIn(app, current.sign, { inception })).status).toBe(401);
      expect((await append(deactivation, final.sign)).status).toBe(401);
      expect((await append(rotation, next.sign)).status).toBe(401);
      expect(
        await app.database.select().from(keyEvent).where(eq(keyEvent.accountId, accountId)),
      ).toHaveLength(3);
    },
  );

  it("accepts a secp256k1 key through Triad's verifier option", async () => {
    const app = await createAuth();
    const { secretKey } = secp256k1.keygen();
    const point = secp256k1.getPublicKey(secretKey, false);
    const publicKey: PublicKey = {
      kty: "EC",
      crv: "secp256k1",
      x: base64urlnopad.encode(point.slice(1, 33)),
      y: base64urlnopad.encode(point.slice(33)),
    };
    const sign: Sign = async (document) =>
      base64urlnopad.encode(secp256k1.sign(keyDocumentBytes(document), secretKey));
    const event = {
      kind: "inception",
      sequence: 0,
      publicKey,
      nextKeyDigest: await keyDocumentDigest((await generateKey()).publicKey),
    } satisfies Inception;
    const response = await signIn(app, sign, {
      inception: { event, signature: await sign(event) },
    });
    expect(response.status).toBe(200);
  });
});
