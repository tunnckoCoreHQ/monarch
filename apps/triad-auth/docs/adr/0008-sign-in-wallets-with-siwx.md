# Sign in wallets with Sign in With X

Triad signs in EVM, Solana, and Bitcoin wallets with one Better Auth plugin, `@tunnckocore/better-auth-siwx`, which replaces the Better Auth `siwe` plugin. The plugin reads a [CAIP-122](https://standards.chainagnostic.org/CAIPs/caip-122) message, which for EVM is the same text as [ERC-4361](https://eips.ethereum.org/EIPS/eip-4361). It imports nothing from Triad. Triad passes the signature check for each chain family and the account data as options, so the plugin can go upstream to Better Auth on its own.

Each chain family is its own kind of Identity Source, with its own provider value and Source Subject prefix: `evm` and `pid_evm_`, `sol` and `pid_sol_`, `btc` and `pid_btc_`. The EVM prefix was `pid_ethereum_`. Triad had no users, so existing EVM accounts are not migrated.

One Triad Account exists per address within a chain family. The network does not change the account. EVM and Bech32 addresses are case-insensitive, so the account keys on their lowercase form. A Bitcoin account keys on the address, so each address type of one key gives a separate account. The Bitcoin check accepts P2PKH, P2SH-P2WPKH, P2WPKH, and P2TR addresses, with [BIP-322](https://github.com/bitcoin/bips/blob/master/bip-0322.mediawiki) simple and full signatures and [BIP-137](https://github.com/bitcoin/bips/blob/master/bip-0137.mediawiki) signatures.

EVM, Solana, and Bitcoin accounts cannot attach Passkeys and do not derive wallets, the rule ADR 0004 set for EVM.

Decided in [#193](https://github.com/tunnckoCoreHQ/monarch/issues/193).
