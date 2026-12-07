import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { isAddress, isHex, verifyMessage } from "viem";
import { generatePrivateKey, type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import {
  type Cacao,
  formatSiwxMessage,
  parseSiwxMessage,
  siwx,
  siwxAccountId,
  type SiwxMessage,
  type SiwxOptions,
} from "../src/index";

const ORIGIN = "https://auth.example.com";
const SOLANA_MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const BITCOIN_MAINNET = "000000000019d6689c085ae165831e93";

type Database = Record<string, Array<Record<string, unknown>>>;

function createAuth(overrides: Partial<SiwxOptions> = {}) {
  const db: Database = { user: [], session: [], account: [], verification: [], walletAddress: [] };
  const sentTo: string[] = [];
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: "test-secret-that-is-at-least-32-characters",
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    emailVerification: {
      sendVerificationEmail: async ({ user }) => {
        sentTo.push(user.email);
      },
    },
    plugins: [
      siwx({
        domain: "auth.example.com",
        chains: {
          eip155: {
            verifyMessage: async ({ address, message, signature }) =>
              isAddress(address) &&
              isHex(signature) &&
              (await verifyMessage({ address, message, signature })) &&
              "eip191",
          },
          solana: {
            verifyMessage: async ({ address, message, signature }) =>
              ed25519.verify(
                base58.decode(signature),
                new TextEncoder().encode(message),
                base58.decode(address),
              ) && "solana:ed25519",
          },
          bip122: {
            verifyMessage: async ({ signature }) => signature === "valid" && "bip322-simple",
          },
        },
        ...overrides,
      }),
    ],
  });

  return { auth, db, sentTo };
}

type Auth = ReturnType<typeof createAuth>["auth"];

function post(path: string, body: unknown, cookie?: string): Request {
  return new Request(`${ORIGIN}/api/auth${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      ...(cookie === undefined ? {} : { cookie }),
    },
    body: JSON.stringify(body),
  });
}

function cookieOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}

async function nonce(auth: Auth): Promise<string> {
  const response = await auth.handler(post("/siwx/nonce", {}));
  const body = await response.json<{ nonce: string }>();

  return body.nonce;
}

function message(
  fields: Partial<SiwxMessage> & Pick<SiwxMessage, "namespace" | "address" | "chainId" | "nonce">,
) {
  return formatSiwxMessage({
    domain: "auth.example.com",
    uri: ORIGIN,
    version: "1",
    issuedAt: new Date().toISOString(),
    ...fields,
  });
}

async function signEvm(
  auth: Auth,
  wallet: PrivateKeyAccount,
  {
    path = "/siwx/verify",
    fields = {},
    extra = {},
    cookie,
  }: {
    path?: string;
    fields?: Partial<SiwxMessage>;
    extra?: Record<string, unknown>;
    cookie?: string;
  } = {},
): Promise<Response> {
  const text = message({
    namespace: "eip155",
    address: wallet.address,
    chainId: "1",
    nonce: await nonce(auth),
    ...fields,
  });

  return auth.handler(
    post(
      path,
      { message: text, signature: await wallet.signMessage({ message: text }), ...extra },
      cookie,
    ),
  );
}

function randomWallet(): PrivateKeyAccount {
  return privateKeyToAccount(generatePrivateKey());
}

describe("siwx messages", () => {
  it("formats an ERC-4361 message and parses it back", () => {
    const fields: SiwxMessage = {
      domain: "auth.example.com",
      namespace: "eip155",
      address: "0x0000000000000000000000000000000000000001",
      statement: "Sign in to Example.",
      uri: ORIGIN,
      version: "1",
      chainId: "1",
      nonce: "abcdefgh12",
      issuedAt: "2026-01-01T00:00:00Z",
      resources: ["https://example.com/a"],
    };
    const text = formatSiwxMessage(fields);

    expect(text).toBe(
      [
        "auth.example.com wants you to sign in with your Ethereum account:",
        "0x0000000000000000000000000000000000000001",
        "",
        "Sign in to Example.",
        "",
        `URI: ${ORIGIN}`,
        "Version: 1",
        "Chain ID: 1",
        "Nonce: abcdefgh12",
        "Issued At: 2026-01-01T00:00:00Z",
        "Resources:",
        "- https://example.com/a",
      ].join("\n"),
    );
    expect(parseSiwxMessage(text)).toEqual(fields);
  });

  it("uses the ERC-4361 form with two blank lines when there is no statement", () => {
    const fields: SiwxMessage = {
      domain: "auth.example.com",
      namespace: "solana",
      address: "bc1111111111111111111111111111111",
      uri: ORIGIN,
      version: "1",
      chainId: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      nonce: "abcdefgh12",
    };
    const text = formatSiwxMessage(fields);

    expect(text.split("\n").slice(1, 5)).toEqual([fields.address, "", "", `URI: ${ORIGIN}`]);
    expect(parseSiwxMessage(text)).toEqual(fields);
    expect(siwxAccountId("solana", fields.address)).toBe(fields.address);
    expect(siwxAccountId("bip122", "BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ")).toBe(
      "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
    );
  });

  it.each([
    [
      "an unknown chain name",
      (text: string) => text.replace("Ethereum account", "Dogecoin account"),
    ],
    ["a duplicate field", (text: string) => `${text}\nNonce: abcdefgh34`],
    ["a missing required field", (text: string) => text.replace(/\nVersion: 1/, "")],
    ["a bad resource line", (text: string) => `${text}\nResources:\nhttps://example.com`],
    ["a missing blank line", (text: string) => text.replace("\n\nURI", "\nURI")],
  ])("refuses to parse %s", (_case, change) => {
    const text = formatSiwxMessage({
      domain: "auth.example.com",
      namespace: "eip155",
      address: "0x0000000000000000000000000000000000000001",
      uri: ORIGIN,
      version: "1",
      chainId: "1",
      nonce: "abcdefgh12",
    });

    expect(parseSiwxMessage(text)).toBeDefined();
    expect(parseSiwxMessage(change(text))).toBeUndefined();
  });
});

describe("siwx sign-in", () => {
  it("signs in an EVM wallet with one account across networks and returns a CACAO", async () => {
    const { auth, db } = createAuth();
    const wallet = randomWallet();
    const userIds: string[] = [];

    for (const chainId of ["1", "8453"]) {
      const response = await signEvm(auth, wallet, { fields: { chainId } });
      expect(response.status).toBe(200);
      const body: { user: { id: string; chainId: string }; cacao: Cacao } = await response.json();
      expect(body.user.chainId).toBe(`eip155:${chainId}`);
      expect(body.cacao).toMatchObject({
        h: { t: "caip122" },
        p: {
          domain: "auth.example.com",
          iss: `did:pkh:eip155:${chainId}:${wallet.address}`,
          aud: ORIGIN,
          version: "1",
          iat: expect.any(String),
        },
        s: { t: "eip191" },
      });
      userIds.push(body.user.id);
    }

    expect(new Set(userIds).size).toBe(1);
    expect(db.account).toEqual([
      expect.objectContaining({ providerId: "eip155", accountId: wallet.address.toLowerCase() }),
    ]);
    expect(db.walletAddress?.map((row) => row.chainId)).toEqual(["eip155:1", "eip155:8453"]);
  });

  it("signs in a Solana wallet", async () => {
    const { auth, db } = createAuth();
    const privateKey = ed25519.utils.randomSecretKey();
    const address = base58.encode(ed25519.getPublicKey(privateKey));
    const text = message({
      namespace: "solana",
      address,
      chainId: SOLANA_MAINNET,
      nonce: await nonce(auth),
    });
    const signature = base58.encode(ed25519.sign(new TextEncoder().encode(text), privateKey));

    const response = await auth.handler(post("/siwx/verify", { message: text, signature }));

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("session_token");
    expect(db.account).toEqual([
      expect.objectContaining({ providerId: "solana", accountId: address }),
    ]);
  });

  it("signs in a Bitcoin wallet keyed on its lowercase Bech32 address", async () => {
    const { auth, db } = createAuth({ emailDomainName: "wallets.example.com" });
    const address = "BC1QAR0SRRR7XFKVY5L643LYDNW9RE59GTZZWF5MDQ";
    const text = message({
      namespace: "bip122",
      address,
      chainId: BITCOIN_MAINNET,
      nonce: await nonce(auth),
    });

    const response = await auth.handler(
      post("/siwx/verify", { message: text, signature: "valid" }),
    );

    expect(response.status).toBe(200);
    const body: { cacao: Cacao } = await response.json();
    expect(body.cacao.s.t).toBe("bip322-simple");
    expect(db.account).toEqual([
      expect.objectContaining({ providerId: "bip122", accountId: address.toLowerCase() }),
    ]);
    expect(db.user).toEqual([
      expect.objectContaining({ email: `${address.toLowerCase()}@wallets.example.com` }),
    ]);
  });

  it("refuses a replayed nonce, a wrong domain, a bad signature, and an unconfigured chain", async () => {
    const { auth } = createAuth({ chains: {} });
    const wallet = randomWallet();
    expect((await signEvm(auth, wallet)).status).toBe(401);

    const { auth: configured } = createAuth();
    const text = message({
      namespace: "eip155",
      address: wallet.address,
      chainId: "1",
      nonce: await nonce(configured),
    });
    const request = async () =>
      configured.handler(
        post("/siwx/verify", {
          message: text,
          signature: await wallet.signMessage({ message: text }),
        }),
      );
    expect((await request()).status).toBe(200);
    expect((await request()).status).toBe(401);

    expect(
      (await signEvm(configured, wallet, { fields: { domain: "evil.example.com" } })).status,
    ).toBe(401);
    const unsigned = message({
      namespace: "eip155",
      address: wallet.address,
      chainId: "1",
      nonce: await nonce(configured),
    });
    const badSignature = await configured.handler(
      post("/siwx/verify", {
        message: unsigned,
        signature: await wallet.signMessage({ message: "other" }),
      }),
    );
    expect(badSignature.status).toBe(401);
  });

  it.each([
    ["an expired message", { expirationTime: new Date(Date.now() - 1000).toISOString() }],
    ["a message that is not valid yet", { notBefore: new Date(Date.now() + 60_000).toISOString() }],
    ["a malformed Not Before", { notBefore: "garbage" }],
    ["an impossible date", { issuedAt: "2026-02-30T00:00:00Z" }],
    ["a header with a scheme", { domain: "https://auth.example.com" }],
    ["a malformed Expiration Time", { expirationTime: "garbage" }],
    ["another version", { version: "2" }],
    ["a malformed address", { address: "0x1234" }],
    ["a malformed chain reference", { chainId: "0x1" }],
    ["a message without Issued At", { issuedAt: undefined }],
  ] as const)("refuses %s", async (_case, fields) => {
    const { auth } = createAuth();

    expect((await signEvm(auth, randomWallet(), { fields })).status).toBe(401);
  });

  it("treats a verifier that throws as a bad signature", async () => {
    const { auth } = createAuth({
      chains: {
        eip155: {
          verifyMessage: async () => {
            throw new Error("RPC is down");
          },
        },
      },
    });

    expect((await signEvm(auth, randomWallet())).status).toBe(401);
  });

  it("uses a custom nonce and refuses an invalid one", async () => {
    const { auth } = createAuth({ getNonce: async () => "customnonce1" });
    await expect(
      auth.handler(post("/siwx/nonce", {})).then((response) => response.json()),
    ).resolves.toEqual({
      nonce: "customnonce1",
    });

    const { auth: broken } = createAuth({ getNonce: async () => "bad nonce" });
    expect((await broken.handler(post("/siwx/nonce", {}))).status).toBe(500);
  });
});

describe("siwx email option", () => {
  it("refuses an email when the option is off", async () => {
    const { auth, db } = createAuth();

    expect(
      (await signEvm(auth, randomWallet(), { extra: { email: "alice@example.com" } })).status,
    ).toBe(400);
    expect(db.user).toEqual([]);
  });

  it("saves an optional email unverified, sends a verification email, and ignores it later", async () => {
    const { auth, db, sentTo } = createAuth({ email: "optional" });
    const wallet = randomWallet();

    expect((await signEvm(auth, wallet, { extra: { email: "Alice@Example.com" } })).status).toBe(
      200,
    );
    expect((await signEvm(auth, wallet, { extra: { email: "other@example.com" } })).status).toBe(
      200,
    );
    expect((await signEvm(auth, randomWallet())).status).toBe(200);

    expect(db.user?.map((user) => [user.email, user.emailVerified])).toEqual([
      ["alice@example.com", false],
      [expect.stringMatching(/@siwx\.invalid$/), false],
    ]);
    expect(sentTo).toEqual(["alice@example.com"]);
  });

  it("requires an email for a new account and refuses one that another user has", async () => {
    const { auth, db } = createAuth({ email: "required" });

    expect((await signEvm(auth, randomWallet())).status).toBe(400);
    expect(db.user).toEqual([]);
    expect(
      (await signEvm(auth, randomWallet(), { extra: { email: "alice@example.com" } })).status,
    ).toBe(200);
    expect(
      (await signEvm(auth, randomWallet(), { extra: { email: "alice@example.com" } })).status,
    ).toBe(400);
    expect(db.user).toHaveLength(1);
  });
});

describe("siwx wallet linking", () => {
  it("is off by default", async () => {
    const { auth } = createAuth();
    const session = cookieOf(await signEvm(auth, randomWallet()));

    expect(
      (await signEvm(auth, randomWallet(), { path: "/siwx/link", cookie: session })).status,
    ).toBe(404);
  });

  it("needs a session", async () => {
    const { auth } = createAuth({ link: true });

    expect((await signEvm(auth, randomWallet(), { path: "/siwx/link" })).status).toBe(401);
  });

  it("adds a wallet to the signed-in user, which then signs in to that user", async () => {
    const { auth, db } = createAuth({ link: true });
    const first = await signEvm(auth, randomWallet());
    const { user }: { user: { id: string } } = await first.json();
    const attached = randomWallet();

    const linked = await signEvm(auth, attached, { path: "/siwx/link", cookie: cookieOf(first) });
    expect(linked.status).toBe(200);
    const signedIn = await signEvm(auth, attached);
    const body: { user: { id: string } } = await signedIn.json();

    expect(body.user.id).toBe(user.id);
    expect(db.user).toHaveLength(1);
    expect(db.account?.filter((account) => account.userId === user.id)).toHaveLength(2);
  });

  it("refuses a wallet that belongs to another account", async () => {
    const { auth } = createAuth({ link: true });
    const owned = randomWallet();
    expect((await signEvm(auth, owned)).status).toBe(200);
    const other = await signEvm(auth, randomWallet());

    expect(
      (await signEvm(auth, owned, { path: "/siwx/link", cookie: cookieOf(other) })).status,
    ).toBe(400);
  });
});
