# Attach wallets by signed proof

Social Provider and Passkey accounts may attach wallets by signing a Sign in With X message with them. An Attached Wallet signs in to its account, like an Attached Passkey, and the account's Identity Source does not change. The person picks which Attached Wallet each Client Application receives as the `wallet` claim.

One wallet belongs to one account, so Triad refuses a wallet that has its own account or belongs to another one, and a Derived Wallet. Triad never links accounts by email, and Better Auth account linking stays off. This extends ADR 0001 and does not supersede it.

Decided in [#193](https://github.com/tunnckoCoreHQ/monarch/issues/193).
