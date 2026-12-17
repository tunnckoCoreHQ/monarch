# Triad Identity

Triad mediates authentication and selective identity disclosure between an Account Holder and Client Applications. Triad Accounts with a Wallet Passkey can also authorize deterministic wallets without exposing seed or private key material to anyone.

## People and accounts

**Account Holder**: The person or AI agent who controls a Triad Account and approves its actions. _Avoid_: User

**Triad Account**: An independent Triad identity anchored to one Identity Source. One Account Holder may control several Triad Accounts, but Triad does not link them. _Avoid_: User, profile, provider account

**Identity Source**: The origin of a Triad Account: Google, GitHub, Twitter, AgentID, EVM, Solana, Bitcoin, Passkey, or Key. _Avoid_: Provider when referring to all Identity Sources

**Social Provider**: An external identity provider used as an Identity Source. Triad supports Google, GitHub, Twitter, and AgentID. AgentID signs in AI agents by their AgentMail inbox. _Avoid_: Identity Source

**EVM Identity Source**: An externally user controlled EVM wallet that anchors a Triad Account through a Sign in With X signature. Its provider value is `evm` and its Source Subject prefix is `pid_evm_`. Its authentication network does not change the account identity, and it cannot contain Passkeys or derive a PRF wallet. _Avoid_: EVM Wallet Profile, Ethereum Identity Source, EVM Smart Account, Wallet Passkey

**Solana Identity Source**: A Solana wallet that anchors a Triad Account through signatures. Its provider value is `sol` and its Source Subject prefix is `pid_sol_`. It cannot contain Passkeys or derive a PRF wallet. _Avoid_: Solana Wallet Profile

**Bitcoin Identity Source**: A Bitcoin address that anchors a Triad Account through signatures. Each address type is a separate source. Its provider value is `btc` and its Source Subject prefix is `pid_btc_`. It cannot contain Passkeys or derive a PRF wallet. _Avoid_: Bitcoin Wallet Profile

**Key Identity Source**: A key holder that anchors a Triad Account through its Key Event Log, with no wallet, browser, or person. Its Source Identifier is the digest of the Inception Event. Also known as "Keys Source Account".

**Key Event Log**: The ordered, hash-linked list of an Inception Event and any Rotation Events or Deactivation Event for one Key Identity Source. Its last event names the current key until deactivation.

**Inception Event**: The first event in a Key Event Log. It names the current key and commits to the digest of the next key. The current key signs it.

**Rotation Event**: A later event in a Key Event Log. It reveals the committed next key, makes it the current key, and commits to a new next key. The revealed key signs it.

**Deactivation Event**: The last event in a Key Event Log. It reveals the committed next key and commits to no new next key. The revealed key signs it. _Avoid_: Rotation Event

**Deactivated Account**: A Triad Account from a Key Identity Source whose Key Event Log ends with a Deactivation Event. It has no sessions, cannot sign in, and accepts no more events. Its account identifier is never reused. Deactivation cannot be undone.

**Source Identifier**: The immutable identifier supplied or proven by an Identity Source. It establishes continuity with that source. For a Passkey Identity Source, it is the SHA-256 digest of the Identity Passkey's canonical COSE public key. The canonical encoding includes the key type, algorithm, curve when applicable, and public-key components. It supports EC2, OKP, and RSA Passkeys. _Avoid_: Username, email

**Profile Data**: Optional descriptive data supplied by an Identity Source, such as email, handle, name, or avatar. Profile Data does not establish account identity. _Avoid_: Identity, account

## Identity subjects

**Account Subject**: The opaque identifier for one Triad Account across Triad and all client applications. This is the global Triad account identifier. _Avoid_: User ID, global user ID

**Source Subject**: The opaque identifier for the account's Identity Source. The protocol exposes it as `provider_sub`. _Avoid_: Raw provider ID, Provider Subject in domain prose

**Pairwise Subject**: The opaque identifier for one Triad Account and one Client Application. Another client receives a different Pairwise Subject for the same account. _Avoid_: Account Subject, Client ID

## Client authorization

**Client Application**: Software that asks Triad to authenticate an account, disclose claims, or authorize a wallet operation. _Avoid_: Client when a person or device is meant

**Client ID**: The stable identifier of a Client Application. _Avoid_: Pairwise Subject

**Client Registration**: The accepted metadata that defines a Client Application, including its allowed redirect locations and protocol capabilities. _Avoid_: Client account

**Protected Resource**: The API or service for which a Client Application requests authorization. _Avoid_: Client Application, authorization server

**Disclosure Scope**: A named permission to disclose a defined set of Identity Claims. _Avoid_: Claim, provider scope

**Identity Claim**: A statement about a Triad Account that Triad may disclose under an approved Disclosure Scope. _Avoid_: Profile Data

**Consent**: An Account Holder's approval for a Client Application to receive specific Disclosure Scopes for a Protected Resource. _Avoid_: Sign-in

**Triad Session**: An authenticated interaction with one Triad Account. _Avoid_: OAuth token, account

## Device authorization

**Device Request**: An authorization request started on one device and approved in an authenticated browser with a matching User Code. _Avoid_: Browser session

**User Code**: The short value an Account Holder compares and enters to approve a Device Request. _Avoid_: Device Code

**Device Code**: The private value that the requesting device redeems after approval. _Avoid_: User Code

**First-Party Device Request**: A Device Request that creates a Triad Session for Triad software. _Avoid_: Client Device Request

**Client Device Request**: A Device Request that grants scoped OAuth tokens to a registered Client Application. _Avoid_: First-Party Device Request

## Passkeys and wallets

**Passkey**: A user-verified WebAuthn credential. A Passkey may or may not support PRF. _Avoid_: Wallet, Triad Account

**Identity Passkey**: The original Passkey that is the Identity Source of a Triad Account. It may use any WebAuthn public-key algorithm that Triad's verification library supports. It authenticates the account and may establish Wallet Capability. _Avoid_: Passkey Account, Attached Passkey

**Attached Passkey**: A Passkey added to a Triad Account whose Identity Source is a Social Provider or Passkey. It authenticates the same Triad Account and may establish Wallet Capability. _Avoid_: Identity Passkey, Wallet

**Attached Wallet**: A wallet the Account Holder owns, added to a Triad Account whose Identity Source is a Social Provider or Passkey by signing a Sign in With X message. It signs in to the same Triad Account, and the account can share its address as the `wallet` claim. One wallet belongs to one Triad Account only, and a Derived Wallet cannot be attached. _Avoid_: Derived Wallet, linked account, Identity Source

**Wallet Capability**: The persisted state established after an exact stored Passkey produces a user-verified assertion with PRF output and the resulting Derived Wallet signs the bound capability envelope. Wallet Capability filters which Passkeys Triad offers for Wallet Authorization; it never replaces proof during a Wallet Authorization Request. _Avoid_: Verified Passkey, PRF-capable registration, wallet candidate

**Wallet Passkey**: An Identity Passkey or Attached Passkey with Wallet Capability. _Avoid_: Wallet, Identity Source, login Passkey

**Wallet Authorization**: The operation through which a Wallet Passkey supplies fresh PRF output, derives a wallet, and signs a bound request. _Avoid_: Ethereum wallet signing, OAuth authorization

**Wallet Authorization Request**: A one-time Wallet Authorization request from a Client Application to derive a wallet and sign a bound message with a Wallet Passkey. _Avoid_: OAuth authorization request

**Wallet Namespace**: The identity boundary within which a Wallet Passkey produces a deterministic Wallet Seed. _Avoid_: Wallet Scope

**Account Wallet Namespace**: A Wallet Namespace shared across Client Applications for one Triad Account. It is based on the Account Subject. _Avoid_: Global Wallet Namespace

**Client Wallet Namespace**: A Wallet Namespace limited to one Triad Account and one Client Application. It is based on the Pairwise Subject. _Avoid_: App account

**Source Wallet Namespace**: A Wallet Namespace tied to the Identity Source of one Triad Account. It is based on the Source Subject. _Avoid_: Provider Wallet Namespace

**Wallet Seed**: The private deterministic root material produced by one Wallet Passkey in one Wallet Namespace. The same Wallet Passkey produces different Wallet Seeds in different namespaces. _Avoid_: BIP-32 Root, Passkey, private key

**Wallet Profile**: A required client-selected definition of the key derivation method, standard path template, address format, and signature format for a Derived Wallet. _Avoid_: Wallet Type, raw path

**EVM Wallet Profile**: The Wallet Profile that derives an EVM-compatible address and signing key from a Wallet Seed. It is independent of the EVM Identity Source. _Avoid_: EVM Identity Source, Ethereum Wallet Profile

**Chain ID**: The EVM network that the Client Application selects for a wallet signature. It defaults to Ethereum mainnet `1` and does not change the Wallet Seed, Derivation Path, private key, or address. _Avoid_: Wallet Profile, Account Index

**Bitcoin Wallet Profile**: A Wallet Profile that explicitly selects the Bitcoin address type and network. Generic Bitcoin and default Bitcoin profiles do not exist. _Avoid_: Bitcoin wallet

**Solana Wallet Profile**: The Wallet Profile that uses hardened SLIP-0010 Ed25519 derivation, a base58 public-key address, and an Ed25519 signature. _Avoid_: EVM Wallet Profile, generic Ed25519 wallet

**Derivation Path**: The standard path resolved from a Wallet Profile and Account Index. A Client Application does not supply it directly. _Avoid_: Raw path, Account Index

**Account Index**: A client-selected position within a Wallet Profile's path template. It defaults to zero when omitted. _Avoid_: Derivation Path

**Derived Wallet**: The signing key and address derived from a Wallet Seed, Wallet Profile, and Account Index. _Avoid_: Wallet Seed, Wallet Passkey

**Signing Envelope**: The exact statement that binds a wallet signature to its client, request, namespace, profile, account index, path, applicable Chain ID, message, and lifetime. _Avoid_: Client message

**Wallet Authorization Receipt**: An ES256 JWT signed with Triad's published JWKS after Triad verifies the exact selected stored Passkey assertion and Derived Wallet signature. It binds the Client Application audience, Pairwise Subject, request, Derived Wallet address, Signing Envelope hash, wallet signature hash, namespace, profile, Account Index, path, applicable Chain ID, and lifetime. _Avoid_: Wallet signature, OAuth access token

**Wallet Authorization Result**: The verifiable address, signature, request identity, namespace, profile, account index, path, applicable Chain ID, Signing Envelope, and Wallet Authorization Receipt returned to the Client Application. _Avoid_: Wallet, OAuth token
