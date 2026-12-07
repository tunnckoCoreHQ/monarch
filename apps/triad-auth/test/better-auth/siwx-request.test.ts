import { describe, expect, it } from "vitest";

import { createTriadAuth } from "../../src/better-auth/auth";
import { createTriadConfiguration } from "../../src/better-auth/configuration";
import { passkey, session, user, walletAddress } from "../../src/better-auth/drizzle-schema";
import type { TriadEnv } from "../../src/better-auth/env";
import { disclosedWallet } from "../../src/better-auth/identity/siwx";
import { sealDerivedWalletAddresses } from "../../src/better-auth/wallet/addresses";
import type { WalletProfileId } from "../../src/better-auth/wallet/profiles";
import { signPrfWallet } from "../../src/better-auth/wallet/signatures";
import { createTestDatabase } from "../database";

const CHAIN_NAMES = { evm: "Ethereum", sol: "Solana", btc: "Bitcoin" } as const;

function createEnv(database: D1Database): TriadEnv {
  return {
    ASSETS: {} as Fetcher,
    DB: database,
    AUTH_ORIGIN: "https://auth.example.com",
    BETTER_AUTH_SECRET: "test-secret-that-is-at-least-32-characters",
    IDENTIFIER_SECRET: "identifier-secret-with-enough-entropy-1234567890",
    RATE_LIMIT_SECRET: "rate-limit-secret-with-enough-entropy-1234567890",
    ENCRYPTION_SECRETS:
      '{"active":"v1","secrets":{"v1":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"}}',
    GOOGLE_CLIENT_ID: "google-client-id",
    GOOGLE_CLIENT_SECRET: "google-client-secret",
    GITHUB_CLIENT_ID: "github-client-id",
    GITHUB_CLIENT_SECRET: "github-client-secret",
    TWITTER_CLIENT_ID: "twitter-client-id",
    TWITTER_CLIENT_SECRET: "twitter-client-secret",
    AGENTID_CLIENT_ID: "agentid-client-id",
    AGENTID_CLIENT_SECRET: "agentid-client-secret",
  };
}

function siwxRequest(path: string, body: string, cookie?: string): Request {
  return new Request(`https://auth.example.com/api/auth${path}`, {
    method: "POST",
    headers: {
      origin: "https://auth.example.com",
      "content-type": "application/json",
      ...(cookie === undefined ? {} : { cookie }),
    },
    body,
  });
}

async function createAuth() {
  const { binding, database } = await createTestDatabase();
  const env = createEnv(binding);

  return { auth: createTriadAuth(env, createTriadConfiguration(env)), database, env };
}

type Auth = Awaited<ReturnType<typeof createAuth>>["auth"];

async function signIn(
  auth: Auth,
  family: keyof typeof CHAIN_NAMES,
  profileId: WalletProfileId,
  chainId: string,
  seed = 7,
  { path = "/siwx/verify", cookie }: { path?: string; cookie?: string } = {},
): Promise<Response> {
  const root = () => new Uint8Array(32).fill(seed);
  const { address } = await signPrfWallet(root(), profileId, 0, "address");
  const nonceResponse = await auth.handler(siwxRequest("/siwx/nonce", "{}"));
  const { nonce }: { nonce: string } = await nonceResponse.json();
  const message = [
    `auth.example.com wants you to sign in with your ${CHAIN_NAMES[family]} account:`,
    address,
    "",
    "Sign in to Triad.",
    "",
    "URI: https://auth.example.com",
    "Version: 1",
    `Chain ID: ${chainId}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date().toISOString()}`,
  ].join("\n");
  const { signature } = await signPrfWallet(root(), profileId, 0, message);

  return auth.handler(siwxRequest(path, JSON.stringify({ message, signature }), cookie));
}

describe("SIWX requests", () => {
  it("issues a nonce for the empty body the account page sends", async () => {
    const { auth } = await createAuth();
    const response = await auth.handler(siwxRequest("/siwx/nonce", "{}"));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ nonce: expect.any(String) });
  });

  it("rejects fields outside the message and signature", async () => {
    const { auth } = await createAuth();
    const verify = await auth.handler(
      siwxRequest(
        "/siwx/verify",
        JSON.stringify({ message: "not a SIWX message", signature: "0x00", chainId: 1 }),
      ),
    );

    expect(verify.status).toBe(400);
  });

  it("signs in an EVM wallet to one account across networks and records the signed chain", async () => {
    const { auth, database } = await createAuth();

    expect((await signIn(auth, "evm", "evm", "8453")).status).toBe(200);
    expect((await signIn(auth, "evm", "evm", "1")).status).toBe(200);

    const users = await database
      .select({ provider: user.provider, providerSub: user.providerSub })
      .from(user);
    expect(users).toEqual([
      { provider: "evm", providerSub: expect.stringMatching(/^pid_evm_[0-9a-f]{64}$/) },
    ]);
    await expect(
      database.select({ authenticationChainId: session.authenticationChainId }).from(session),
    ).resolves.toEqual([{ authenticationChainId: 8453 }, { authenticationChainId: 1 }]);
    await expect(
      database.select({ chainId: walletAddress.chainId }).from(walletAddress),
    ).resolves.toEqual([{ chainId: "eip155:8453" }, { chainId: "eip155:1" }]);
  });

  it.each([
    ["sol", "solana", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "pid_sol_"],
    ["btc", "bitcoin-native-segwit-mainnet", "000000000019d6689c085ae165831e93", "pid_btc_"],
    ["btc", "bitcoin-taproot-mainnet", "000000000019d6689c085ae165831e93", "pid_btc_"],
  ] as const)(
    "signs in a %s wallet from the %s profile",
    async (family, profileId, chainId, prefix) => {
      const { auth, database } = await createAuth();

      const response = await signIn(auth, family, profileId, chainId);

      expect(response.status).toBe(200);
      const [stored] = await database
        .select({ provider: user.provider, providerSub: user.providerSub })
        .from(user);
      expect(stored?.provider).toBe(family);
      expect(stored?.providerSub.startsWith(prefix)).toBe(true);
      await expect(
        database.select({ authenticationChainId: session.authenticationChainId }).from(session),
      ).resolves.toEqual([{ authenticationChainId: null }]);
    },
  );

  it.each([
    ["evm", "evm", "1"],
    ["sol", "solana", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"],
    ["btc", "bitcoin-taproot-mainnet", "000000000019d6689c085ae165831e93"],
  ] as const)("refuses to attach a passkey to a %s account", async (family, profileId, chainId) => {
    const { auth } = await createAuth();
    const signedIn = await signIn(auth, family, profileId, chainId);
    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; ");

    const response = await auth.handler(
      new Request("https://auth.example.com/api/auth/passkey/generate-register-options", {
        headers: { origin: "https://auth.example.com", cookie },
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: "EVM, Solana, and Bitcoin Identity Sources cannot attach passkeys",
    });
  });

  it("gives each Bitcoin address type of one key a separate account", async () => {
    const { auth, database } = await createAuth();
    const chainId = "000000000019d6689c085ae165831e93";

    expect((await signIn(auth, "btc", "bitcoin-native-segwit-mainnet", chainId)).status).toBe(200);
    expect((await signIn(auth, "btc", "bitcoin-taproot-mainnet", chainId)).status).toBe(200);

    await expect(database.select({ id: user.id }).from(user)).resolves.toHaveLength(2);
  });

  it("refuses a Bitcoin message for a chain Triad does not know", async () => {
    const { auth } = await createAuth();

    const response = await signIn(
      auth,
      "btc",
      "bitcoin-native-segwit-mainnet",
      "000000000000000000000000000000ff",
    );

    expect(response.status).toBe(401);
  });
});

const SECRET = "test-secret-that-is-at-least-32-characters";
const BITCOIN_MAINNET = "000000000019d6689c085ae165831e93";

async function signedCookie(token: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  const value = encodeURIComponent(
    `${token}.${btoa(String.fromCharCode(...new Uint8Array(signature)))}`,
  );

  return `__Secure-better-auth.session_token=${value}`;
}

async function googleAccount(auth: Auth) {
  const context = await auth.$context;
  const accountSub = `acc_${"a".repeat(64)}`;
  await context.internalAdapter.createUser(
    {
      name: accountSub,
      email: `${accountSub}@identity.invalid`,
      emailVerified: false,
      provider: "google",
      providerSub: `pid_google_${"a".repeat(64)}`,
    },
    { method: "google" },
  );
  const created = await context.internalAdapter.createSession(accountSub);

  return { accountSub, token: created.token, cookie: await signedCookie(created.token) };
}

function attach(auth: Auth, cookie: string, profileId: WalletProfileId, seed: number) {
  const [family, chainId]: [keyof typeof CHAIN_NAMES, string] =
    profileId === "evm"
      ? ["evm", "1"]
      : profileId === "solana"
        ? ["sol", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"]
        : ["btc", BITCOIN_MAINNET];

  return signIn(auth, family, profileId, chainId, seed, { path: "/siwx/link", cookie });
}

async function walletAddressOf(profileId: WalletProfileId, seed: number): Promise<string> {
  const { address } = await signPrfWallet(new Uint8Array(32).fill(seed), profileId, 0, "address");

  return address;
}

describe("Attached Wallets", () => {
  it("attaches EVM, Solana, and Bitcoin wallets to a Google account, and each signs in to it", async () => {
    const { auth, database } = await createAuth();
    const google = await googleAccount(auth);

    expect((await attach(auth, google.cookie, "evm", 11)).status).toBe(200);
    expect((await attach(auth, google.cookie, "solana", 12)).status).toBe(200);
    expect((await attach(auth, google.cookie, "bitcoin-taproot-mainnet", 13)).status).toBe(200);

    const signedIn = await signIn(auth, "sol", "solana", "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", 12);
    const body: { user: { id: string } } = await signedIn.json();
    expect(body.user.id).toBe(google.accountSub);
    await expect(
      database.select({ id: user.id, provider: user.provider }).from(user),
    ).resolves.toEqual([{ id: google.accountSub, provider: "google" }]);
  });

  it("refuses a wallet that has its own account or belongs to another account", async () => {
    const { auth } = await createAuth();
    expect((await signIn(auth, "evm", "evm", "1", 21)).status).toBe(200);
    const google = await googleAccount(auth);

    const response = await attach(auth, google.cookie, "evm", 21);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: "This wallet belongs to another account",
    });
  });

  it("lets the database refuse a second owner for one wallet", async () => {
    const { auth } = await createAuth();
    const google = await googleAccount(auth);
    const context = await auth.$context;
    const wallet = {
      providerId: "eip155",
      accountId: "0x0000000000000000000000000000000000000001",
    };
    await context.internalAdapter.createAccount({ userId: google.accountSub, ...wallet });

    await expect(
      context.internalAdapter.createAccount({ userId: google.accountSub, ...wallet }),
    ).rejects.toThrow();
  });

  it("refuses attachment to an EVM, Solana, or Bitcoin account", async () => {
    const { auth } = await createAuth();
    const walletSession = await signIn(auth, "evm", "evm", "1", 31);
    const cookie = walletSession.headers
      .getSetCookie()
      .map((value) => value.split(";", 1)[0])
      .join("; ");

    const response = await attach(auth, cookie, "solana", 32);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: "EVM, Solana, and Bitcoin Identity Sources cannot attach wallets",
    });
  });

  it("removes only Attached Wallets, never the Identity Source account", async () => {
    const { auth } = await createAuth();
    const google = await googleAccount(auth);
    expect((await attach(auth, google.cookie, "evm", 71)).status).toBe(200);
    const context = await auth.$context;
    await context.internalAdapter.createAccount({
      userId: google.accountSub,
      providerId: "google",
      accountId: "google-subject",
    });
    const accounts = await context.internalAdapter.findAccounts(google.accountSub);
    const idOf = (providerId: string) =>
      accounts.find((account) => account.providerId === providerId)?.id ?? "";
    const unlink = (accountId: string) =>
      auth.handler(siwxRequest("/unlink-account", JSON.stringify({ accountId }), google.cookie));

    expect((await unlink(idOf("google"))).status).toBe(400);
    expect((await unlink(idOf("eip155"))).status).toBe(200);
    await expect(context.internalAdapter.findAccounts(google.accountSub)).resolves.toEqual([
      expect.objectContaining({ providerId: "google" }),
    ]);
  });

  it("removes the only Attached Wallet of an account that has no other account row", async () => {
    const { auth } = await createAuth();
    const google = await googleAccount(auth);
    expect((await attach(auth, google.cookie, "evm", 81)).status).toBe(200);
    const context = await auth.$context;
    const [wallet] = await context.internalAdapter.findAccounts(google.accountSub);

    const response = await auth.handler(
      siwxRequest("/unlink-account", JSON.stringify({ accountId: wallet?.id }), google.cookie),
    );

    expect(response.status).toBe(200);
    await expect(context.internalAdapter.findAccounts(google.accountSub)).resolves.toEqual([]);
  });

  it("refuses a Derived Wallet of the same account", async () => {
    const { auth, database, env } = await createAuth();
    const google = await googleAccount(auth);
    const derived = await walletAddressOf("evm", 51);
    await database.insert(passkey).values({
      id: "passkey-1",
      publicKey: "public-key",
      userId: google.accountSub,
      credentialID: "credential-1",
      counter: 0,
      deviceType: "multiDevice",
      backedUp: true,
      walletCapable: true,
      encryptedData: await sealDerivedWalletAddresses(
        env.ENCRYPTION_SECRETS,
        google.accountSub,
        "passkey-1",
        { capability: derived },
      ),
    });

    const response = await attach(auth, google.cookie, "evm", 51);

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      message: "A Derived Wallet cannot be attached",
    });
  });

  it("shares the wallet the person picked for each app", async () => {
    const { auth, database } = await createAuth();
    const google = await googleAccount(auth);
    expect((await attach(auth, google.cookie, "evm", 61)).status).toBe(200);
    expect((await attach(auth, google.cookie, "solana", 62)).status).toBe(200);
    const evm = (await walletAddressOf("evm", 61)).toLowerCase();
    const solana = await walletAddressOf("solana", 62);
    const pick = (clientId: string, address: string) =>
      auth.handler(
        siwxRequest(
          "/siwx/wallet-disclosure",
          JSON.stringify({ client_id: clientId, address }),
          google.cookie,
        ),
      );
    const shared = async (clientId: string) => {
      const response = await auth.handler(
        new Request(
          `https://auth.example.com/api/auth/siwx/wallet-disclosure?client_id=${clientId}`,
          { headers: { origin: "https://auth.example.com", cookie: google.cookie } },
        ),
      );
      const body: { address: string | null } = await response.json();

      return body.address;
    };

    await expect(shared("app-a")).resolves.toBe(evm);
    expect((await pick("app-a", solana)).status).toBe(200);
    await expect(shared("app-a")).resolves.toBe(solana);
    await expect(shared("app-b")).resolves.toBe(evm);
    await expect(disclosedWallet(database, google.accountSub, "app-a")).resolves.toBe(solana);
    expect((await pick("app-a", "0x0000000000000000000000000000000000000001")).status).toBe(400);
  });
});
