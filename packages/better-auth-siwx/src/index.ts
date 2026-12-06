import type { BetterAuthPlugin, User } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as z from "zod";

import { type ChainNamespace, parseSiwxMessage } from "./message";

export {
  CHAIN_NAMES,
  type ChainNamespace,
  formatSiwxMessage,
  parseSiwxMessage,
  type SiwxMessage,
} from "./message";

export interface SiwxSigner {
  namespace: ChainNamespace;
  address: string;
  chainId: string;
}

export interface SiwxVerifyArgs extends SiwxSigner {
  message: string;
  signature: string;
}

export interface SiwxChain {
  verifyMessage: (args: SiwxVerifyArgs) => Promise<boolean>;
}

export interface SiwxOptions {
  domain: string;
  chains: Partial<Record<ChainNamespace, SiwxChain>>;
  getNonce?: () => Promise<string>;
  emailDomainName?: string;
  userData?: (signer: SiwxSigner) => Promise<Partial<User> & Record<string, unknown>>;
}

const NONCE_PREFIX = "siwx:";
const NONCE_TTL_MS = 15 * 60 * 1000;
const NONCE = /^[a-zA-Z0-9]{8,250}$/;
const CHAIN_REFERENCES = {
  eip155: /^[1-9][0-9]{0,31}$/,
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  bip122: /^[0-9a-f]{32}$/,
} as const satisfies Record<ChainNamespace, RegExp>;
const ADDRESSES = {
  eip155: /^0x[0-9a-fA-F]{40}$/,
  solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  bip122: /^[a-zA-Z0-9]{14,90}$/,
} as const satisfies Record<ChainNamespace, RegExp>;

// One account per address within a chain namespace. EVM and Bech32 addresses
// are case-insensitive, so they key on their lowercase form.
export function siwxAccountId(namespace: ChainNamespace, address: string): string {
  if (namespace === "eip155" || /^(?:bc|tb|bcrt)1/i.test(address)) {
    return address.toLowerCase();
  }

  return address;
}

function unauthorized(message: string): never {
  throw new APIError("UNAUTHORIZED", { message });
}

function normalizeDomain(domain: string): string {
  return domain.trim().toLowerCase();
}

function randomNonce(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export const siwx = (options: SiwxOptions) =>
  ({
    id: "siwx",
    schema: {
      walletAddress: {
        fields: {
          userId: {
            type: "string",
            references: { model: "user", field: "id" },
            required: true,
            index: true,
          },
          address: { type: "string", required: true },
          chainId: { type: "string", required: true },
          createdAt: { type: "date", required: true },
        },
      },
    },
    endpoints: {
      getSiwxNonce: createAuthEndpoint(
        "/siwx/nonce",
        { method: "POST", body: z.object({}).strict().optional() },
        async (ctx) => {
          const nonce = await (options.getNonce ?? (async () => randomNonce()))();
          if (!NONCE.test(nonce)) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              message: "SIWX nonces must be 8 to 250 alphanumeric characters",
            });
          }
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: `${NONCE_PREFIX}${nonce}`,
            value: nonce,
            expiresAt: new Date(Date.now() + NONCE_TTL_MS),
          });

          return ctx.json({ nonce });
        },
      ),
      verifySiwxMessage: createAuthEndpoint(
        "/siwx/verify",
        {
          method: "POST",
          body: z.object({ message: z.string().min(1), signature: z.string().min(1) }).strict(),
          requireRequest: true,
        },
        async (ctx) => {
          const { message, signature } = ctx.body;
          const parsed = parseSiwxMessage(message);
          if (!parsed || !NONCE.test(parsed.nonce)) {
            unauthorized("SIWX message is invalid");
          }
          if (
            !(await ctx.context.internalAdapter.consumeVerificationValue(
              `${NONCE_PREFIX}${parsed.nonce}`,
            ))
          ) {
            unauthorized("SIWX nonce is invalid or expired");
          }

          const { namespace, address } = parsed;
          const chain = options.chains[namespace];
          if (
            !chain ||
            normalizeDomain(parsed.domain) !== normalizeDomain(options.domain) ||
            parsed.version !== "1" ||
            !ADDRESSES[namespace].test(address) ||
            !CHAIN_REFERENCES[namespace].test(parsed.chainId)
          ) {
            unauthorized("SIWX message does not match the expected domain, chain, or address");
          }
          const now = Date.now();
          if (parsed.expirationTime !== undefined) {
            const expiresAt = Date.parse(parsed.expirationTime);
            if (Number.isNaN(expiresAt) || now >= expiresAt) {
              unauthorized("SIWX message has expired");
            }
          }
          if (parsed.notBefore !== undefined) {
            const notBefore = Date.parse(parsed.notBefore);
            if (Number.isNaN(notBefore) || now < notBefore) {
              unauthorized("SIWX message is not yet valid");
            }
          }

          const chainId = `${namespace}:${parsed.chainId}`;
          const signer = { namespace, address, chainId };
          const verified = await chain
            .verifyMessage({ ...signer, message, signature })
            .catch(() => false);
          if (!verified) {
            unauthorized("SIWX signature is invalid");
          }

          const accountId = siwxAccountId(namespace, address);
          const account = await ctx.context.internalAdapter.findAccountByKey({
            providerId: namespace,
            accountId,
          });
          let user = account
            ? await ctx.context.internalAdapter.findUserById(account.userId)
            : null;
          if (!user) {
            user = await ctx.context.internalAdapter.createUser(
              {
                name: accountId,
                email: `${accountId}@${options.emailDomainName ?? "siwx.invalid"}`,
                emailVerified: false,
                image: "",
                ...(await options.userData?.(signer)),
              },
              { method: "siwx" },
            );
            await ctx.context.internalAdapter.createAccount({
              userId: user.id,
              providerId: namespace,
              accountId,
            });
          }

          const knownChain = await ctx.context.adapter.findOne({
            model: "walletAddress",
            where: [
              { field: "userId", value: user.id },
              { field: "chainId", value: chainId },
            ],
          });
          if (!knownChain) {
            await ctx.context.adapter.create({
              model: "walletAddress",
              data: { userId: user.id, address, chainId, createdAt: new Date() },
            });
          }

          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              message: "Session could not be created",
            });
          }
          await setSessionCookie(ctx, { session, user });

          return ctx.json({ token: session.token, user: { id: user.id, address, chainId } });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
