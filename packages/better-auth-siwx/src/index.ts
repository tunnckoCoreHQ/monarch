import type { BetterAuthPlugin, GenericEndpointContext, User } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  sendVerificationEmailFn,
  sessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as z from "zod";

import { type ChainNamespace, parseSiwxMessage, type SiwxMessage } from "./message";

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
  verifyMessage: (args: SiwxVerifyArgs) => Promise<string | false>;
}

export interface SiwxOptions {
  domain: string;
  chains: Partial<Record<ChainNamespace, SiwxChain>>;
  getNonce?: () => Promise<string>;
  emailDomainName?: string;
  email?: "none" | "optional" | "required";
  link?: boolean;
  userData?: (signer: SiwxSigner) => Promise<Partial<User> & Record<string, unknown>>;
}

export interface Cacao {
  h: { t: "caip122" };
  p: {
    domain: string;
    iss: string;
    aud: string;
    version: string;
    nonce: string;
    iat: string;
    nbf?: string;
    exp?: string;
    statement?: string;
    requestId?: string;
    resources?: string[];
  };
  s: { t: string; s: string };
}

interface VerifiedSigner extends SiwxSigner {
  accountId: string;
  cacao: Cacao;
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
const SIGNED_MESSAGE = z.object({ message: z.string().min(1), signature: z.string().min(1) });

export function siwxAccountId(namespace: ChainNamespace, address: string): string {
  if (namespace === "eip155" || (namespace === "bip122" && /^(?:bc|tb|bcrt)1/i.test(address))) {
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

const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

function timeOf(value: string): number {
  const match = RFC3339.exec(value);
  if (!match) {
    return Number.NaN;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));

  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? Date.parse(value)
    : Number.NaN;
}

function randomNonce(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function createCacao(
  message: SiwxMessage,
  issuedAt: string,
  type: string,
  signature: string,
): Cacao {
  return {
    h: { t: "caip122" },
    p: {
      domain: message.domain,
      iss: `did:pkh:${message.namespace}:${message.chainId}:${message.address}`,
      aud: message.uri,
      version: message.version,
      nonce: message.nonce,
      iat: issuedAt,
      ...(message.notBefore === undefined ? {} : { nbf: message.notBefore }),
      ...(message.expirationTime === undefined ? {} : { exp: message.expirationTime }),
      ...(message.statement === undefined ? {} : { statement: message.statement }),
      ...(message.requestId === undefined ? {} : { requestId: message.requestId }),
      ...(message.resources === undefined ? {} : { resources: message.resources }),
    },
    s: { t: type, s: signature },
  };
}

async function verifySignedMessage(
  ctx: GenericEndpointContext,
  options: SiwxOptions,
  message: string,
  signature: string,
): Promise<VerifiedSigner> {
  const parsed = parseSiwxMessage(message);
  if (!parsed || !NONCE.test(parsed.nonce)) {
    unauthorized("SIWX message is invalid");
  }
  if (
    !(await ctx.context.internalAdapter.consumeVerificationValue(`${NONCE_PREFIX}${parsed.nonce}`))
  ) {
    unauthorized("SIWX nonce is invalid or expired");
  }

  const { namespace, address, issuedAt } = parsed;
  const chain = options.chains[namespace];
  if (
    !chain ||
    normalizeDomain(parsed.domain) !== normalizeDomain(options.domain) ||
    parsed.version !== "1" ||
    !ADDRESSES[namespace].test(address) ||
    !CHAIN_REFERENCES[namespace].test(parsed.chainId) ||
    issuedAt === undefined ||
    Number.isNaN(timeOf(issuedAt))
  ) {
    unauthorized("SIWX message does not match the expected domain, chain, or address");
  }

  const now = Date.now();
  const expiresAt = parsed.expirationTime === undefined ? Infinity : timeOf(parsed.expirationTime);
  if (Number.isNaN(expiresAt) || now >= expiresAt) {
    unauthorized("SIWX message has expired");
  }
  const notBefore = parsed.notBefore === undefined ? -Infinity : timeOf(parsed.notBefore);
  if (Number.isNaN(notBefore) || now < notBefore) {
    unauthorized("SIWX message is not yet valid");
  }

  const chainId = `${namespace}:${parsed.chainId}`;
  const signatureType = await chain
    .verifyMessage({ namespace, address, chainId, message, signature })
    .catch(() => false as const);
  if (!signatureType) {
    unauthorized("SIWX signature is invalid");
  }

  return {
    namespace,
    address,
    chainId,
    accountId: siwxAccountId(namespace, address),
    cacao: createCacao(parsed, issuedAt, signatureType, signature),
  };
}

async function recordChain(ctx: GenericEndpointContext, userId: string, signer: VerifiedSigner) {
  const known = await ctx.context.adapter.findOne({
    model: "walletAddress",
    where: [
      { field: "userId", value: userId },
      { field: "address", value: signer.accountId },
      { field: "chainId", value: signer.chainId },
    ],
  });
  if (!known) {
    await ctx.context.adapter.create({
      model: "walletAddress",
      data: { userId, address: signer.accountId, chainId: signer.chainId, createdAt: new Date() },
    });
  }
}

async function createWalletUser(
  ctx: GenericEndpointContext,
  options: SiwxOptions,
  signer: VerifiedSigner,
  email: string | undefined,
): Promise<User> {
  const mode = options.email ?? "none";
  if (mode === "required" && email === undefined) {
    throw new APIError("BAD_REQUEST", { message: "An email is required for a new wallet account" });
  }
  if (email !== undefined && (await ctx.context.internalAdapter.findUserByEmail(email))) {
    throw new APIError("BAD_REQUEST", { message: "This email belongs to another account" });
  }

  const user = await ctx.context.internalAdapter.createUser(
    {
      name: signer.accountId,
      email: email ?? `${signer.accountId}@${options.emailDomainName ?? "siwx.invalid"}`,
      emailVerified: false,
      image: "",
      ...(await options.userData?.({
        namespace: signer.namespace,
        address: signer.address,
        chainId: signer.chainId,
      })),
    },
    { method: "siwx" },
  );
  try {
    await ctx.context.internalAdapter.createAccount({
      userId: user.id,
      providerId: signer.namespace,
      accountId: signer.accountId,
    });
  } catch {
    await ctx.context.internalAdapter.deleteUser(user.id);
    throw new APIError("CONFLICT", {
      message: "This wallet signed in at the same time; try again",
    });
  }
  if (email !== undefined && ctx.context.options.emailVerification?.sendVerificationEmail) {
    await sendVerificationEmailFn(ctx, user);
  }

  return user;
}

export const siwx = (options: SiwxOptions): BetterAuthPlugin => {
  const verifyBody =
    (options.email ?? "none") === "none"
      ? SIGNED_MESSAGE.strict()
      : SIGNED_MESSAGE.extend({ email: z.email().toLowerCase().optional() }).strict();

  return {
    id: "siwx",
    schema: {
      account: {
        fields: {},
        indexes: [{ fields: ["providerId", "accountId"], unique: true }],
      },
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
        { method: "POST", body: verifyBody, requireRequest: true },
        async (ctx) => {
          const { message, signature } = ctx.body;
          const email: unknown = Reflect.get(ctx.body, "email");
          const signer = await verifySignedMessage(ctx, options, message, signature);
          const account = await ctx.context.internalAdapter.findAccountByKey({
            providerId: signer.namespace,
            accountId: signer.accountId,
          });
          const user =
            (account && (await ctx.context.internalAdapter.findUserById(account.userId))) ||
            (await createWalletUser(
              ctx,
              options,
              signer,
              typeof email === "string" ? email : undefined,
            ));
          await recordChain(ctx, user.id, signer);

          const session = await ctx.context.internalAdapter.createSession(user.id);
          if (!session) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              message: "Session could not be created",
            });
          }
          await setSessionCookie(ctx, { session, user });

          return ctx.json({
            token: session.token,
            user: { id: user.id, address: signer.address, chainId: signer.chainId },
            cacao: signer.cacao,
          });
        },
      ),
      linkSiwxWallet: createAuthEndpoint(
        "/siwx/link",
        {
          method: "POST",
          body: SIGNED_MESSAGE.strict(),
          use: [sessionMiddleware],
          requireRequest: true,
        },
        async (ctx) => {
          if (!options.link) {
            throw new APIError("NOT_FOUND", { message: "Wallet linking is disabled" });
          }
          const { message, signature } = ctx.body;
          const userId = ctx.context.session.user.id;
          const signer = await verifySignedMessage(ctx, options, message, signature);
          const account = await ctx.context.internalAdapter.findAccountByKey({
            providerId: signer.namespace,
            accountId: signer.accountId,
          });
          if (account && account.userId !== userId) {
            throw new APIError("BAD_REQUEST", {
              message: "This wallet belongs to another account",
            });
          }
          if (!account) {
            await ctx.context.internalAdapter
              .createAccount({ userId, providerId: signer.namespace, accountId: signer.accountId })
              .catch(() => {
                throw new APIError("BAD_REQUEST", {
                  message: "This wallet belongs to another account",
                });
              });
          }
          await recordChain(ctx, userId, signer);

          return ctx.json({
            user: { id: userId, address: signer.address, chainId: signer.chainId },
            cacao: signer.cacao,
          });
        },
      ),
    },
  };
};
