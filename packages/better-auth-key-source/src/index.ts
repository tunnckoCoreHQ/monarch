import { getCurrentAdapter, runWithTransaction } from "@better-auth/core/context";
import { base64urlnopad, hex } from "@scure/base";
import type {
  BetterAuthPlugin,
  DBTransactionAdapter,
  GenericEndpointContext,
  User,
} from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as z from "zod";

import {
  canonicalKeyDocument,
  eventSchema,
  inceptionSchema,
  type KeyEvent,
  keyAlgorithm,
  keyDocumentBytes,
  keyDocumentDigest,
  keyEventDigestSchema,
  type KeyVerifier,
  laterEventSchema,
  signInMessageSchema,
  signatureSchema,
  verifyWebCrypto,
} from "./protocol";

export {
  canonicalKeyDocument,
  type KeyEvent,
  type KeySignInMessage,
  type KeyVerifier,
  keyDocumentBytes,
  keyDocumentDigest,
  keyEventDigestSchema,
  publicKeyDigestSchema,
  type PublicKey,
  publicKeySchema,
} from "./protocol";

export interface KeySourceOptions {
  domain: string;
  verifiers?: ReadonlyMap<string, KeyVerifier>;
  userData?: (accountId: KeyEventDigest) => Promise<Partial<User> & Record<string, unknown>>;
}

type KeyEventDigest = z.infer<typeof keyEventDigestSchema>;
const NONCE_TTL_MS = 5 * 60 * 1000;
const NONCE_PREFIX = "key-source:";
const signedInception = z.strictObject({ event: inceptionSchema, signature: signatureSchema });
const signInFields = {
  message: signInMessageSchema.omit({ accountId: true }),
  signature: signatureSchema,
};
const signInBody = z.union([
  z.strictObject({ ...signInFields, accountId: keyEventDigestSchema }),
  z.strictObject({ ...signInFields, inception: signedInception }),
]);
const appendBody = z.strictObject({
  accountId: keyEventDigestSchema,
  event: laterEventSchema,
  signature: signatureSchema,
});

function unauthorized(message: string): never {
  throw new APIError("UNAUTHORIZED", { message });
}

function refuseKeySourceDeletion(user: Record<string, unknown> | null) {
  if (typeof user?.keySourceId === "string") {
    throw new APIError("FORBIDDEN", { message: "Key Identity Sources use signed deactivation" });
  }
}

async function verifySignature(
  options: KeySourceOptions,
  input: {
    publicKey: KeyEvent["publicKey"];
    message: Uint8Array<ArrayBuffer>;
    signature: string;
  },
) {
  const verifier = options.verifiers?.get(keyAlgorithm(input.publicKey)) ?? verifyWebCrypto;
  let valid: boolean;
  try {
    const signature = new Uint8Array(base64urlnopad.decode(input.signature));
    valid =
      base64urlnopad.encode(signature) === input.signature &&
      (await verifier({ ...input, signature }));
  } catch {
    valid = false;
  }
  if (!valid) {
    unauthorized("Key signature is invalid");
  }
}

async function findHead(ctx: GenericEndpointContext, accountId: KeyEventDigest) {
  const adapter = await getCurrentAdapter(ctx.context.adapter);
  const [head] = await adapter.findMany<{ event: string; digest: string }>({
    model: "keyEvent",
    where: [{ field: "accountId", value: accountId }],
    sortBy: { field: "sequence", direction: "desc" },
    limit: 1,
  });

  return (
    head && {
      event: eventSchema.parse(JSON.parse(head.event)),
      digest: keyEventDigestSchema.parse(head.digest),
    }
  );
}

async function findOwner(ctx: GenericEndpointContext, accountId: KeyEventDigest) {
  return ctx.context.adapter.findOne<User>({
    model: "user",
    where: [{ field: "keySourceId", value: accountId }],
  });
}

async function createOwner(
  ctx: GenericEndpointContext,
  options: KeySourceOptions,
  accountId: KeyEventDigest,
) {
  const userData = await options.userData?.(accountId);
  try {
    return await ctx.context.internalAdapter.createUser(
      {
        name: accountId,
        email: `${accountId}@key-source.invalid`,
        emailVerified: false,
        ...userData,
        keySourceId: accountId,
      },
      { method: "key-source" },
    );
  } catch (error) {
    const owner = await findOwner(ctx, accountId);
    if (!owner) {
      throw error;
    }

    return owner;
  }
}

function withKeySourceWrite<Result>(
  ctx: GenericEndpointContext,
  accountId: KeyEventDigest,
  write: (adapter: DBTransactionAdapter) => Promise<Result>,
) {
  return runWithTransaction(ctx.context.adapter, async () => {
    const adapter = await getCurrentAdapter(ctx.context.adapter);
    await adapter.updateMany({
      model: "keyEvent",
      where: [
        { field: "accountId", value: accountId },
        { field: "sequence", value: 0 },
      ],
      update: { digest: accountId },
    });

    return write(adapter);
  });
}

async function appendEvent(
  ctx: GenericEndpointContext,
  {
    accountId,
    event,
    signature,
    userId,
  }: {
    accountId: KeyEventDigest;
    event: KeyEvent;
    signature: string;
    userId: string;
  },
) {
  const digest = await keyDocumentDigest(event);
  const data = {
    accountId,
    sequence: event.sequence,
    event: canonicalKeyDocument(event),
    digest,
    signature,
  };
  try {
    if (event.kind === "inception") {
      await ctx.context.adapter.create({ model: "keyEvent", data });
    } else {
      await withKeySourceWrite(ctx, accountId, async (adapter) => {
        await adapter.create({ model: "keyEvent", data });
        if (event.kind === "deactivation") {
          await ctx.context.internalAdapter.deleteUserSessions(userId);
        }
      });
    }
  } catch (error) {
    const head = await findHead(ctx, accountId);
    if (!head || head.event.sequence < event.sequence) {
      throw error;
    }
    if (event.kind === "inception" && head.digest === digest) {
      return digest;
    }
    throw new APIError("CONFLICT", { message: "The Key Event Log has advanced" });
  }

  return digest;
}

export const keySource = (options: KeySourceOptions): BetterAuthPlugin => ({
  id: "key-source",
  schema: {
    user: {
      fields: {
        keySourceId: {
          type: "string",
          required: false,
          unique: true,
          input: false,
          returned: false,
        },
      },
    },
    keyEvent: {
      fields: {
        accountId: { type: "string", required: true },
        sequence: { type: "number", required: true },
        event: { type: "string", required: true },
        digest: { type: "string", required: true },
        signature: { type: "string", required: true },
      },
      indexes: [{ fields: ["accountId", "sequence"], unique: true }],
    },
  },
  init: ({ options: authOptions }) => {
    if (authOptions.session?.cookieCache?.enabled || authOptions.secondaryStorage) {
      throw new Error("Key Source requires uncached database sessions for immediate deactivation");
    }

    return {
      options: {
        databaseHooks: {
          user: {
            delete: {
              before: async (user) => refuseKeySourceDeletion(user),
            },
          },
        },
      },
    };
  },
  hooks: {
    before: [
      {
        matcher: ({ path }) => path === "/delete-user" || path === "/delete-user/callback",
        handler: createAuthMiddleware(async (ctx) => {
          const session = await getSessionFromCtx(ctx);
          if (session) {
            refuseKeySourceDeletion(
              await ctx.context.internalAdapter.findUserById(session.user.id),
            );
          }
        }),
      },
    ],
  },
  endpoints: {
    getKeySourceNonce: createAuthEndpoint(
      "/key-source/nonce",
      { method: "POST", body: z.strictObject({}).optional() },
      async (ctx) => {
        const nonce = hex.encode(crypto.getRandomValues(new Uint8Array(16)));
        await ctx.context.internalAdapter.createVerificationValue({
          identifier: NONCE_PREFIX + nonce,
          value: nonce,
          expiresAt: new Date(Date.now() + NONCE_TTL_MS),
        });

        return ctx.json({ nonce });
      },
    ),
    signInKeySource: createAuthEndpoint(
      "/key-source/sign-in",
      { method: "POST", body: signInBody, requireRequest: true },
      async (ctx) => {
        const { message, signature } = ctx.body;
        const inception = "inception" in ctx.body ? ctx.body.inception : undefined;
        const now = Date.now();
        const issuedAt = Date.parse(message.issuedAt);
        if (
          message.domain !== options.domain ||
          !(issuedAt <= now && issuedAt > now - NONCE_TTL_MS)
        ) {
          unauthorized("Key sign-in domain or timestamp is invalid");
        }

        const accountId =
          "accountId" in ctx.body
            ? ctx.body.accountId
            : await keyDocumentDigest(ctx.body.inception.event);
        const head = await findHead(ctx, accountId);
        if (head?.event.kind === "deactivation") {
          unauthorized("The Key Identity Source is deactivated");
        }
        const event = head?.event ?? inception?.event;
        if (!event) {
          unauthorized("The Key Identity Source does not exist");
        }

        await verifySignature(options, {
          publicKey: event.publicKey,
          message: keyDocumentBytes({ ...message, accountId }),
          signature,
        });
        if (!head && inception) {
          if (
            (await keyDocumentDigest(inception.event.publicKey)) === inception.event.nextKeyDigest
          ) {
            unauthorized("Inception must commit to a different key");
          }
          await verifySignature(options, {
            publicKey: inception.event.publicKey,
            message: keyDocumentBytes(inception.event),
            signature: inception.signature,
          });
        }
        if (
          !(await ctx.context.internalAdapter.consumeVerificationValue(
            NONCE_PREFIX + message.nonce,
          ))
        ) {
          unauthorized("Key sign-in nonce is invalid or expired");
        }

        let owner = await findOwner(ctx, accountId);
        let digest = head?.digest;
        if (!head && inception) {
          owner ??= await createOwner(ctx, options, accountId);
          digest = await appendEvent(ctx, {
            accountId,
            event: inception.event,
            signature: inception.signature,
            userId: owner.id,
          });
        }
        if (!owner) {
          unauthorized("The Key Identity Source has no account");
        }

        const userId = owner.id;
        const session = await withKeySourceWrite(ctx, accountId, async () => {
          if ((await findHead(ctx, accountId))?.digest !== digest) {
            unauthorized("The Key Event Log has advanced");
          }
          const created = await ctx.context.internalAdapter
            .createSession(userId)
            .catch(async (error: unknown) => {
              if ((await findHead(ctx, accountId))?.event.kind === "deactivation") {
                unauthorized("The Key Identity Source is deactivated");
              }
              throw error;
            });
          if (!created) {
            throw new APIError("INTERNAL_SERVER_ERROR", {
              message: "Session could not be created",
            });
          }
          if ((await findHead(ctx, accountId))?.digest !== digest) {
            await ctx.context.internalAdapter.deleteSession(created.token);
            unauthorized("The Key Event Log has advanced");
          }

          return created;
        });

        await setSessionCookie(ctx, { session, user: owner });

        return ctx.json({ accountId, token: session.token, user: { id: owner.id } });
      },
    ),
    appendKeySourceEvent: createAuthEndpoint(
      "/key-source/event",
      { method: "POST", body: appendBody },
      async (ctx) => {
        const { accountId, event, signature } = ctx.body;
        const head = await findHead(ctx, accountId);
        if (!head || head.event.kind === "deactivation") {
          unauthorized("The Key Identity Source is unavailable");
        }
        if (
          event.sequence !== head.event.sequence + 1 ||
          event.previousEventDigest !== head.digest ||
          (await keyDocumentDigest(event.publicKey)) !== head.event.nextKeyDigest
        ) {
          unauthorized("The event does not extend the Key Event Log");
        }
        if (
          event.kind === "rotation" &&
          (event.nextKeyDigest === head.event.nextKeyDigest ||
            event.nextKeyDigest === (await keyDocumentDigest(head.event.publicKey)))
        ) {
          unauthorized("Rotation must commit to a new key");
        }
        await verifySignature(options, {
          publicKey: event.publicKey,
          message: keyDocumentBytes(event),
          signature,
        });

        const owner = await findOwner(ctx, accountId);
        if (!owner) {
          unauthorized("The Key Identity Source has no account");
        }
        const digest = await appendEvent(ctx, { accountId, event, signature, userId: owner.id });

        return ctx.json({ accountId, digest, sequence: event.sequence });
      },
    ),
  },
});
