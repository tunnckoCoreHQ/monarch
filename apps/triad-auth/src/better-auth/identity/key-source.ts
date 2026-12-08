import { secp256k1 } from "@noble/curves/secp256k1.js";
import { base64urlnopad } from "@scure/base";
import { keySource, type KeyVerifier } from "@tunnckocore/better-auth-key-source";

import type { TriadEnv } from "../env";
import { accountSubject, providerSubject } from "./subjects";

const verifySecp256k1: KeyVerifier = ({ publicKey, message, signature }) => {
  if (
    publicKey.kty !== "EC" ||
    publicKey.crv !== "secp256k1" ||
    Object.keys(publicKey).length !== 4 ||
    typeof publicKey.x !== "string" ||
    typeof publicKey.y !== "string"
  ) {
    return false;
  }

  const x = base64urlnopad.decode(publicKey.x);
  const y = base64urlnopad.decode(publicKey.y);
  if (x.length !== 32 || y.length !== 32) {
    return false;
  }
  const point = new Uint8Array(65);
  point[0] = 4;
  point.set(x, 1);
  point.set(y, 33);

  return secp256k1.verify(signature, message, point, { format: "compact", lowS: true });
};

export function createKeySourceAuthentication(env: TriadEnv) {
  return keySource({
    domain: new URL(env.AUTH_ORIGIN).host,
    verifiers: new Map([["secp256k1", verifySecp256k1]]),
    userData: async (accountId) => {
      const [providerSub, accountSub] = await Promise.all([
        providerSubject(env.IDENTIFIER_SECRET, "key", accountId),
        accountSubject(env.IDENTIFIER_SECRET, "key", accountId),
      ]);

      return { name: accountSub, provider: "key", providerSub };
    },
  });
}
