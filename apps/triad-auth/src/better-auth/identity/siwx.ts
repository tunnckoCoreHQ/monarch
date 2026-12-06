import { type ChainNamespace, siwx, siwxAccountId } from "@tunnckocore/better-auth-siwx";
import { isAddress, isHex, verifyMessage } from "viem";

import type { TriadEnv } from "../env";
import { verifyBitcoinMessage, verifySolanaMessage } from "../wallet/signatures";
import { accountSubject, providerSubject, sha256Hex, type WalletProvider } from "./subjects";

const BITCOIN_NETWORKS = new Map<string, "mainnet" | "testnet">([
  ["bip122:000000000019d6689c085ae165831e93", "mainnet"],
  ["bip122:000000000933ea01ad0ee984209779ba", "testnet"],
]);

export const WALLET_PROVIDER_BY_NAMESPACE = {
  eip155: "evm",
  solana: "sol",
  bip122: "btc",
} as const satisfies Record<ChainNamespace, WalletProvider>;

export function createWalletAuthentication(env: TriadEnv) {
  const origin = new URL(env.AUTH_ORIGIN);

  return siwx({
    domain: origin.host,
    emailDomainName: "identity.invalid",
    chains: {
      eip155: {
        verifyMessage: async ({ message, signature, address }) =>
          isAddress(address) && isHex(signature) && verifyMessage({ address, message, signature }),
      },
      solana: {
        verifyMessage: async ({ message, signature, address }) =>
          verifySolanaMessage(address, signature, message),
      },
      bip122: {
        verifyMessage: async ({ message, signature, address, chainId }) => {
          const network = BITCOIN_NETWORKS.get(chainId);

          return (
            network !== undefined && verifyBitcoinMessage(address, signature, message, network)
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
}

export async function walletUpstreamId(
  namespace: ChainNamespace,
  address: string,
): Promise<string> {
  return sha256Hex(siwxAccountId(namespace, address));
}
