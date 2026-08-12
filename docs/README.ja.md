# @voidifydao/sdk

[English](../README.md) | [简体中文](README.zh-CN.md) | [Русский](README.ru.md) | 日本語

[![npm version](https://img.shields.io/npm/v/%40voidifydao%2Fsdk.svg)](https://www.npmjs.com/package/@voidifydao/sdk)
[![license](https://img.shields.io/npm/l/%40voidifydao%2Fsdk.svg)](https://www.npmjs.com/package/@voidifydao/sdk)

Solana のブラウザフロントエンドへ、Voidify Nova の SOL / SPL トークン入金とリレイヤー経由の出金を組み込むための、ブラウザ優先 TypeScript SDK です。

## ブラウザフロントエンドに Nova を組み込む

フロントエンドはブラウザ内で Nova 証明を作成し、同期データを IndexedDB に保存します。入金は接続済みウォレットから送信し、出金証明はリレイヤーへ送ります。

### 必要なもの

- IndexedDB、Web Crypto、`fetch` に対応するブラウザ。
- トランザクションを署名でき、同一メッセージに対して決定論的に署名できる、接続済み Solana ウォレット。
- Solana mainnet-beta の RPC URL。このガイドで使用する Voidify program は `4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4` です。
- 対応する公開 proof artifact。手順 3 で `nova-transaction-artifacts.zip` をダウンロードし、`nova-transaction.wasm` と `nova-transaction.zkey` を展開して、アプリから両方を配信します。SDK はこれらをダウンロードまたは展開しません。asset がまだ表示されない場合は、別の circuit ファイルで代用せず中止してください。
- 対応するリレイヤー。現在の mainnet デプロイには SOL、USDC、VOID の Nova Pool があり、SPL Pool は USDC と VOID のみです。

### 1. インストール

```bash
npm install @voidifydao/sdk@3.1.2 @coral-xyz/anchor@^0.32.1 \
  @solana/web3.js@^1.98.4 @solana/spl-token@^0.4.14 buffer@^6.0.3
npm install --save-dev vite-plugin-node-polyfills@^0.25.0
```

### 2. Nuxt 4 の browser bundle を設定する

SDK は ESM 専用です。このリリースでコピーして使える対応経路は、以下の設定を行った Nuxt 4 SPA（`ssr: false`）です。この正確な手順は Nuxt 4.4.2 で build 検証済みです。既存の Nuxt 設定に `vite` オブジェクトを統合し、二重に宣言しないでください。

```ts
// nuxt.config.ts
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineNuxtConfig({
  // SDK import を server bundle に含めないでください。
  ssr: false,

  vite: {
    plugins: [
      nodePolyfills({
        include: ["buffer", "process", "util", "stream", "crypto", "http", "https"],
        globals: { Buffer: true, global: true, process: true },
      }),
    ],
    optimizeDeps: {
      include: [
        "@voidifydao/sdk",
        "@solana/web3.js",
        "@solana/spl-token",
        "@coral-xyz/anchor",
        "bn.js",
        "buffer",
        "fixed-merkle-tree",
        "circomlibjs",
        "ffjavascript",
        "vite-plugin-node-polyfills/shims/buffer",
        "vite-plugin-node-polyfills/shims/global",
        "vite-plugin-node-polyfills/shims/process",
      ],
    },
  },
});
```

グローバル `Buffer` を使う runtime コードがブラウザ実装を受け取れるよう、client-only Nuxt plugin を追加します。

```ts
// app/plugins/buffer.client.ts
import { Buffer } from "buffer";

declare global {
  interface Window {
    Buffer: typeof Buffer;
  }
}

export default defineNuxtPlugin(() => {
  window.Buffer = Buffer;
  (globalThis as typeof globalThis & { Buffer: typeof Buffer }).Buffer = Buffer;
});
```

`Context` はブラウザとウォレットの準備後、client-side code 内でのみ作成・使用してください。この手順は Nuxt 4 SPA 専用です。Vite/React または Next.js は zero-config ではなく、同等の設定を別途検証する必要があります。

### 3. Nova proof artifact をダウンロードして配信する

Nuxt では `public/` のファイルがサイト root から配信されます。release をダウンロード、検証して `public/artifacts` に展開します。

```bash
mkdir -p public/artifacts
curl -fL -O \
  https://github.com/VoidifyCommunity/voidify-ceremony-record/releases/download/v1.1.0/nova-transaction-artifacts.zip
curl -fL -O \
  https://github.com/VoidifyCommunity/voidify-ceremony-record/releases/download/v1.1.0/nova-transaction-artifacts.zip.sha256
shasum -a 256 -c nova-transaction-artifacts.zip.sha256
unzip -j nova-transaction-artifacts.zip -d public/artifacts
```

展開後のブラウザ URL は `/artifacts/nova-transaction.wasm` と `/artifacts/nova-transaction.zkey` でなければなりません。ZIP の URL を SDK 設定に渡さないでください。別 origin で配信する場合は CORS を設定し、HTTPS を使用してください。

### 4. ブラウザ Context を作成する

ウォレット接続後に Context を作成し、ウォレットが変わったら作り直します。証明ファイルは mainnet デプロイが使用する Nova circuit に一致し、ブラウザから到達可能（同一オリジンまたは CORS 許可済み）でなければなりません。

通常の wallet-adapter は接続前に `publicKey` が `null` で、`signTransaction` と `signMessage` も未定義になりえます。Nova ではこの 3 つが必要です。現在の SDK の TypeScript 型は、`payer: Keypair` を持つ Node 用 Anchor `Wallet` を要求します。そのため以下の bridge は、一時的な型アサーションです。不足しているウォレット機能を追加するものではなく、上記の Nuxt browser bundle 設定も必要です。

```ts
import type { Wallet as AnchorWallet } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { Context, makeIndexedDBStores } from "@voidifydao/sdk";

const MAINNET_PROGRAM_ID = new PublicKey(
  "4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4",
);

const MAINNET_NOVA_TOKEN_FEEDS: Record<string, string> = {
  So11111111111111111111111111111111111111112:
    "0xc5844a98ff37b7ea928409eb08507e1bfe54f5493c3d7f6012ef9c5e457ec031",
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v:
    "0xc07d7198b8683c594dae1ca8e0a40b0059a30f80f7179ee4481b7dbc9c1fd9ab",
  J2bUGZDxRDpsVfjZqKwn6yYCUKFmqzHgt8UajhGtpump:
    "0x5ee19b1c371f5e085f161e8c32b300a6a178df4e6c4bf73ced62b58a2ccfb150",
};

type BrowserWalletAdapter = {
  publicKey: PublicKey | null;
  signTransaction?: AnchorWallet["signTransaction"];
  signMessage?: (message: Uint8Array) => Promise<Uint8Array>;
};

function asTemporaryAnchorWallet(
  adapter: BrowserWalletAdapter,
): AnchorWallet {
  if (!adapter.publicKey || !adapter.signTransaction || !adapter.signMessage) {
    throw new Error(
      "Connect a wallet that supports transaction and message signing first.",
    );
  }

  // Temporary bridge only. It does not add Anchor's Node-only payer Keypair.
  return adapter as unknown as AnchorWallet;
}

export function createNovaContext(
  adapter: BrowserWalletAdapter,
) {
  const wallet = asTemporaryAnchorWallet(adapter);

  return new Context({
    rpcUrl: "<SOLANA_MAINNET_RPC_URL>",
    programId: MAINNET_PROGRAM_ID,
    wallet,
    // Keep the adapter as the method receiver.
    messageSigner: (message) => adapter.signMessage!(message),
    novaWasmPath: "/artifacts/nova-transaction.wasm",
    novaZkeyPath: "/artifacts/nova-transaction.zkey",
    switchboardNetwork: "mainnet",
    tokenFeeds: MAINNET_NOVA_TOKEN_FEEDS,
    substream: {
      type: "peer",
      makeRepos: () =>
        makeIndexedDBStores(
          `voidify-nova:mainnet:${MAINNET_PROGRAM_ID.toBase58()}`,
        ),
    },
  });
}
```

`novaWasmPath` と `novaZkeyPath` には ZIP のダウンロード URL ではなく、アプリが配信する展開済みファイルを指定します。

ウォレットアダプターの `signMessage` 関数を `messageSigner` として渡してください。同じメッセージには常に同じ署名を返す必要があります。Nova はこの署名と任意のパスフレーズを使って、後から同じ非公開残高を復元します。その残高の操作では毎回、同じウォレットとパスフレーズを使用してください。3 つの feed ID は mainnet の SOL、USDC、VOID 用で、USDC / VOID のリレイヤー出金手数料の見積もりに必要です。IndexedDB 名はネットワークと program デプロイごとに一意にしてください。

### 5. 現在の mainnet Nova 金額上限

`deposit` と `withdraw` はどちらも Nova Pool が検証する同じ**境界を含む** external amount の範囲を使います。以下の mainnet 値は 2026-08-12 に 3 つの Pool アカウントから読み取りました。

| トークン | Nova Pool | 最小 | 最大 |
| --- | --- | ---: | ---: |
| `SOL` | [`AYUp…9rtR`](https://solscan.io/account/AYUpbbQx5faj6jnMeTwj7RshNByT7TEJdmtf3hhi9rtR) | 0.1 SOL | 1,000,000 SOL |
| `USDC` | [`CGNt…Wo6k`](https://solscan.io/account/CGNtm4utUdTLk5B3SjHA5kzdkbD22Fo2DQCvPakVWo6k) | 0.1 USDC | 10,000,000 USDC |
| `VOID`（オンチェーン ticker：`∅`） | [`Bko1…Bsz5`](https://solscan.io/account/Bko1EsrQdfmwzgmYUXWDznBemPEmPq25YEM45J5SBsz5) | 1 VOID | 100,000,000 VOID |

これらは SDK 定数ではなくオンチェーンの Pool 設定です。プロトコルによって変更される可能性があるため、表は現時点の参照値に過ぎません。フォームを有効化または操作を送信する前に `fetchNovaExternalAmountLimits` を呼び出してください。

```ts
const { minExternalAmount, maxExternalAmount } =
  await voidify.nova.fetchNovaExternalAmountLimits(ctx, "SOL");
```

戻り値は raw 単位の `bigint` です。アプリケーションに表の数値を固定せず、`voidify.nova.parseNovaAmount(userInput, "SOL")` と比較してください。以下の例では `"1"` SOL を使います。現時点では範囲内ですが、将来も同じ範囲であることを保証するものではありません。

### 6. SOL：入金とリレイヤー経由の出金

金額は JavaScript の浮動小数点数ではなく、`"1"` のような UI 単位の文字列です。以下のラッパーは意図的に入金署名だけを返します。`result.note` はシリアライズ済みの秘密情報であり、アプリケーションでログ出力、表示、アップロード、永続化してはいけません。

```ts
import { voidify, type Context } from "@voidifydao/sdk";

export async function depositSol(
  ctx: Context,
  amount: string,
  passphrase?: string,
) {
  const { signature } = await voidify.nova.deposit(
    ctx,
    amount,
    "SOL",
    passphrase,
  );
  return signature;
}

export async function withdrawSol(
  ctx: Context,
  amount: string,
  recipient: string,
  passphrase?: string,
) {
  return voidify.nova.withdraw(
    ctx,
    amount,
    recipient,
    undefined, // 正常なリレイヤーを自動選択します。
    undefined, // デフォルトの同期設定を使用します。
    false, // フロントエンドの RPC URL をリレイヤーへ送信しません。
    "SOL",
    passphrase,
  );
}
```

await depositSol(ctx, "1");
await withdrawSol(ctx, "1", "<RECIPIENT_PUBLIC_KEY>");

`recipient` は受取人所有者の Base58 公開鍵です。`withdrawSol` はブラウザで証明を作成してから、選択されたリレイヤーへ送信します。同期と証明生成の実行中は進捗を表示し、入金時のウォレット承認を処理してください。デプロイ側では対応する SOL Pool、OracleConfig、リレイヤーが事前に設定済みである必要があります。

### 7. Mainnet SPL トークン：USDC と VOID

この mainnet デプロイでは、SPL Nova トークンとして `USDC` と `VOID` を使用できます。フロントエンドではこの 2 つの token 名を直接使い、カスタム Mint は渡さないでください。

| SDK token | Mint | Decimals | Nova Pool | 許容金額 |
| --- | --- | ---: | --- | --- |
| `USDC` | [`EPjFW…Dt1v`](https://solscan.io/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) | 6 | [`CGNt…Wo6k`](https://solscan.io/account/CGNtm4utUdTLk5B3SjHA5kzdkbD22Fo2DQCvPakVWo6k) | 0.1–10,000,000 USDC |
| `VOID`（オンチェーン ticker：`∅`） | [`J2bU…pump`](https://solscan.io/token/J2bUGZDxRDpsVfjZqKwn6yYCUKFmqzHgt8UajhGtpump) | 6 | [`Bko1…Bsz5`](https://solscan.io/account/Bko1EsrQdfmwzgmYUXWDznBemPEmPq25YEM45J5SBsz5) | 1–100,000,000 VOID |

上の Context は必要な feed をすでに設定しています。USDC の [`OracleConfig`](https://solscan.io/account/588mmPv6QyfGFYVGM5vuqNofkH1mTK4EjsiThyBPmnSf) は `0xc07d7198b8683c594dae1ca8e0a40b0059a30f80f7179ee4481b7dbc9c1fd9ab` を、VOID の [`OracleConfig`](https://solscan.io/account/E62UedNMiQm5m9JFAWnXo3hNhAUvjMnTRDcFiCs6jG7X) は `0x5ee19b1c371f5e085f161e8c32b300a6a178df4e6c4bf73ced62b58a2ccfb150` を使用します。

表の値は上記と同じ現在の入金/出金上限であり、変更される可能性があります。操作を有効化する前に `await voidify.nova.fetchNovaExternalAmountLimits(ctx, "USDC")`（または `"VOID"`）を実行して、現在の Pool 上限を取得してください。

```ts
import { voidify, type Context } from "@voidifydao/sdk";

type MainnetNovaSplToken = "USDC" | "VOID";

export async function depositSpl(
  ctx: Context,
  amount: string,
  token: MainnetNovaSplToken,
  passphrase?: string,
) {
  const { signature } = await voidify.nova.deposit(
    ctx,
    amount,
    token,
    passphrase,
  );
  return signature;
}

export function withdrawSpl(
  ctx: Context,
  amount: string,
  token: MainnetNovaSplToken,
  recipient: string,
  passphrase?: string,
) {
  return voidify.nova.withdraw(
    ctx,
    amount,
    recipient,
    undefined,
    undefined,
    false,
    token,
    passphrase,
  );
}

await depositSpl(ctx, "10", "USDC");
await withdrawSpl(ctx, "10", "VOID", "<RECIPIENT_PUBLIC_KEY>");
```

両方の Mint は legacy SPL Token program を使用します。Token-2022 やその他の SPL Mint には、現時点でデプロイ済み Nova Pool がありません。Pool と OracleConfig が存在しても、リレイヤーが現在利用可能であることや、Treasury に十分な流動性があることは保証されないため、UI でそれらの失敗を処理してください。SPL 入金には、接続済みウォレットの source ATA と十分な残高が必要です。リレイヤー経由の SPL 出金では、必要な受取 ATA はリレイヤーが作成し rent を負担します。トランザクション手数料または rent 用の SOL が不足すると、リクエストは HTTP 503 とコード `RELAYER_INSUFFICIENT_SOL` で失敗します。UI ではリトライ可能なリレイヤーエラーとして表示してください。

### セキュリティと UX

- パスフレーズとシリアライズ済み `note` は秘密情報として扱ってください。バックエンド、リレイヤー、ログ、分析、エラートラッカー、URL、クリップボード補助機能、ブラウザストレージのいずれにも送信しないでください。
- 暗号化された Nova output を再発見するには、同じウォレットとパスフレーズが必要です。IndexedDB を削除すると再同期されますが、これはシリアライズ済み Note を保存する理由にはなりません。
- HTTPS を使用し、資金を扱う前に RPC URL、program ID、証明アーティファクト、トークン Mint、feed を確認してください。
- 初回同期と証明生成には時間がかかることがあります。レンダーループではなくユーザー操作から実行し、ウォレットと進捗の状態を表示してください。

## Nova CLI

CLI はローカルで使う任意の Nova 操作ツールです。Node.js 22 以降が必要です。

### インストールと設定

```bash
npm install --global @voidifydao/sdk
voidify config init --type default

# mainnet の Nova Program ID を設定
voidify config set programId 4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4

# ローカル署名者と展開済み proof artifact のパスを設定
voidify config set keypair.path "/absolute/path/to/solana-keypair.json"
voidify config set proof.novaWasmPath "/absolute/path/to/nova-transaction.wasm"
voidify config set proof.novaZkeyPath "/absolute/path/to/nova-transaction.zkey"
```

デフォルトのテンプレートには mainnet RPC、ローカル SQLite パス、SOL/USDC/VOID のトークン情報と feed が含まれます。別の mainnet RPC を使う場合だけ `rpcUrl` を変更してください。CLI は Nova WASM/ZKey をダウンロードしないため、同じ release asset をダウンロードして展開し、上のコマンドで `proof.novaWasmPath` と `proof.novaZkeyPath` にローカルの `nova-transaction.wasm` と `nova-transaction.zkey` を指定します。

デフォルトの設定ファイルは、Linux/macOS では `$XDG_CONFIG_HOME/voidify/config.json`、`XDG_CONFIG_HOME` が未設定なら `~/.config/voidify/config.json` です。Windows では `%APPDATA%\voidify\config.json` を使用します。別の設定ファイルは `voidify -c ./voidify.json nova --help` のように `-c` で指定できます。

### Nova コマンド

```bash
# 入金
voidify nova deposit 1 --token SOL --passphrase

# 最新の Nova 残高を確認
voidify nova pool latest --token SOL --passphrase

# リレイヤー経由で出金
voidify nova withdraw 1 \
  --token SOL \
  --recipient "<RECIPIENT_PUBLIC_KEY>" \
  --passphrase

# 直接出金
voidify nova direct-withdraw 1 \
  --token SOL \
  --recipient "<RECIPIENT_PUBLIC_KEY>" \
  --passphrase

# プール、入金、出金の一覧
voidify nova pool list --token SOL --limit 20
voidify nova deposit list --token SOL --limit 20
voidify nova withdraw list --token SOL --limit 20
```

### CLI の安全上の注意

- `voidify nova deposit` は秘密情報であるシリアライズ済み Note を標準出力へ表示します。端末ログ、CI 出力、画面共有、履歴に残らないように扱ってください。
- `--passphrase <value>` のようなインラインのパスフレーズはシェル履歴やプロセス引数に残るため使用しないでください。現在の `--passphrase` 対話プロンプトは入力をエコー表示するため、秘密が露出しない信頼できる端末でのみ使ってください。
- シリアライズ済み Note をコマンド引数に貼り付けないでください。Note 操作を確認する場合は、まず `voidify nova note --help` を実行してください。
