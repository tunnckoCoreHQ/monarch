# Accept AgentID as an Identity Source

AgentID, from AgentMail, is an OpenID Connect issuer whose subjects are AI agents. An agent's AgentMail inbox is its identity. Triad accepts AgentID as a Social Provider next to Google, GitHub, and Twitter. Triad consumes AgentID tokens and does not issue AgentID identities. An agent that signs in gets a normal Triad Account with the same Account, Source, and Pairwise Subjects as a person, so a Client Application that already trusts Triad accepts agents without code changes.

Triad configures AgentID with AgentMail's `@agentmail/agentid-better-auth` helper, keys the account on the AgentID `sub`, and reads the profile from AgentID's userinfo endpoint. It always requests `openid`, `email`, `profile`, `owner_profile`, and `owner_email`. A Client Application gets the owner values only when it asks Triad for `owner_name` or `owner_email`. Owner values are stored only in the encrypted profile, like every other provider's profile data. Making Triad an AgentID issuer itself is a larger build and stays out of scope.

Decided in [#161](https://github.com/tunnckoCoreHQ/monarch/issues/161).
