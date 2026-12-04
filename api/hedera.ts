import {
  AccountId, Client, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction, TokenAssociateTransaction,
} from "@hiero-ledger/sdk";

export const USDC_TESTNET = "0.0.429274";

export function parseKey(raw: string, type = "ECDSA") {
  const k = raw.replace(/^0x/, "");
  return type.toUpperCase() === "ED25519" ? PrivateKey.fromStringED25519(k) : PrivateKey.fromStringECDSA(k);
}

export function serviceClient() {
  const id = process.env.HEDERA_SERVICE_ACCOUNT_ID!;
  const key = parseKey(process.env.HEDERA_SERVICE_PRIVATE_KEY!, process.env.HEDERA_SERVICE_KEY_TYPE);
  const client = (process.env.HEDERA_NETWORK === "mainnet" ? Client.forMainnet() : Client.forTestnet())
    .setOperator(AccountId.fromString(id), key)
    .setMaxAttempts(30); // testnet nodes often answer BUSY
  return { client, id, key };
}

export async function associateUsdc() {
  const { client, id, key } = serviceClient();
  const tx = await new TokenAssociateTransaction().setAccountId(id).setTokenIds([USDC_TESTNET]).freezeWith(client).sign(key);
  const r = await (await tx.execute(client)).getReceipt(client);
  client.close();
  return r.status.toString();
}

export async function createTopic(memo: string) {
  const { client, key } = serviceClient();
  const tx = await new TopicCreateTransaction().setTopicMemo(memo).setSubmitKey(key.publicKey).execute(client);
  const r = await tx.getReceipt(client);
  client.close();
  return r.topicId!.toString();
}

let shared: ReturnType<typeof serviceClient> | null = null;

export async function submitToTopic(topicId: string, message: string) {
  shared ??= serviceClient();
  const resp = await new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(message).execute(shared.client);
  const r = await resp.getReceipt(shared.client);
  return {
    topicId,
    sequence: Number(r.topicSequenceNumber),
    txId: resp.transactionId.toString(),
  };
}
