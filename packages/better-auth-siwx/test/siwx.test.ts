import { ed25519 } from "@noble/curves/ed25519.js";
import { base58 } from "@scure/base";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { verifyMessage } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

import {
  formatSiwxMessage,
  parseSiwxMessage,
  siwx,
  siwxAccountId,
  type SiwxMessage,
} from "../src/index";

const ORIGIN = "https://auth.example.com";
const SOLANA_MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

function createAuth() {
  const db: Record<string, Array<Record<string, unknown>>> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    walletAddress: [],
  };
  const auth = betterAuth({
    baseURL: ORIGIN,
    secret: "test-secret-that-is-at-least-32-characters",
    database: memoryAdapter(db),
    rateLimit: { enabled: false },
    plugins: [
      siwx({
        domain: "auth.example.com",
        chains: {
          eip155: {
            verifyMessage: ({ address, message, signature }) =>
              verifyMessage({
                address: address as `0x${string}`,
                message,
                signature: signature as `0x${string}`,
              }),
          },
          solana: {
            verifyMessage: async ({ address, message, signature }) =>
              ed25519.verify(
                base58.decode(signature),
                new TextEncoder().encode(message),
                base58.decode(address),
              ),
          },
        },
      }),
    ],
  });

  return { auth, db };
}

function post(path: string, body: unknown): Request {
  return new Request(`${ORIGIN}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify(body),
  });
}

async function nonce(auth: ReturnType<typeof createAuth>["auth"]): Promise<string> {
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

describe("siwx", () => {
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

  it("signs in an EVM wallet with one account across networks", async () => {
    const { auth, db } = createAuth();
    const wallet = privateKeyToAccount(generatePrivateKey());
    const userIds: string[] = [];

    for (const chainId of ["1", "8453"]) {
      const text = message({
        namespace: "eip155",
        address: wallet.address,
        chainId,
        nonce: await nonce(auth),
      });
      const response = await auth.handler(
        post("/siwx/verify", {
          message: text,
          signature: await wallet.signMessage({ message: text }),
        }),
      );
      expect(response.status).toBe(200);
      const body: { user: { id: string; chainId: string } } = await response.json();
      expect(body.user.chainId).toBe(`eip155:${chainId}`);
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

  it("refuses a replayed nonce, a wrong domain, a bad signature, and an unconfigured chain", async () => {
    const { auth } = createAuth();
    const wallet = privateKeyToAccount(generatePrivateKey());
    const sign = async (text: string) =>
      auth.handler(
        post("/siwx/verify", {
          message: text,
          signature: await wallet.signMessage({ message: text }),
        }),
      );

    const valid = message({
      namespace: "eip155",
      address: wallet.address,
      chainId: "1",
      nonce: await nonce(auth),
    });
    expect((await sign(valid)).status).toBe(200);
    expect((await sign(valid)).status).toBe(401);

    const otherDomain = message({
      domain: "evil.example.com",
      namespace: "eip155",
      address: wallet.address,
      chainId: "1",
      nonce: await nonce(auth),
    });
    expect((await sign(otherDomain)).status).toBe(401);

    const unsigned = message({
      namespace: "eip155",
      address: wallet.address,
      chainId: "1",
      nonce: await nonce(auth),
    });
    const badSignature = await auth.handler(
      post("/siwx/verify", {
        message: unsigned,
        signature: await wallet.signMessage({ message: "other" }),
      }),
    );
    expect(badSignature.status).toBe(401);

    const bitcoin = message({
      namespace: "bip122",
      address: "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq",
      chainId: "000000000019d6689c085ae165831e93",
      nonce: await nonce(auth),
    });
    const unconfigured = await auth.handler(
      post("/siwx/verify", { message: bitcoin, signature: "AA==" }),
    );
    expect(unconfigured.status).toBe(401);
  });

  it("refuses an expired message", async () => {
    const { auth } = createAuth();
    const wallet = privateKeyToAccount(generatePrivateKey());
    const text = message({
      namespace: "eip155",
      address: wallet.address,
      chainId: "1",
      nonce: await nonce(auth),
      expirationTime: new Date(Date.now() - 1000).toISOString(),
    });
    const response = await auth.handler(
      post("/siwx/verify", {
        message: text,
        signature: await wallet.signMessage({ message: text }),
      }),
    );

    expect(response.status).toBe(401);
  });
});

describe("siwx message without a statement", () => {
  it("uses the ERC-4361 form with two blank lines", () => {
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
});
