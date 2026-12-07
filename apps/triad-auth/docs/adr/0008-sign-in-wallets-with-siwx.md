# Sign in wallets with Sign in With X

Triad signs in EVM, Solana, and Bitcoin wallets with `@tunnckocore/better-auth-siwx`, a [CAIP-122](https://standards.chainagnostic.org/CAIPs/caip-122) plugin that replaces Better Auth `siwe`. Each chain family is its own Identity Source: `evm`, `sol`, `btc`, with prefixes `pid_evm_`, `pid_sol_`, `pid_btc_`. One account per address within a family; the network does not change it.

Decided in [#193](https://github.com/tunnckoCoreHQ/monarch/issues/193).
