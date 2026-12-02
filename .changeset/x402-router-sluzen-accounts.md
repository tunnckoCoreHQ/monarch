---
"@tunnckocore/x402-router": minor
---

Let sellers with a Sluzen account take XRP on XRP Ledger Testnet, with x402.org as the fallback.

- The new `sluzen-testnet` upstream takes `exact` XRP payments on `xrpl:1`, ahead of x402.org. The default order is now `primev`, `cdp`, `payai`, `dexter`, `sluzen`, `sluzen-testnet`, `x402`.
- Sluzen settles only for a resource URL that the seller registered with Sluzen. When Sluzen refuses a seller, the router tries the next upstream. That now includes Sluzen's `Invalid resource` answer for a URL that is not `https`.
- When Sluzen is the only upstream and the seller's URL is not registered, the router answers `resource_not_registered` with a message for the buyer.
- The package now exports `SLUZEN_TESTNET_FACILITATOR_URL` and `XRPL_TESTNET`.
