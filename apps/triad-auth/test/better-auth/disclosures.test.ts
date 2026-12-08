import { describe, expect, it } from "vitest";

import {
  DISCLOSURE_CLAIMS,
  DISCLOSURE_SCOPES,
  OPTIONAL_DISCLOSURE_SCOPES,
  PROVIDER_DISCLOSURE_SCOPES,
  PROVIDER_UPSTREAM_SCOPE_MAP,
  canonicalDisclosureScopes,
  claimsForDisclosureScopes,
  providerSupportsDisclosureScope,
  upstreamScopesForProvider,
  validateProviderDisclosureScopes,
} from "../../src/better-auth/disclosures";

describe("downstream disclosure scope policy", () => {
  it("allows Key account selection for identity-only authorization", () => {
    expect(providerSupportsDisclosureScope("key", "openid")).toBe(true);
    expect(providerSupportsDisclosureScope("key", "wallet")).toBe(false);
  });

  it("defines the exact canonical scope vocabulary and identity-only default", () => {
    expect(DISCLOSURE_SCOPES).toEqual([
      "openid",
      "email",
      "handle",
      "name",
      "avatar",
      "wallet",
      "chains",
      "chain_id",
      "cred",
      "pubkey",
      "cosekey",
      "owner_name",
      "owner_email",
    ]);
    expect(OPTIONAL_DISCLOSURE_SCOPES).toEqual([
      "email",
      "handle",
      "name",
      "avatar",
      "wallet",
      "chains",
      "chain_id",
      "cred",
      "pubkey",
      "cosekey",
      "owner_name",
      "owner_email",
    ]);
    expect(canonicalDisclosureScopes()).toEqual(["openid"]);
    expect(canonicalDisclosureScopes([])).toEqual(["openid"]);
  });

  it("requires openid and canonicalizes independent profile scopes", () => {
    expect(canonicalDisclosureScopes(["avatar", "openid", "email"])).toEqual([
      "openid",
      "email",
      "avatar",
    ]);
    expect(() => canonicalDisclosureScopes(["email"])).toThrow("openid");
    expect(() => canonicalDisclosureScopes(["openid", "profile"])).toThrow("profile");
    expect(() => canonicalDisclosureScopes(["openid", "email", "email"])).toThrow("duplicate");
  });

  it("maps each disclosure scope to its standard claims", () => {
    expect(DISCLOSURE_CLAIMS).toEqual({
      openid: ["pairwise_sub", "account_sub", "provider_sub"],
      email: ["email", "email_verified"],
      handle: ["preferred_username"],
      name: ["name"],
      avatar: ["picture"],
      wallet: ["wallet"],
      chains: ["chains"],
      chain_id: ["chain_id"],
      cred: ["cred"],
      pubkey: ["pubkey"],
      cosekey: ["cosekey"],
      owner_name: ["owner_name"],
      owner_email: ["owner_email", "owner_email_verified"],
    });
    expect(claimsForDisclosureScopes(["openid", "email", "avatar"])).toEqual([
      "pairwise_sub",
      "account_sub",
      "provider_sub",
      "email",
      "email_verified",
      "picture",
    ]);
  });

  it("defines truthful provider capabilities", () => {
    expect(PROVIDER_DISCLOSURE_SCOPES).toEqual({
      google: ["email", "name", "avatar", "wallet"],
      github: ["email", "handle", "name", "avatar", "wallet"],
      twitter: ["handle", "name", "avatar", "wallet"],
      agentid: ["email", "handle", "name", "owner_name", "owner_email", "wallet"],
      evm: ["wallet", "chains", "chain_id"],
      sol: ["wallet"],
      btc: ["wallet"],
      key: [],
      passkey: ["handle", "cred", "pubkey", "cosekey", "wallet"],
    });
    expect(() =>
      validateProviderDisclosureScopes("github", ["openid", "email", "handle", "name", "avatar"]),
    ).not.toThrow();
    expect(() => validateProviderDisclosureScopes("google", ["openid", "handle"])).toThrow(
      "handle",
    );
    expect(() => validateProviderDisclosureScopes("twitter", ["openid", "email"])).toThrow("email");
    expect(() => validateProviderDisclosureScopes("sol", ["openid", "chains"])).toThrow("chains");
    expect(() =>
      validateProviderDisclosureScopes("evm", ["openid", "wallet", "chains", "chain_id"]),
    ).not.toThrow();
    expect(() =>
      validateProviderDisclosureScopes("passkey", [
        "openid",
        "handle",
        "cred",
        "pubkey",
        "cosekey",
      ]),
    ).not.toThrow();
  });

  it("maps disclosures to only the upstream scopes each provider needs", () => {
    expect(PROVIDER_UPSTREAM_SCOPE_MAP).toEqual({
      google: {
        openid: ["openid"],
        email: ["email"],
        handle: [],
        name: ["profile"],
        avatar: ["profile"],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      github: {
        openid: [],
        email: ["user:email"],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      twitter: {
        openid: ["tweet.read", "users.read"],
        email: [],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      agentid: {
        openid: ["openid"],
        email: ["email"],
        handle: ["profile"],
        name: ["profile"],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: ["owner_profile"],
        owner_email: ["owner_email"],
      },
      evm: {
        openid: [],
        email: [],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      sol: {
        openid: [],
        email: [],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      btc: {
        openid: [],
        email: [],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      key: {
        openid: [],
        email: [],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
      passkey: {
        openid: [],
        email: [],
        handle: [],
        name: [],
        avatar: [],
        wallet: [],
        chains: [],
        chain_id: [],
        cred: [],
        pubkey: [],
        cosekey: [],
        owner_name: [],
        owner_email: [],
      },
    });
    expect(upstreamScopesForProvider("google", ["openid", "avatar", "email", "name"])).toEqual([
      "openid",
      "email",
      "profile",
    ]);
    expect(upstreamScopesForProvider("github", ["openid", "email", "name"])).toEqual([
      "user:email",
    ]);
    expect(upstreamScopesForProvider("twitter", ["openid", "avatar"])).toEqual([
      "tweet.read",
      "users.read",
    ]);
    expect(upstreamScopesForProvider("agentid", ["openid", "handle", "name"])).toEqual([
      "openid",
      "profile",
    ]);
  });
});
