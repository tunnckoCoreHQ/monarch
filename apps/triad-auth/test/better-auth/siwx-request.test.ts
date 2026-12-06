import { describe, expect, it } from "vitest";

import { createTriadAuth } from "../../src/better-auth/auth";
import { createTriadConfiguration } from "../../src/better-auth/configuration";
import { session, user, walletAddress } from "../../src/better-auth/drizzle-schema";
import type { TriadEnv } from "../../src/better-auth/env";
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

function siwxRequest(path: string, body: string): Request {
  return new Request(`https://auth.example.com/api/auth${path}`, {
    method: "POST",
    headers: { origin: "https://auth.example.com", "content-type": "application/json" },
    body,
  });
}

async function createAuth() {
  const { binding, database } = await createTestDatabase();
  const env = createEnv(binding);

  return { auth: createTriadAuth(env, createTriadConfiguration(env)), database };
}

type Auth = Awaited<ReturnType<typeof createAuth>>["auth"];

async function signIn(
  auth: Auth,
  family: keyof typeof CHAIN_NAMES,
  profileId: WalletProfileId,
  chainId: string,
  seed = 7,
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

  return auth.handler(siwxRequest("/siwx/verify", JSON.stringify({ message, signature })));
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
