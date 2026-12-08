import {
  type ChainNamespace,
  parseSiwxMessage,
  siwx,
  siwxAccountId,
} from "@tunnckocore/better-auth-siwx";
import type { BetterAuthPlugin, HookEndpointContext } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
  sessionMiddleware,
} from "better-auth/api";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { isAddress, isHex, verifyMessage } from "viem";
import * as z from "zod";

import { isRecord } from "../../utils";
import { type TriadDatabase, triadDatabase } from "../database";
import {
  account as accountTable,
  passkey as passkeyTable,
  walletDisclosure as walletDisclosureTable,
} from "../drizzle-schema";
import type { TriadEnv } from "../env";
import { openDerivedWalletAddresses } from "../wallet/addresses";
import { bitcoinSignatureType, verifySolanaMessage } from "../wallet/signatures";
import {
  accountSubject,
  isWalletProvider,
  providerSubject,
  sha256Hex,
  type WalletProvider,
} from "./subjects";

const BITCOIN_NETWORKS = new Map<string, "mainnet" | "testnet">([
  ["bip122:000000000019d6689c085ae165831e93", "mainnet"],
  ["bip122:000000000933ea01ad0ee984209779ba", "testnet"],
]);

const walletDisclosureSchema = {
  walletDisclosure: {
    fields: {
      userId: {
        type: "string",
        references: { model: "user", field: "id" },
        required: true,
        index: true,
      },
      clientId: { type: "string", required: true },
      address: { type: "string", required: true },
      createdAt: { type: "date", required: true },
    },
  },
} satisfies NonNullable<BetterAuthPlugin["schema"]>;

const WALLET_NAMESPACES: ChainNamespace[] = ["eip155", "solana", "bip122"];

const WALLET_PROVIDER_BY_NAMESPACE = {
  eip155: "evm",
  solana: "sol",
  bip122: "btc",
} as const satisfies Record<ChainNamespace, WalletProvider>;

function rejectAttachment(message: string): never {
  throw new APIError("BAD_REQUEST", { message });
}

async function walletUpstreamId(namespace: ChainNamespace, address: string): Promise<string> {
  return sha256Hex(siwxAccountId(namespace, address));
}

async function isDerivedWallet(
  env: TriadEnv,
  userId: string,
  namespace: ChainNamespace,
  accountId: string,
): Promise<boolean> {
  const passkeys = await triadDatabase(env.DB)
    .select({ id: passkeyTable.id, encryptedData: passkeyTable.encryptedData })
    .from(passkeyTable)
    .where(eq(passkeyTable.userId, userId));
  const records = await Promise.all(
    passkeys.map((passkey) =>
      openDerivedWalletAddresses(env.ENCRYPTION_SECRETS, userId, passkey.id, passkey.encryptedData),
    ),
  );

  return records.some((record) =>
    Object.values(record).some((address) => siwxAccountId(namespace, address) === accountId),
  );
}

export function createWalletAuthentication(env: TriadEnv) {
  const origin = new URL(env.AUTH_ORIGIN);
  const plugin = siwx({
    domain: origin.host,
    emailDomainName: "identity.invalid",
    link: true,
    chains: {
      eip155: {
        verifyMessage: async ({ message, signature, address }) =>
          isAddress(address) &&
          isHex(signature) &&
          (await verifyMessage({ address, message, signature })) &&
          "eip191",
      },
      solana: {
        verifyMessage: async ({ message, signature, address }) =>
          verifySolanaMessage(address, signature, message) && "solana:ed25519",
      },
      bip122: {
        verifyMessage: async ({ message, signature, address, chainId }) => {
          const network = BITCOIN_NETWORKS.get(chainId);

          return (
            network !== undefined && bitcoinSignatureType(address, signature, message, network)
          );
        },
      },
    },
    userData: async ({ namespace, address }) => {
      const provider = WALLET_PROVIDER_BY_NAMESPACE[namespace];
      const upstreamId = await walletUpstreamId(namespace, address);
      const [providerSub, accountSub] = await Promise.all([
        providerSubject(env.IDENTIFIER_SECRET, provider, upstreamId),
        accountSubject(env.IDENTIFIER_SECRET, provider, upstreamId),
      ]);

      return { name: accountSub, provider, providerSub };
    },
  });

  return {
    ...plugin,
    schema: {
      ...plugin.schema,
      ...walletDisclosureSchema,
    },
    endpoints: {
      ...plugin.endpoints,
      getDisclosedWallet: createAuthEndpoint(
        "/siwx/wallet-disclosure",
        {
          method: "GET",
          query: z.object({ client_id: z.string().min(1) }).strict(),
          use: [sessionMiddleware],
        },
        async (ctx) =>
          ctx.json({
            address:
              (await disclosedWallet(
                triadDatabase(env.DB),
                ctx.context.session.user.id,
                ctx.query.client_id,
              )) ?? null,
          }),
      ),
      selectDisclosedWallet: createAuthEndpoint(
        "/siwx/wallet-disclosure",
        {
          method: "POST",
          body: z.object({ client_id: z.string().min(1), address: z.string().min(1) }).strict(),
          use: [sessionMiddleware],
        },
        async (ctx) => {
          const userId = ctx.context.session.user.id;
          const { client_id: clientId, address } = ctx.body;
          if (!(await walletAccountAddresses(triadDatabase(env.DB), userId)).includes(address)) {
            throw new APIError("BAD_REQUEST", {
              message: "This wallet does not belong to the account",
            });
          }
          const where = [
            { field: "userId", value: userId },
            { field: "clientId", value: clientId },
          ];
          await ctx.context.adapter.deleteMany({ model: "walletDisclosure", where });
          await ctx.context.adapter.create({
            model: "walletDisclosure",
            data: { userId, clientId, address, createdAt: new Date() },
          });

          return ctx.json({ address });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (context: HookEndpointContext) => context.path === "/siwx/link",
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) {
              return;
            }
            if (session.user.provider === "key") {
              rejectAttachment("Key Identity Sources cannot attach wallets");
            }
            if (isWalletProvider(session.user.provider)) {
              rejectAttachment("EVM, Solana, and Bitcoin Identity Sources cannot attach wallets");
            }

            const message =
              isRecord(ctx.body) && typeof ctx.body.message === "string"
                ? parseSiwxMessage(ctx.body.message)
                : undefined;
            if (
              message &&
              (await isDerivedWallet(
                env,
                session.user.id,
                message.namespace,
                siwxAccountId(message.namespace, message.address),
              ))
            ) {
              rejectAttachment("A Derived Wallet cannot be attached");
            }
          }),
        },
        {
          matcher: (context: HookEndpointContext) => context.path === "/unlink-account",
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getSessionFromCtx(ctx);
            if (!session) {
              return;
            }
            const accountId = isRecord(ctx.body) ? ctx.body.accountId : undefined;
            const accounts = await ctx.context.internalAdapter.findAccounts(session.user.id);
            const providerId = accounts.find((account) => account.id === accountId)?.providerId;
            if (
              isWalletProvider(session.user.provider) ||
              !WALLET_NAMESPACES.some((namespace) => namespace === providerId)
            ) {
              rejectAttachment("Only an Attached Wallet can be removed");
            }
          }),
        },
      ],
    },
  };
}

export async function walletAccountAddresses(
  database: TriadDatabase,
  userId: string,
): Promise<string[]> {
  const rows = await database
    .select({ accountId: accountTable.accountId })
    .from(accountTable)
    .where(
      and(eq(accountTable.userId, userId), inArray(accountTable.providerId, WALLET_NAMESPACES)),
    )
    .orderBy(asc(accountTable.createdAt));

  return rows.map((row) => row.accountId);
}

export async function disclosedWallet(
  database: TriadDatabase,
  userId: string,
  clientId: string,
): Promise<string | undefined> {
  const [addresses, picked] = await Promise.all([
    walletAccountAddresses(database, userId),
    database
      .select({ address: walletDisclosureTable.address })
      .from(walletDisclosureTable)
      .where(
        and(eq(walletDisclosureTable.userId, userId), eq(walletDisclosureTable.clientId, clientId)),
      )
      .orderBy(desc(walletDisclosureTable.createdAt))
      .get(),
  ]);

  return picked && addresses.includes(picked.address) ? picked.address : addresses[0];
}
