import { base64urlnopad, hex } from "@scure/base";
import * as z from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const keyEventDigestSchema = digest.brand<"KeyEventDigest">();
export const publicKeyDigestSchema = digest.brand<"PublicKeyDigest">();
export const nonceSchema = z.string().regex(/^[0-9a-f]{32}$/);
export const signatureSchema = z
  .string()
  .min(1)
  .max(8192)
  .regex(/^[A-Za-z0-9_-]+$/);

function publicKeyBytes(size: number) {
  return z
    .string()
    .length(Math.ceil((size * 4) / 3))
    .refine((value) => {
      try {
        return base64urlnopad.encode(base64urlnopad.decode(value)) === value;
      } catch {
        return false;
      }
    });
}

const coordinate = publicKeyBytes(32);
const builtInPublicKeys = new Map<string, z.ZodType>([
  ["Ed25519", z.strictObject({ kty: z.literal("OKP"), crv: z.literal("Ed25519"), x: coordinate })],
  [
    "P-256",
    z.strictObject({
      kty: z.literal("EC"),
      crv: z.literal("P-256"),
      x: coordinate,
      y: coordinate,
    }),
  ],
  [
    "ML-DSA-44",
    z.strictObject({
      kty: z.literal("AKP"),
      alg: z.literal("ML-DSA-44"),
      pub: publicKeyBytes(1312),
    }),
  ],
  [
    "ML-DSA-65",
    z.strictObject({
      kty: z.literal("AKP"),
      alg: z.literal("ML-DSA-65"),
      pub: publicKeyBytes(1952),
    }),
  ],
  [
    "ML-DSA-87",
    z.strictObject({
      kty: z.literal("AKP"),
      alg: z.literal("ML-DSA-87"),
      pub: publicKeyBytes(2592),
    }),
  ],
]);

const keyName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const privateFields = new Set(["d", "k", "priv", "p", "q", "dp", "dq", "qi", "oth"]);
const jwkSchema = z
  .object({ kty: keyName, crv: keyName.optional(), alg: keyName.optional() })
  .catchall(z.string().regex(/^[A-Za-z0-9_-]{1,8192}$/))
  .refine(
    (key) => key.kty !== "oct" && !Object.keys(key).some((field) => privateFields.has(field)),
  );
export type PublicKey = z.infer<typeof jwkSchema>;
export const publicKeySchema = jwkSchema.refine(
  (key) => builtInPublicKeys.get(keyAlgorithm(key))?.safeParse(key).success ?? true,
);

export const inceptionSchema = z.strictObject({
  kind: z.literal("inception"),
  sequence: z.literal(0),
  publicKey: publicKeySchema,
  nextKeyDigest: publicKeyDigestSchema,
});
const laterEventFields = {
  sequence: z.int().positive(),
  publicKey: publicKeySchema,
  previousEventDigest: keyEventDigestSchema,
};
export const laterEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("rotation"),
    ...laterEventFields,
    nextKeyDigest: publicKeyDigestSchema,
  }),
  z.strictObject({ kind: z.literal("deactivation"), ...laterEventFields }),
]);
export const eventSchema = z.union([inceptionSchema, laterEventSchema]);
export type KeyEvent = z.infer<typeof eventSchema>;

export const signInMessageSchema = z.strictObject({
  kind: z.literal("key-sign-in"),
  domain: z.string().regex(/^[\x21-\x7e]{1,255}$/),
  nonce: nonceSchema,
  issuedAt: z.iso.datetime(),
  accountId: keyEventDigestSchema,
});
export type KeySignInMessage = z.infer<typeof signInMessageSchema>;

export function canonicalKeyDocument(document: KeyEvent | KeySignInMessage | PublicKey): string {
  const members = Object.entries(document).toSorted(([a], [b]) => (a < b ? -1 : Number(a > b)));

  return `{${members
    .map(([name, value]) => {
      const encoded =
        typeof value === "object"
          ? canonicalKeyDocument(publicKeySchema.parse(value))
          : JSON.stringify(value);

      return `${JSON.stringify(name)}:${encoded}`;
    })
    .join(",")}}`;
}

export function keyDocumentDigest(
  document: KeyEvent,
): Promise<z.infer<typeof keyEventDigestSchema>>;
export function keyDocumentDigest(
  document: PublicKey,
): Promise<z.infer<typeof publicKeyDigestSchema>>;
export async function keyDocumentDigest(document: KeyEvent | PublicKey) {
  const hash = await crypto.subtle.digest("SHA-256", keyDocumentBytes(document));
  const encoded = hex.encode(new Uint8Array(hash));

  return "kty" in document
    ? publicKeyDigestSchema.parse(encoded)
    : keyEventDigestSchema.parse(encoded);
}

export function keyDocumentBytes(document: KeyEvent | KeySignInMessage | PublicKey) {
  return new TextEncoder().encode(canonicalKeyDocument(document));
}

type VerifyKeyInput = {
  publicKey: PublicKey;
  message: Uint8Array<ArrayBuffer>;
  signature: Uint8Array<ArrayBuffer>;
};
export type KeyVerifier = (input: VerifyKeyInput) => boolean | Promise<boolean>;

export function keyAlgorithm(publicKey: PublicKey): string {
  const algorithm =
    publicKey.kty === "EC" || publicKey.kty === "OKP" ? publicKey.crv : publicKey.alg;

  return algorithm ?? publicKey.kty;
}

export async function verifyWebCrypto({ publicKey, message, signature }: VerifyKeyInput) {
  const name = keyAlgorithm(publicKey);
  switch (name) {
    case "P-256": {
      const key = await crypto.subtle.importKey(
        "jwk",
        publicKey,
        { name: "ECDSA", namedCurve: name },
        false,
        ["verify"],
      );

      return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, message);
    }
    case "Ed25519":
    case "ML-DSA-44":
    case "ML-DSA-65":
    case "ML-DSA-87": {
      const key = await crypto.subtle.importKey("jwk", publicKey, name, false, ["verify"]);

      return crypto.subtle.verify(name, key, signature, message);
    }
    default: {
      return false;
    }
  }
}
