# Attach wallets by signed proof

A Triad Account whose Identity Source is a Social Provider or Passkey may attach wallets that the Account Holder owns. The signed-in Account Holder signs a Sign in With X message with the wallet, and Triad adds the wallet to that account. The Account Holder can remove an Attached Wallet, but never the account of the Identity Source. Triad never links accounts by email. Better Auth account linking stays disabled, so `/link-social` stays closed. The `siwx` plugin has its own switch for wallet attachment, which Triad turns on.

An Attached Wallet signs in to its Triad Account, like an Attached Passkey, so a lost Social Provider login does not lock the Account Holder out. The Identity Source, Source Subject, and Profile Data stay those of the original source. Because sign-in finds the account by chain family and address, one wallet belongs to one Triad Account only. Triad refuses to attach a wallet that has its own account or belongs to another account. It also refuses a Derived Wallet of the same account, because Triad already holds that wallet's derivation. EVM, Solana, and Bitcoin accounts cannot attach wallets, which matches the rule for Passkeys.

Every account that can attach a wallet can share one as the `wallet` claim. The Account Holder picks the wallet for each Client Application on the consent page and can change it in the account page. Without a pick, Triad shares the first wallet the account attached.

This ADR extends ADR 0001 and does not supersede it: Identity Sources stay isolated, and only a signed proof adds a wallet.

Decided in [#193](https://github.com/tunnckoCoreHQ/monarch/issues/193).
