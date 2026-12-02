---
"@tunnckocore/x402-router": minor
---

Let sellers with a Sluzen account take XRP payments through Sluzen, on XRP Ledger Mainnet and on XRP Ledger Testnet.

- Sluzen needs a seller account, like CDP needs a CDP token. The seller registers the resource URL with Sluzen, and Sluzen finds the account by that URL. The seller sends no key to the router.
- The `sluzen` upstream takes `exact` XRP payments on Mainnet, `xrpl:0`. The new `sluzen-testnet` upstream takes them on Testnet, `xrpl:1`.
- On Testnet, the router tries Sluzen first. When Sluzen does not know the seller, the router tries x402.org. That includes Sluzen's `Invalid resource` answer for a URL that is not `https`.
- On Mainnet, Sluzen is the only upstream for XRP. When Sluzen does not know the seller, the router answers `resource_not_registered` with a message for the buyer.
- The package now exports `SLUZEN_TESTNET_FACILITATOR_URL` and `XRPL_TESTNET`.
