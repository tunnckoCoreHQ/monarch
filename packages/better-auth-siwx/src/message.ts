export type ChainNamespace = "eip155" | "solana" | "bip122";

export const CHAIN_NAMES = {
  eip155: "Ethereum",
  solana: "Solana",
  bip122: "Bitcoin",
} as const satisfies Record<ChainNamespace, string>;

export interface SiwxMessage {
  domain: string;
  namespace: ChainNamespace;
  address: string;
  statement?: string;
  uri: string;
  version: string;
  chainId: string;
  nonce: string;
  issuedAt?: string;
  expirationTime?: string;
  notBefore?: string;
  requestId?: string;
  resources?: string[];
}

const HEADER =
  /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/)?(\S+) wants you to sign in with your (\S+) account:$/;
const FIELD = /^([A-Za-z ]+): (.*)$/;
type FieldKey =
  | "uri"
  | "version"
  | "chainId"
  | "nonce"
  | "issuedAt"
  | "expirationTime"
  | "notBefore"
  | "requestId";

const FIELDS = new Map<string, FieldKey>([
  ["URI", "uri"],
  ["Version", "version"],
  ["Chain ID", "chainId"],
  ["Nonce", "nonce"],
  ["Issued At", "issuedAt"],
  ["Expiration Time", "expirationTime"],
  ["Not Before", "notBefore"],
  ["Request ID", "requestId"],
]);

const NAMESPACES = new Map<string, ChainNamespace>([
  [CHAIN_NAMES.eip155, "eip155"],
  [CHAIN_NAMES.solana, "solana"],
  [CHAIN_NAMES.bip122, "bip122"],
]);

function optional(label: string, value: string | undefined): string[] {
  return value === undefined ? [] : [`${label}: ${value}`];
}

export function formatSiwxMessage(message: SiwxMessage): string {
  return [
    `${message.domain} wants you to sign in with your ${CHAIN_NAMES[message.namespace]} account:`,
    message.address,
    "",
    ...(message.statement === undefined ? [] : [message.statement, ""]),
    `URI: ${message.uri}`,
    `Version: ${message.version}`,
    `Chain ID: ${message.chainId}`,
    `Nonce: ${message.nonce}`,
    ...optional("Issued At", message.issuedAt),
    ...optional("Expiration Time", message.expirationTime),
    ...optional("Not Before", message.notBefore),
    ...optional("Request ID", message.requestId),
    ...(message.resources?.length
      ? ["Resources:", ...message.resources.map((resource) => `- ${resource}`)]
      : []),
  ].join("\n");
}

export function parseSiwxMessage(text: string): SiwxMessage | undefined {
  const lines = text.split("\n");
  const header = lines[0]?.match(HEADER);
  const namespace = NAMESPACES.get(header?.[2] ?? "");
  const address = lines[1];
  if (!header?.[1] || !namespace || !address || lines[2] !== "") {
    return undefined;
  }

  const fields: Partial<Record<FieldKey, string>> = {};
  let statement: string | undefined;
  let resources: string[] | undefined;
  let index = 3;
  if (lines[index] !== undefined && !lines[index]?.startsWith("URI: ")) {
    statement = lines[index];
    if (lines[index + 1] !== "") {
      return undefined;
    }
    index += 2;
  }
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (resources) {
      if (!line.startsWith("- ")) {
        return undefined;
      }
      resources.push(line.slice(2));
      continue;
    }
    if (line === "Resources:") {
      resources = [];
      continue;
    }
    const match = line.match(FIELD);
    const key = FIELDS.get(match?.[1] ?? "");
    if (!key || fields[key] !== undefined || match?.[2] === undefined) {
      return undefined;
    }
    fields[key] = match[2];
  }

  const { uri, version, chainId, nonce } = fields;
  if (!uri || !version || !chainId || !nonce) {
    return undefined;
  }

  return {
    ...fields,
    domain: header[1],
    namespace,
    address,
    uri,
    version,
    chainId,
    nonce,
    ...(statement === undefined ? {} : { statement }),
    ...(resources === undefined ? {} : { resources }),
  };
}
