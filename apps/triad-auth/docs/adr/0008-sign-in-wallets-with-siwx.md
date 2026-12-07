# Sign in wallets with Sign in With X

Triad signs in EVM, Solana, and Bitcoin wallets with `@tunnckocore/better-auth-siwx`, which replaces the Better Auth `siwe` plugin. The plugin reads a [CAIP-122](https://standards.chainagnostic.org/CAIPs/caip-122) message, the same text as [ERC-4361](https://eips.ethereum.org/EIPS/eip-4361) for EVM. It imports nothing from Triad, so it can go upstream on its own.

Each chain family is its own Identity Source: `evm`, `sol`, and `btc`, with the Source Subject prefixes `pid_evm_`, `pid_sol_`, and `pid_btc_`. One account exists per address within a family, and the network does not change it. Each Bitcoin address type is a separate account. These accounts cannot attach Passkeys or derive wallets.

Decided in [#193](https://github.com/tunnckoCoreHQ/monarch/issues/193).
