import { ed25519 } from "@noble/curves/ed25519.js";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { base58, base64 } from "@scure/base";
import { HDKey } from "@scure/bip32";
import {
  Address,
  CompactSize,
  NETWORK,
  OutScript,
  RawTx,
  RawWitness,
  Script,
  TEST_NETWORK,
  Transaction,
  p2pkh,
  p2sh,
  p2tr,
  p2wpkh,
} from "@scure/btc-signer";
import { equalBytes } from "@scure/btc-signer/utils.js";
import { verifyMessage } from "viem";

import { concatenateBytes, uint32BigEndian } from "../../utils";
import { walletDerivationPath, walletProfile, type WalletProfileId } from "./profiles";

interface WalletSignature {
  address: string;
  signature: string;
}

const textEncoder = new TextEncoder();
const empty32 = new Uint8Array(32);

function slip10Ed25519(seed: Uint8Array, path: string): Uint8Array {
  const segments = path.split("/");
  if (
    segments[0] !== "m" ||
    segments.slice(1).some((segment) => !/^(0|[1-9][0-9]*)'$/.test(segment))
  ) {
    throw new Error("Solana derivation paths must contain only hardened indexes");
  }

  let material = hmac(sha512, textEncoder.encode("ed25519 seed"), seed);
  let privateKey = material.slice(0, 32);
  let chainCode = material.slice(32);
  material.fill(0);

  for (const segment of segments.slice(1)) {
    const index = Number(segment.slice(0, -1));
    if (!Number.isSafeInteger(index) || index < 0 || index >= 2 ** 31) {
      privateKey.fill(0);
      chainCode.fill(0);
      throw new Error("Solana derivation path index is invalid");
    }

    material = hmac(
      sha512,
      chainCode,
      concatenateBytes(Uint8Array.of(0), privateKey, uint32BigEndian(index + 2 ** 31)),
    );
    privateKey.fill(0);
    chainCode.fill(0);
    privateKey = material.slice(0, 32);
    chainCode = material.slice(32);
    material.fill(0);
  }

  chainCode.fill(0);

  return privateKey;
}

function bitcoinNetwork(network: "mainnet" | "testnet") {
  return network === "mainnet" ? NETWORK : TEST_NETWORK;
}

function bip322MessageHash(message: string): Uint8Array {
  return schnorr.utils.taggedHash("BIP0322-signed-message", textEncoder.encode(message));
}

function bip322ToSign(challengeScript: Uint8Array, message: string): Transaction {
  const messageHash = bip322MessageHash(message);
  const toSpend = new Transaction({ version: 0, allowUnknownVersion: true });
  toSpend.addOutput({ amount: 0n, script: challengeScript });
  toSpend.addInput({
    txid: empty32,
    index: 0xffff_ffff,
    sequence: 0,
    finalScriptSig: concatenateBytes(Uint8Array.of(0, 32), messageHash),
  });

  const toSign = new Transaction({
    version: 0,
    allowUnknownVersion: true,
    allowUnknownOutputs: true,
  });
  toSign.addInput({
    txid: toSpend.id,
    index: 0,
    sequence: 0,
    witnessUtxo: { amount: 0n, script: challengeScript },
  });
  toSign.addOutput({ amount: 0n, script: Uint8Array.of(0x6a) });

  return toSign;
}

function signBitcoin(
  privateKey: Uint8Array,
  profileId: WalletProfileId,
  message: string,
): WalletSignature {
  const profile = walletProfile(profileId);
  if (profile.chain !== "bitcoin") {
    throw new Error("Bitcoin wallet profile is invalid");
  }

  const network = bitcoinNetwork(profile.network);
  const publicKey = secp256k1.getPublicKey(privateKey, true);
  const payment =
    profile.addressType === "native-segwit"
      ? p2wpkh(publicKey, network)
      : p2tr(publicKey.slice(1), undefined, network);
  const toSign = bip322ToSign(payment.script, message);
  if (profile.addressType === "taproot") {
    toSign.updateInput(0, { tapInternalKey: publicKey.slice(1) });
  }
  toSign.signIdx(privateKey, 0);
  toSign.finalizeIdx(0);
  const witness = toSign.getInput(0).finalScriptWitness;
  if (!witness) {
    throw new Error("Bitcoin wallet signature was not finalized");
  }

  return { address: payment.address, signature: base64.encode(RawWitness.encode(witness)) };
}

type BitcoinAddress = ReturnType<ReturnType<typeof Address>["decode"]>;
type BitcoinVerifier = (bytes: Uint8Array, decoded: BitcoinAddress, message: string) => boolean;

const sighashAll = 1;
const opReturn = Uint8Array.of(0x6a);
const bitcoinMessagePrefix = textEncoder.encode("\x18Bitcoin Signed Message:\n");

function verifyBitcoinEcdsa(
  encodedSignature: Uint8Array | undefined,
  digest: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  if (!encodedSignature || encodedSignature.at(-1) !== sighashAll) {
    return false;
  }

  return secp256k1.verify(encodedSignature.slice(0, -1), digest, publicKey, {
    prehash: false,
    format: "der",
  });
}

function legacySighash(toSign: Transaction, challengeScript: Uint8Array): Uint8Array {
  const { txid, index, sequence } = toSign.getInput(0);
  if (!txid || index === undefined || sequence === undefined) {
    throw new Error("Bitcoin to_sign input is incomplete");
  }
  const unsigned = RawTx.encode({
    version: toSign.version,
    segwitFlag: false,
    inputs: [{ txid, index, sequence, finalScriptSig: challengeScript }],
    outputs: [{ amount: 0n, script: opReturn }],
    lockTime: toSign.lockTime,
  });

  return sha256(sha256(concatenateBytes(unsigned, Uint8Array.of(sighashAll, 0, 0, 0))));
}

function verifyBip322Spend(
  toSign: Transaction,
  scriptSig: Uint8Array,
  witness: Uint8Array[],
  decoded: BitcoinAddress,
): boolean {
  const challengeScript = OutScript.encode(decoded);

  if (decoded.type === "pkh") {
    const [encodedSignature, publicKey, ...rest] = Script.decode(scriptSig);
    if (
      witness.length > 0 ||
      rest.length > 0 ||
      !(encodedSignature instanceof Uint8Array) ||
      !(publicKey instanceof Uint8Array) ||
      !equalBytes(p2pkh(publicKey).hash, decoded.hash)
    ) {
      return false;
    }

    return verifyBitcoinEcdsa(encodedSignature, legacySighash(toSign, challengeScript), publicKey);
  }

  if (decoded.type === "tr") {
    const [encodedSignature] = witness;
    if (scriptSig.length > 0 || witness.length !== 1 || !encodedSignature) {
      return false;
    }
    const isDefault = encodedSignature.length === 64;
    if (!isDefault && (encodedSignature.length !== 65 || encodedSignature[64] !== sighashAll)) {
      return false;
    }
    const sighash = isDefault ? 0 : sighashAll;
    const digest = toSign.preimageWitnessV1(0, [challengeScript], sighash, [0n]);

    return schnorr.verify(encodedSignature.slice(0, 64), digest, decoded.pubkey);
  }

  if (decoded.type !== "wpkh" && decoded.type !== "sh") {
    return false;
  }
  const [encodedSignature, publicKey] = witness;
  if (witness.length !== 2 || !publicKey) {
    return false;
  }
  const payment = p2wpkh(publicKey);
  const isNested = decoded.type === "sh";
  const expectedScriptSig = isNested ? Script.encode([payment.script]) : new Uint8Array();
  const hash = isNested ? p2sh(payment).hash : payment.hash;
  if (!equalBytes(scriptSig, expectedScriptSig) || !equalBytes(hash, decoded.hash)) {
    return false;
  }
  const scriptCode = OutScript.encode({ type: "pkh", hash: payment.hash });
  const digest = toSign.preimageWitnessV0(0, scriptCode, sighashAll, 0n);

  return verifyBitcoinEcdsa(encodedSignature, digest, publicKey);
}

function verifyBip322Simple(bytes: Uint8Array, decoded: BitcoinAddress, message: string): boolean {
  const witness = RawWitness.decode(bytes);
  const publicKey = witness[1];
  const scriptSig =
    decoded.type === "sh" && publicKey
      ? Script.encode([p2wpkh(publicKey).script])
      : new Uint8Array();

  return verifyBip322Spend(
    bip322ToSign(OutScript.encode(decoded), message),
    scriptSig,
    witness,
    decoded,
  );
}

function verifyBip322Full(bytes: Uint8Array, decoded: BitcoinAddress, message: string): boolean {
  const toSpendTxid = bip322ToSign(OutScript.encode(decoded), message).getInput(0).txid;
  const toSign = Transaction.fromRaw(bytes, {
    allowUnknownVersion: true,
    allowUnknownOutputs: true,
  });
  const input = toSign.getInput(0);
  const output = toSign.getOutput(0);
  if (
    toSign.inputsLength !== 1 ||
    toSign.outputsLength !== 1 ||
    !toSpendTxid ||
    !input.txid ||
    !equalBytes(input.txid, toSpendTxid) ||
    input.index !== 0 ||
    output.amount !== 0n ||
    !output.script ||
    !equalBytes(output.script, opReturn)
  ) {
    return false;
  }

  return verifyBip322Spend(
    toSign,
    input.finalScriptSig ?? new Uint8Array(),
    input.finalScriptWitness ?? [],
    decoded,
  );
}

function verifyBip137(bytes: Uint8Array, decoded: BitcoinAddress, message: string): boolean {
  const header = bytes[0];
  if (bytes.length !== 65 || header === undefined || header < 27 || header > 42) {
    return false;
  }
  const messageBytes = textEncoder.encode(message);
  const digest = sha256(
    sha256(
      concatenateBytes(
        bitcoinMessagePrefix,
        CompactSize.encode(BigInt(messageBytes.length)),
        messageBytes,
      ),
    ),
  );
  const isCompressed = header >= 31;
  const publicKey = secp256k1.Signature.fromBytes(bytes.slice(1), "compact")
    .addRecoveryBit((header - 27) % 4)
    .recoverPublicKey(digest)
    .toBytes(isCompressed);

  if (decoded.type === "pkh") {
    return equalBytes(p2pkh(publicKey).hash, decoded.hash);
  }
  if (!isCompressed) {
    return false;
  }
  const payment = p2wpkh(publicKey);
  if (decoded.type === "wpkh") {
    return equalBytes(payment.hash, decoded.hash);
  }

  return decoded.type === "sh" && equalBytes(p2sh(payment).hash, decoded.hash);
}

export type BitcoinSignatureType = "bip137" | "bip322-simple" | "bip322-full";

const BITCOIN_VERIFIERS: Record<BitcoinSignatureType, BitcoinVerifier> = {
  bip137: verifyBip137,
  "bip322-simple": verifyBip322Simple,
  "bip322-full": verifyBip322Full,
};

const BITCOIN_PREFIXES = new Map<string, BitcoinSignatureType>([
  ["smp", "bip322-simple"],
  ["ful", "bip322-full"],
]);

export function bitcoinSignatureType(
  address: string,
  signature: string,
  message: string,
  network: "mainnet" | "testnet",
): BitcoinSignatureType | false {
  const prefixed = BITCOIN_PREFIXES.get(signature.slice(0, 3));
  const types: BitcoinSignatureType[] = prefixed
    ? [prefixed]
    : ["bip137", "bip322-simple", "bip322-full"];
  try {
    const decoded = Address(bitcoinNetwork(network)).decode(address);
    const bytes = base64.decode(prefixed ? signature.slice(3) : signature);

    return (
      types.find((type) => {
        try {
          return BITCOIN_VERIFIERS[type](bytes, decoded, message);
        } catch {
          return false;
        }
      }) ?? false
    );
  } catch {
    return false;
  }
}

export function verifyBitcoinMessage(
  address: string,
  signature: string,
  message: string,
  network: "mainnet" | "testnet",
): boolean {
  return bitcoinSignatureType(address, signature, message, network) !== false;
}

export function verifySolanaMessage(address: string, signature: string, message: string): boolean {
  try {
    const publicKey = base58.decode(address);
    const signatureBytes = base58.decode(signature);

    return (
      publicKey.length === 32 &&
      signatureBytes.length === 64 &&
      ed25519.verify(signatureBytes, textEncoder.encode(message), publicKey, { zip215: false })
    );
  } catch {
    return false;
  }
}

export async function signPrfWallet(
  prfRoot: Uint8Array,
  profileId: WalletProfileId,
  accountIndex: number,
  message: string,
): Promise<WalletSignature> {
  if (prfRoot.length !== 32) {
    throw new Error("Passkey PRF roots must contain 32 bytes");
  }

  const profile = walletProfile(profileId);
  const path = walletDerivationPath(profile, accountIndex);
  if (profile.chain === "solana") {
    let privateKey: Uint8Array | undefined;
    try {
      privateKey = slip10Ed25519(prfRoot, path);
      const publicKey = ed25519.getPublicKey(privateKey);
      const signature = ed25519.sign(textEncoder.encode(message), privateKey);

      return { address: base58.encode(publicKey), signature: base58.encode(signature) };
    } finally {
      privateKey?.fill(0);
      prfRoot.fill(0);
    }
  }

  let root: HDKey | undefined;
  let derived: HDKey | undefined;
  try {
    root = HDKey.fromMasterSeed(prfRoot);
    derived = root.derive(path);
    const privateKey = derived.privateKey;
    if (!privateKey) {
      throw new Error("Wallet profile did not derive a private key");
    }
    if (profile.chain === "bitcoin") {
      return signBitcoin(privateKey, profile.id, message);
    }

    const { privateKeyToAccount } = await import("viem/accounts");
    const { toHex } = await import("viem");
    const account = privateKeyToAccount(toHex(privateKey));

    return { address: account.address, signature: await account.signMessage({ message }) };
  } finally {
    prfRoot.fill(0);
    root?.wipePrivateData();
    derived?.wipePrivateData();
  }
}

export async function verifyPrfWalletSignature(
  profileId: WalletProfileId,
  address: string,
  signature: string,
  message: string,
): Promise<boolean> {
  const profile = walletProfile(profileId);
  if (profile.chain === "bitcoin") {
    let addressType: string;
    try {
      addressType = Address(bitcoinNetwork(profile.network)).decode(address).type;
    } catch {
      return false;
    }

    return (
      addressType === (profile.addressType === "native-segwit" ? "wpkh" : "tr") &&
      verifyBitcoinMessage(address, signature, message, profile.network)
    );
  }
  if (profile.chain === "solana") {
    return verifySolanaMessage(address, signature, message);
  }

  if (!/^0x[0-9a-fA-F]{40}$/.test(address) || !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
    return false;
  }

  // SAFETY: The checks above enforce a hex address and a 65-byte hex signature.
  return verifyMessage({
    address: address as `0x${string}`,
    message,
    signature: signature as `0x${string}`,
  });
}
