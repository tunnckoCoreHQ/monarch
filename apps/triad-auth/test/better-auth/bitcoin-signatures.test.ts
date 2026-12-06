import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64 } from "@scure/base";
import { CompactSize, RawWitness, Transaction, p2pkh, p2sh, p2tr, p2wpkh } from "@scure/btc-signer";
import { describe, expect, it } from "vitest";

import {
  signPrfWallet,
  verifyBitcoinMessage,
  verifyPrfWalletSignature,
  verifySolanaMessage,
} from "../../src/better-auth/wallet/signatures";

type AddressType = "p2pkh" | "p2sh-p2wpkh" | "p2wpkh" | "p2tr";

const textEncoder = new TextEncoder();
const privateKey = secp256k1.utils.randomSecretKey();
const publicKey = secp256k1.getPublicKey(privateKey, true);
const message = "Sign in to triad-auth";

function payment(type: AddressType) {
  if (type === "p2pkh") {
    return p2pkh(publicKey);
  }
  if (type === "p2sh-p2wpkh") {
    return p2sh(p2wpkh(publicKey));
  }
  if (type === "p2wpkh") {
    return p2wpkh(publicKey);
  }

  return p2tr(publicKey.slice(1));
}

function signedToSign(type: AddressType, signedMessage: string): Transaction {
  const spend = payment(type);
  const messageHash = schnorr.utils.taggedHash(
    "BIP0322-signed-message",
    textEncoder.encode(signedMessage),
  );
  const toSpend = new Transaction({ version: 0, allowUnknownVersion: true });
  toSpend.addOutput({ amount: 0n, script: spend.script });
  toSpend.addInput({
    txid: new Uint8Array(32),
    index: 0xffff_ffff,
    sequence: 0,
    finalScriptSig: Uint8Array.of(0, 32, ...messageHash),
  });
  const toSign = new Transaction({
    version: 0,
    allowUnknownVersion: true,
    allowUnknownOutputs: true,
    allowLegacyWitnessUtxo: true,
  });
  toSign.addInput({
    txid: toSpend.id,
    index: 0,
    sequence: 0,
    witnessUtxo: { amount: 0n, script: spend.script },
    ...(type === "p2sh-p2wpkh" ? { redeemScript: p2wpkh(publicKey).script } : {}),
    ...(type === "p2tr" ? { tapInternalKey: publicKey.slice(1) } : {}),
  });
  toSign.addOutput({ amount: 0n, script: Uint8Array.of(0x6a) });
  toSign.signIdx(privateKey, 0);
  toSign.finalizeIdx(0);

  return toSign;
}

function signSimple(type: AddressType, signedMessage: string): string {
  const witness = signedToSign(type, signedMessage).getInput(0).finalScriptWitness ?? [];

  return base64.encode(RawWitness.encode(witness));
}

function signFull(type: AddressType, signedMessage: string): string {
  return base64.encode(signedToSign(type, signedMessage).toBytes(true, true));
}

function signBip137(
  type: Exclude<AddressType, "p2tr">,
  signedMessage: string,
  isCompressed = true,
): string {
  const messageBytes = textEncoder.encode(signedMessage);
  const digest = sha256(
    sha256(
      Uint8Array.of(
        ...textEncoder.encode("\x18Bitcoin Signed Message:\n"),
        ...CompactSize.encode(BigInt(messageBytes.length)),
        ...messageBytes,
      ),
    ),
  );
  const recovered = secp256k1.sign(digest, privateKey, { prehash: false, format: "recovered" });
  const base = { p2pkh: isCompressed ? 31 : 27, "p2sh-p2wpkh": 35, p2wpkh: 39 }[type];

  return base64.encode(Uint8Array.of(base + (recovered[0] ?? 0), ...recovered.slice(1)));
}

const tamperedCases = [
  ["simple", "p2wpkh", (signedMessage: string) => signSimple("p2wpkh", signedMessage)],
  ["full", "p2tr", (signedMessage: string) => signFull("p2tr", signedMessage)],
  ["full", "p2pkh", (signedMessage: string) => signFull("p2pkh", signedMessage)],
  ["BIP-137", "p2sh-p2wpkh", (signedMessage: string) => signBip137("p2sh-p2wpkh", signedMessage)],
] as const;

describe("verifyBitcoinMessage", () => {
  it.each(["p2sh-p2wpkh", "p2wpkh", "p2tr"] as const)(
    "verifies a BIP-322 simple signature for %s",
    (type) => {
      const signature = signSimple(type, message);

      expect(verifyBitcoinMessage(payment(type).address, signature, message, "mainnet")).toBe(true);
      expect(
        verifyBitcoinMessage(payment(type).address, `smp${signature}`, message, "mainnet"),
      ).toBe(true);
    },
  );

  it.each(["p2pkh", "p2sh-p2wpkh", "p2wpkh", "p2tr"] as const)(
    "verifies a BIP-322 full signature for %s",
    (type) => {
      const signature = signFull(type, message);

      expect(verifyBitcoinMessage(payment(type).address, signature, message, "mainnet")).toBe(true);
      expect(
        verifyBitcoinMessage(payment(type).address, `ful${signature}`, message, "mainnet"),
      ).toBe(true);
    },
  );

  it.each(["p2pkh", "p2sh-p2wpkh", "p2wpkh"] as const)(
    "verifies a BIP-137 signature for %s",
    (type) => {
      expect(
        verifyBitcoinMessage(payment(type).address, signBip137(type, message), message, "mainnet"),
      ).toBe(true);
    },
  );

  it("verifies a BIP-137 signature from an uncompressed P2PKH key", () => {
    const address = p2pkh(secp256k1.getPublicKey(privateKey, false)).address;

    expect(
      verifyBitcoinMessage(address, signBip137("p2pkh", message, false), message, "mainnet"),
    ).toBe(true);
  });

  it.each(tamperedCases)("rejects a %s %s signature for another message", (_format, type, sign) => {
    const signature = sign("Another message");

    expect(verifyBitcoinMessage(payment(type).address, signature, message, "mainnet")).toBe(false);
  });

  it.each(tamperedCases)("rejects a %s %s signature for another address", (_format, type, sign) => {
    const otherPublicKey = secp256k1.getPublicKey(secp256k1.utils.randomSecretKey(), true);
    const otherAddress = {
      p2pkh: p2pkh(otherPublicKey).address,
      "p2sh-p2wpkh": p2sh(p2wpkh(otherPublicKey)).address,
      p2wpkh: p2wpkh(otherPublicKey).address,
      p2tr: p2tr(otherPublicKey.slice(1)).address,
    }[type];

    expect(verifyBitcoinMessage(otherAddress, sign(message), message, "mainnet")).toBe(false);
  });

  it("rejects a mainnet address checked against testnet", () => {
    const signature = signSimple("p2wpkh", message);

    expect(verifyBitcoinMessage(payment("p2wpkh").address, signature, message, "testnet")).toBe(
      false,
    );
  });

  it.each([
    [
      "",
      "AkcwRAIgM2gBAQqvZX15ZiysmKmQpDrG83avLIT492QBzLnQIxYCIBaTpOaD20qRlEylyxFSeEA2ba9YOixpX8z46TSDtS40ASECx/EgAxlkQpQ9hYjgGu6EBCPMVPwVIVJqO4XCsMvViHI=",
    ],
    [
      "",
      "smpAkgwRQIhAPkJ1Q4oYS0htvyuSFHLxRQpFAY56b70UvE7Dxazen0ZAiAtZfFz1S6T6I23MWI2lK/pcNTWncuyL8UL+oMdydVgzAEhAsfxIAMZZEKUPYWI4BruhAQjzFT8FSFSajuFwrDL1Yhy",
    ],
    [
      "Hello World",
      "AkcwRAIgZRfIY3p7/DoVTty6YZbWS71bc5Vct9p9Fia83eRmw2QCICK/ENGfwLtptFluMGs2KsqoNSk89pO7F29zJLUx9a/sASECx/EgAxlkQpQ9hYjgGu6EBCPMVPwVIVJqO4XCsMvViHI=",
    ],
    [
      "Hello World",
      "smpAkgwRQIhAOzyynlqt93lOKJr+wmmxIens//zPzl9tqIOua93wO6MAiBi5n5EyAcPScOjf1lAqIUIQtr3zKNeavYabHyR8eGhowEhAsfxIAMZZEKUPYWI4BruhAQjzFT8FSFSajuFwrDL1Yhy",
    ],
  ])("verifies the official BIP-322 P2WPKH vector for %j", (signedMessage, signature) => {
    const address = "bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l";

    expect(verifyBitcoinMessage(address, signature, signedMessage, "mainnet")).toBe(true);
    expect(verifyBitcoinMessage(address, signature, `${signedMessage}!`, "mainnet")).toBe(false);
  });

  it.each([
    [
      "13vU5PUSuArDXJdCWZvUFEbgJ2wcmtSJWn",
      "MOISC5NCQ42ADH2SUXLELUJOWH",
      "fulAgAAAAGn3Z6t/gsHNyHdgZTOVro0Hej+qbd/ilU1ACalKoHX3gAAAABqRzBEAiB+8t/tm8Jm6zYv9JGZZVlAUjmqg7ZglIA39U+bim8EKQIgDv3E5cHOagN+xYgN3ZQjTYlAJp/WyslwJWuFP1TmM3IBIQJcPK2h9SY+Ki1oussvHnMdFAhJgsYBFPl+rNcMv9P1ROAHAAABAAAAAAAAAAABauAHAAA=",
    ],
    [
      "32Utb7Seg6EXq7UesMNJXhQ1gdohYNyzQ9",
      "EMYGZHEY3LIANYKCR7XJF3NMFQ",
      "fulAgAAAAABAe5xLNMlYQH4OGjJ3h4lqQaVp0Cic7mwxkvyWswqFMXeAAAAABcWABSy/hpDH/KLAi4x25Tmb2UaO1xtWeAHAAABAAAAAAAAAAABagJHMEQCIDEleqb0n1R5c21TGkWRXNFae98wbwI0QOyh/YmRuQX1AiAcv1MhyTzPOVgZ1VIwuu0tDxrVJUHK8lhOUOXpsZnGwwEhAsjeDEoWX8hvEC8A/692yGQsPh6JBO8Zf4aITEQsKAcJ4AcAAA==",
    ],
    [
      "bc1qrqtlzcq86850yzgsyq9sssawx2qxlx5yq3xpkd",
      "KLE5MMJBTNF4AVZXIO3GIL5UWF",
      "fulAgAAAAABAUrfzHHOLAKmgCIFSTT3krp+cQxj1BDPBN4GBg3tRmFXAAAAAADgBwAAAQAAAAAAAAAAAWoCSDBFAiEAjYj85zyhQKa9DbMO0reDwdhkNwKJkF3q2qFcijXDgMUCIAaQ75s3fwqrCeYIUJugLvhxZFxQIVquGN90vIKCW3QLASEDMurnDzvc0zABUwVwCADfGXoDx/M3SQnYt7e3IHDoU3PgBwAA",
    ],
    [
      "bc1pve87s3l2levjmhetzr2f9xvep3y266xty0hnefmyv8tkxc3e4qssll2kdu",
      "XQMVC3YR6AOGZIHLSUQ2NSSBI2",
      "fulAgAAAAABAROFPNY6Zt8hFK0YQq5Wb6wk/CnUYEPtQ0HTHDyzNROrAAAAAADgBwAAAQAAAAAAAAAAAWoBQNRdLOo5XZY0SBqAsLZNr/z3Bqrmo3OxVn7e4tD/OOD4H9U/L1unq5Nmdz+S1w7SHtt46bFwnd8xnRVan8BofFfgBwAA",
    ],
  ])("verifies the official BIP-322 full vector for %s", (address, signedMessage, signature) => {
    expect(verifyBitcoinMessage(address, signature, signedMessage, "mainnet")).toBe(true);
    expect(verifyBitcoinMessage(address, signature, `${signedMessage}!`, "mainnet")).toBe(false);
  });
});

describe("derived wallet and Solana checks", () => {
  it("refuses a derived Bitcoin address of another profile's type", async () => {
    const segwit = await signPrfWallet(
      new Uint8Array(32).fill(9),
      "bitcoin-native-segwit-mainnet",
      0,
      message,
    );
    const taproot = await signPrfWallet(
      new Uint8Array(32).fill(9),
      "bitcoin-taproot-mainnet",
      0,
      message,
    );

    await expect(
      verifyPrfWalletSignature(
        "bitcoin-native-segwit-mainnet",
        segwit.address,
        segwit.signature,
        message,
      ),
    ).resolves.toBe(true);
    await expect(
      verifyPrfWalletSignature(
        "bitcoin-taproot-mainnet",
        segwit.address,
        segwit.signature,
        message,
      ),
    ).resolves.toBe(false);
    await expect(
      verifyPrfWalletSignature(
        "bitcoin-native-segwit-mainnet",
        taproot.address,
        taproot.signature,
        message,
      ),
    ).resolves.toBe(false);
  });

  it("refuses the forgeable all-zero Solana key and signature", () => {
    expect(verifySolanaMessage("11111111111111111111111111111111", "1".repeat(64), message)).toBe(
      false,
    );
  });
});
