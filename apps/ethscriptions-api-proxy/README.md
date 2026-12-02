# ethscriptions-api-proxy

The Calldata Ethscriptions API at [ethscriptions.wgw.lol](https://ethscriptions.wgw.lol). It is a Cloudflare Worker that runs [`@tunnckocore/ethscriptions-server`](../../packages/ethscriptions-server) for Ethereum mainnet.

The Worker stores successful GET responses in the Workers cache for the `s-maxage` that the server sets in `cdn-cache-control`. Errors and 404 responses are never cached. `/llms.txt` lists the endpoints.

Run `pnpm --filter ethscriptions-api-proxy run dev` for a local Worker. A merge to `master` deploys it with `deploy:nightly`.
