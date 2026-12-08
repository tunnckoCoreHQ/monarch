# @tunnckocore/better-auth-siwx

## 0.1.0

### Minor Changes

- [#207](https://github.com/tunnckoCoreHQ/monarch/pull/207) [`b3b6c2c`](https://github.com/tunnckoCoreHQ/monarch/commit/b3b6c2c58dff7d226d34b0f8b8a37596f1933a7a) Thanks [@olstenlarck](https://github.com/olstenlarck)! - Add `siwx`, a Better Auth plugin that signs in EVM, Solana, and Bitcoin wallets with a [CAIP-122](https://standards.chainagnostic.org/CAIPs/caip-122) Sign in With X message.

  - Each chain family takes its signature check as an option. The check returns the signature type it accepted, and the plugin returns a [CAIP-74](https://chainagnostic.org/CAIPs/caip-74) CACAO after sign-in.
  - One account exists per address within a chain family, whatever the network.
  - The `email` option (`"none"`, `"optional"`, `"required"`) takes an email on the first sign-in. The email is saved unverified, a verification email is sent when the app has one set up, and an email that another user has is refused.
  - The `link` option turns on `/siwx/link`, which adds a wallet to the signed-in user. That wallet then signs in to the same user.
