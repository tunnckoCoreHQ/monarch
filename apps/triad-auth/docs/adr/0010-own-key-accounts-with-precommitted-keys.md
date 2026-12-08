# Own key accounts with precommitted keys

The key holder owns the Triad Account. Triad has no recovery key. Losing both the current and next keys loses the account.

Triad uses the SHA-256 digest of the Inception Event as the Source Identifier. The provider value is `key` and the Source Subject starts with `pid_key_`. The digest stays fixed when the key changes. The same key used with a wallet Identity Source anchors a separate Triad Account.

Sign-in uses the current key. Rotation and deactivation reveal and use the precommitted next key, so theft of the current key alone grants neither operation. D1 ends all sessions in the same write that records deactivation. Triad keeps the Deactivation Event and the account identifier permanently. A Key Identity Source cannot attach Passkeys or wallets, or derive wallets.

The standalone plugin specifies the [key source API](../../../../packages/better-auth-key-source/docs/api.md). Triad adds secp256k1 verification and enables Web Crypto modern algorithms on Workers.

Decided in [issue 193](https://github.com/tunnckoCoreHQ/monarch/issues/193).
