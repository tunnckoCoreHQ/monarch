import { createEmulator, type Emulator } from "emulate";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createTriadAuth } from "../../src/better-auth/auth";
import { createTriadConfiguration } from "../../src/better-auth/configuration";
import { account, user } from "../../src/better-auth/drizzle-schema";
import type { TriadEnv } from "../../src/better-auth/env";
import {
  accountSubject,
  openProfileEncryptedData,
  providerSubject,
} from "../../src/better-auth/identity";
import { createTestDatabase } from "../database";

const ORIGIN = "https://auth.example.com";
const IDENTIFIER_SECRET = "identifier-secret-with-enough-entropy-1234567890";

let google: Emulator;
let github: Emulator;

beforeAll(async () => {
  [google, github] = await Promise.all([
    createEmulator({
      service: "google",
      port: 0,
      seed: {
        google: {
          users: [
            {
              email: "ada@example.com",
              name: "Ada Lovelace",
              picture: "https://example.com/ada.png",
            },
          ],
          oauth_clients: [
            {
              client_id: "google-client-id",
              client_secret: "google-client-secret",
              redirect_uris: [`${ORIGIN}/api/auth/callback/google`],
            },
          ],
        },
      },
    }),
    createEmulator({
      service: "github",
      port: 0,
      seed: {
        github: {
          users: [{ login: "octocat", name: "The Octocat", email: "octocat@example.com" }],
          oauth_apps: [
            {
              client_id: "github-client-id",
              client_secret: "github-client-secret",
              name: "Triad",
              redirect_uris: [`${ORIGIN}/api/auth/callback/github`],
            },
          ],
        },
      },
    }),
  ]);
});

afterEach(() => {
  google.reset();
  github.reset();
  vi.unstubAllGlobals();
});

afterAll(() => Promise.all([google.close(), github.close()]));

// Better Auth calls the real provider hosts. Each one maps to its emulator path.
function emulatorUrl(url: string): string {
  const routes: Array<[string, string]> = [
    ["https://accounts.google.com/o/oauth2/v2/auth", `${google.url}/o/oauth2/v2/auth`],
    ["https://oauth2.googleapis.com/token", `${google.url}/oauth2/token`],
    ["https://github.com/", `${github.url}/`],
    ["https://api.github.com/", `${github.url}/`],
  ];
  for (const [real, emulated] of routes) {
    if (url.startsWith(real)) {
      return emulated + url.slice(real.length);
    }
  }

  throw new Error(`Unexpected request to ${url}`);
}

function routeFetchToEmulators() {
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);

    return realFetch(new Request(emulatorUrl(request.url), request));
  });

  return realFetch;
}

function createEnv(overrides: Partial<TriadEnv>): TriadEnv {
  return {
    ASSETS: {} as Fetcher,
    DB: {} as D1Database,
    AUTH_ORIGIN: ORIGIN,
    BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters",
    IDENTIFIER_SECRET,
    RATE_LIMIT_SECRET: "rate-limit-secret-with-enough-entropy-1234567890",
    ENCRYPTION_SECRETS:
      '{"active":"v1","secrets":{"v1":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}',
    GOOGLE_CLIENT_ID: "google-client-id",
    GOOGLE_CLIENT_SECRET: "google-client-secret",
    GITHUB_CLIENT_ID: "github-client-id",
    GITHUB_CLIENT_SECRET: "github-client-secret",
    TWITTER_CLIENT_ID: "",
    TWITTER_CLIENT_SECRET: "",
    AGENTID_CLIENT_ID: "",
    AGENTID_CLIENT_SECRET: "",
    ...overrides,
  };
}

function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

// Starts a sign-in at Triad, picks the seeded user on the emulator's sign-in
// page, and returns to Triad's callback with the code the emulator issued.
async function signIn(
  provider: "google" | "github",
  action: string,
  fields: Record<string, string>,
) {
  const { binding, database } = await createTestDatabase();
  const env = createEnv({ DB: binding });
  const auth = createTriadAuth(env, createTriadConfiguration(env));
  const realFetch = routeFetchToEmulators();

  const start = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ provider, callbackURL: `${ORIGIN}/me` }),
    }),
  );
  const { url } = await start.json<{ url: string }>();
  const authorization = new URL(emulatorUrl(url));
  const page = await realFetch(authorization);
  const consent = await realFetch(new URL(action, authorization), {
    method: "POST",
    body: new URLSearchParams({
      ...Object.fromEntries(authorization.searchParams),
      ...fields,
    }),
    redirect: "manual",
  });
  const callback = await auth.handler(
    new Request(consent.headers.get("location") ?? "", {
      headers: { cookie: cookieHeader(start) },
    }),
  );
  const session = await auth.handler(
    new Request(`${ORIGIN}/api/auth/get-session`, {
      headers: { cookie: cookieHeader(callback) },
    }),
  );

  return { authorization, callback, consent, database, env, page, session };
}

describe("social sign-in against emulated providers", () => {
  it("signs in through Google", async () => {
    const { authorization, callback, consent, database, env, page, session } = await signIn(
      "google",
      "/o/oauth2/v2/auth/callback",
      { email: "ada@example.com" },
    );

    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "google-client-id",
      redirect_uri: `${ORIGIN}/api/auth/callback/google`,
      scope: "openid email profile",
      code_challenge_method: "S256",
    });
    expect(page.status).toBe(200);
    await expect(page.text()).resolves.toContain("ada@example.com");
    expect(consent.status).toBe(302);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${ORIGIN}/me`);

    const [stored] = await database.select().from(account);
    const upstreamId = stored.accountId;
    const accountSub = await accountSubject(IDENTIFIER_SECRET, "google", upstreamId);
    expect(stored).toMatchObject({
      providerId: "google",
      userId: accountSub,
      accessToken: null,
      refreshToken: null,
      idToken: null,
    });
    const users = await database.select().from(user);
    expect(users).toMatchObject([
      {
        id: accountSub,
        name: "",
        email: `${accountSub}@identity.invalid`,
        provider: "google",
        providerSub: await providerSubject(IDENTIFIER_SECRET, "google", upstreamId),
      },
    ]);
    expect(JSON.stringify(users)).not.toContain("ada@example.com");
    await expect(
      openProfileEncryptedData(env.ENCRYPTION_SECRETS, accountSub, String(users[0]?.encryptedData)),
    ).resolves.toEqual({
      profileEmail: "ada@example.com",
      profileEmailVerified: true,
      profileDisplayName: "Ada Lovelace",
      profileAvatar: "https://example.com/ada.png",
    });
    await expect(session.json()).resolves.toMatchObject({
      user: { id: accountSub, provider: "google" },
      session: { userId: accountSub },
    });
  });

  it("signs in through GitHub", async () => {
    const { authorization, callback, consent, database, env, page, session } = await signIn(
      "github",
      "/login/oauth/callback",
      { login: "octocat" },
    );

    expect(Object.fromEntries(authorization.searchParams)).toMatchObject({
      response_type: "code",
      client_id: "github-client-id",
      redirect_uri: `${ORIGIN}/api/auth/callback/github`,
      scope: "user:email",
    });
    expect(page.status).toBe(200);
    await expect(page.text()).resolves.toContain("octocat");
    expect(consent.status).toBe(302);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(`${ORIGIN}/me`);

    const [stored] = await database.select().from(account);
    const upstreamId = stored.accountId;
    expect(upstreamId).toMatch(/^[1-9][0-9]*$/);
    const accountSub = await accountSubject(IDENTIFIER_SECRET, "github", upstreamId);
    expect(stored).toMatchObject({
      providerId: "github",
      userId: accountSub,
      accessToken: null,
      refreshToken: null,
      idToken: null,
    });
    const users = await database.select().from(user);
    expect(users).toMatchObject([
      {
        id: accountSub,
        name: "",
        email: `${accountSub}@identity.invalid`,
        provider: "github",
        providerSub: await providerSubject(IDENTIFIER_SECRET, "github", upstreamId),
      },
    ]);
    expect(JSON.stringify(users)).not.toContain("octocat");
    await expect(
      openProfileEncryptedData(env.ENCRYPTION_SECRETS, accountSub, String(users[0]?.encryptedData)),
    ).resolves.toMatchObject({
      profileEmail: "octocat@example.com",
      profileEmailVerified: false,
      profileHandle: "octocat",
      profileDisplayName: "The Octocat",
    });
    await expect(session.json()).resolves.toMatchObject({
      user: { id: accountSub, provider: "github" },
      session: { userId: accountSub },
    });
  });
});
