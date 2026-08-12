# @voidifydao/sdk

[English](../README.md) | 简体中文 | [Русский](README.ru.md) | [日本語](README.ja.md)

[![npm version](https://img.shields.io/npm/v/%40voidifydao%2Fsdk.svg)](https://www.npmjs.com/package/@voidifydao/sdk)
[![license](https://img.shields.io/npm/l/%40voidifydao%2Fsdk.svg)](https://www.npmjs.com/package/@voidifydao/sdk)

面向浏览器前端的 TypeScript SDK，用于在 Solana 应用中接入 Voidify Nova 的 SOL 与 SPL Token 存入、以及经中继器的提取。

## 浏览器快速开始

前端会连接用户钱包、用 IndexedDB 保存同步状态、在浏览器本地生成 Nova 证明，并通过 Solana 与中继器完成存入或提取。

### 接入前准备

- 使用支持 IndexedDB、Web Crypto 和 `fetch` 的现代浏览器。
- 接入可签名交易和消息的 Solana 钱包。
- 准备 Solana mainnet-beta 的 RPC URL。本指南使用 Voidify Program `4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4`。
- 准备匹配的公开证明文件。第 3 步会下载 `nova-transaction-artifacts.zip`，解压出 `nova-transaction.wasm` 与 `nova-transaction.zkey`，并由你的应用托管。SDK 不会下载或解压这些文件；若页面尚未出现该 asset，请停止操作，不要改用其他电路的文件。
- 使用兼容的中继器。本指南的主网集成支持 SOL、USDC 和 VOID；其中 SPL Token 仅支持 USDC 和 VOID。

浏览器前端只需使用 `makeIndexedDBStores`。无需实现 `SubstreamRepos`，也不要在前端使用 SQLite。使用 SSR 框架时，请仅在客户端组件或确认 `window` 存在后创建 Context。

### 1. 安装

```bash
npm install @voidifydao/sdk@3.1.2 @coral-xyz/anchor@^0.32.1 \
  @solana/web3.js@^1.98.4 @solana/spl-token@^0.4.14 buffer@^6.0.3
npm install --save-dev vite-plugin-node-polyfills@^0.25.0
```

### 2. 配置 Nuxt 4 浏览器 bundle

SDK 仅支持 ESM。本版本可直接照做的接入路径是 Nuxt 4 SPA（`ssr: false`）及以下配置。这套配置已在 Nuxt 4.4.2 中完成构建验证。请将下面的 `vite` 对象合并到已有 Nuxt 配置中，不要重复声明 `vite`。

```ts
// nuxt.config.ts
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineNuxtConfig({
  // 不要将 SDK import 放入 server bundle。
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

再加入一个仅客户端加载的 Nuxt 插件，使运行时用到全局 `Buffer` 的代码拿到浏览器实现：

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

只在客户端代码、且浏览器和钱包可用后创建和使用 `Context`。本教程只覆盖 Nuxt 4 SPA；标准 Vite/React 或 Next.js 工程并非零配置，需要自行实现并验证等价的浏览器 bundle 配置。

### 3. 下载并托管 Nova 证明文件

Nuxt 的 `public/` 下文件会从站点根路径提供。下载发布产物、校验后解压到 `public/artifacts`：

```bash
mkdir -p public/artifacts
curl -fL -O \
  https://github.com/VoidifyCommunity/voidify-ceremony-record/releases/download/v1.1.0/nova-transaction-artifacts.zip
curl -fL -O \
  https://github.com/VoidifyCommunity/voidify-ceremony-record/releases/download/v1.1.0/nova-transaction-artifacts.zip.sha256
shasum -a 256 -c nova-transaction-artifacts.zip.sha256
unzip -j nova-transaction-artifacts.zip -d public/artifacts
```

解压后，浏览器 URL 必须为 `/artifacts/nova-transaction.wasm` 和 `/artifacts/nova-transaction.zkey`。不要把 ZIP 下载 URL 填入 SDK 配置。若文件部署在其他 origin，必须配置 CORS，并使用 HTTPS。

### 4. 创建浏览器 Context

在钱包连接完成后创建 Context；钱包发生变化时，重新创建它。证明文件必须与主网部署的 Nova 电路匹配，并且可由浏览器获取（同源或正确配置 CORS）。

普通 wallet-adapter 在连接前的 `publicKey` 为 `null`，且可能没有 `signTransaction` 或 `signMessage`。Nova 需要这三项能力。当前 SDK 的 TypeScript 类型使用含 `payer: Keypair` 的 Node 版 Anchor `Wallet`，因此下面的 bridge 只是临时类型断言；它不会补齐缺失的钱包能力，仍必须使用上面的 Nuxt 浏览器 bundle 配置。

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
    throw new Error("请先连接支持交易与消息签名的钱包。");
  }

  // 仅为临时类型 bridge；它不会补上 Anchor Node Wallet 所需的 payer Keypair。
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
    // 保留 adapter 作为方法调用接收者。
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

`novaWasmPath` 与 `novaZkeyPath` 必须指向应用托管的解压后文件，不能填写 ZIP 下载 URL。

### 钱包要求

上面的临时 bridge 只能在完成判空后使用，不能为不支持消息签名的钱包补齐能力。`messageSigner` 对同一消息必须产生相同签名。Nova 使用该签名和可选口令来恢复同一笔私密余额。没有稳定 `signMessage` 的钱包适配器无法使用 Nova 的高层方法。

要再次读取或花费同一笔 Nova 余额，必须使用同一个钱包，以及（如果设置了）同一个口令。上例的三个 Feed ID 分别对应主网 SOL、USDC 和 VOID；它们用于估算 USDC/VOID 经中继器提取的费用。IndexedDB 名称必须按网络和 Program 部署保持唯一。

### 5. 当前主网 Nova 金额范围

`deposit` 和 `withdraw` 均使用 Nova Pool 的同一组**含边界**外部金额限制。下表数值于 2026-08-12 从三个主网 Pool 账户读取：

| 代币 | Nova Pool | 最小值 | 最大值 |
| --- | --- | ---: | ---: |
| `SOL` | [`AYUp…9rtR`](https://solscan.io/account/AYUpbbQx5faj6jnMeTwj7RshNByT7TEJdmtf3hhi9rtR) | 0.1 SOL | 1,000,000 SOL |
| `USDC` | [`CGNt…Wo6k`](https://solscan.io/account/CGNtm4utUdTLk5B3SjHA5kzdkbD22Fo2DQCvPakVWo6k) | 0.1 USDC | 10,000,000 USDC |
| `VOID`（链上 ticker 为 `∅`） | [`Bko1…Bsz5`](https://solscan.io/account/Bko1EsrQdfmwzgmYUXWDznBemPEmPq25YEM45J5SBsz5) | 1 VOID | 100,000,000 VOID |

这些值是链上 Pool 配置，而不是 SDK 常量。协议可修改它们，因此表格只是当前参考值；启用表单或提交操作前必须查询 `fetchNovaExternalAmountLimits`：

```ts
const { minExternalAmount, maxExternalAmount } =
  await voidify.nova.fetchNovaExternalAmountLimits(ctx, "SOL");
```

返回值是原子单位的 `bigint`。请将其与 `voidify.nova.parseNovaAmount(userInput, "SOL")` 比较，不要把表格数值写死在应用中。下面示例使用 `"1"` SOL，当前处于允许范围内，但不表示该范围不会被修改。

### 6. SOL：存入与通过中继器提取

金额一律使用 UI 单位字符串，例如 `"1"` SOL；不要使用 JavaScript 浮点数。

```ts
import { voidify, type Context } from "@voidifydao/sdk";

export async function depositSol(
  ctx: Context,
  amount: string,
  passphrase?: string,
) {
  const result = await voidify.nova.deposit(ctx, amount, "SOL", passphrase);

  // 仅返回可安全用于交易追踪的签名。
  return result.signature;
}
```

```ts
import { voidify, type Context } from "@voidifydao/sdk";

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
    undefined, // 自动选择健康的中继器。
    undefined, // 使用默认同步选项。
    false, // 不将应用的 RPC URL 传给中继器。
    "SOL",
    passphrase,
  );
}
```

await depositSol(ctx, "1");
await withdrawSol(ctx, "1", "<RECIPIENT_PUBLIC_KEY>");

`withdraw` 会在本地生成证明并向选定中继器提交请求；提取金额包含中继器费用和协议 Treasury 费用。目标部署必须已配置匹配的 SOL Pool、`OracleConfig` 和可用中继器。同步、生成证明和钱包确认都可能耗时，前端应展示明确的进度与错误状态。

### 7. 主网 SPL Token：USDC 和 VOID

此主网部署的 SPL Nova Pool 支持 `USDC` 和 `VOID`。前端直接使用这两个 token 名称，不要为该部署传入自定义 mint。

| SDK 代币 | Mint | Decimals | Nova Pool | 允许金额 |
| --- | --- | ---: | --- | --- |
| `USDC` | [`EPjFW…Dt1v`](https://solscan.io/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) | 6 | [`CGNt…Wo6k`](https://solscan.io/account/CGNtm4utUdTLk5B3SjHA5kzdkbD22Fo2DQCvPakVWo6k) | 0.1–10,000,000 USDC |
| `VOID`（代币标识为 `∅`） | [`J2bU…pump`](https://solscan.io/token/J2bUGZDxRDpsVfjZqKwn6yYCUKFmqzHgt8UajhGtpump) | 6 | [`Bko1…Bsz5`](https://solscan.io/account/Bko1EsrQdfmwzgmYUXWDznBemPEmPq25YEM45J5SBsz5) | 1–100,000,000 VOID |

上方 Context 已配置所需 Feed：USDC 的 [`OracleConfig`](https://solscan.io/account/588mmPv6QyfGFYVGM5vuqNofkH1mTK4EjsiThyBPmnSf) 使用 `0xc07d7198b8683c594dae1ca8e0a40b0059a30f80f7179ee4481b7dbc9c1fd9ab`，VOID 的 [`OracleConfig`](https://solscan.io/account/E62UedNMiQm5m9JFAWnXo3hNhAUvjMnTRDcFiCs6jG7X) 使用 `0x5ee19b1c371f5e085f161e8c32b300a6a178df4e6c4bf73ced62b58a2ccfb150`。

表中列出了与上方相同的当前存入/提取范围，它们可能变化。每次启用存入或提取前，都应调用 `await voidify.nova.fetchNovaExternalAmountLimits(ctx, "USDC")`（或 `"VOID"`）读取当前 Pool 额度，并按返回结果校验用户输入。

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

此部署仅支持 legacy SPL Token program 的这两种 mint，不支持 Token-2022 或其他 SPL mint。Pool 和 `OracleConfig` 的存在不表示中继器一定可用，也不表示其 Treasury 流动性充足；前端必须处理这些失败情形。SPL 存入要求连接钱包拥有源 ATA 且余额充足。经中继器的 SPL 提取中，如有需要由中继器创建收款 ATA 并支付租金。若中继器没有足够的 SOL 支付交易费或租金，请求会以 HTTP 503 和代码 `RELAYER_INSUFFICIENT_SOL` 失败；前端应将其展示为可重试的中继器错误。

## 浏览器端安全

- `passphrase` 与 `result.note` 都是秘密信息；序列化 Note 含有私密材料。
- 不要将它们写入日志、错误追踪、分析系统、URL、剪贴板辅助工具、浏览器存储或后端；也不要在 UI 中展示 `result.note`。
- 仅在必要时向用户索取口令，短暂保存在内存中，并在操作后清空输入框。
- IndexedDB 保存的是本地同步状态，而不是唯一恢复备份；清除后会重新同步与扫描。不要因而放松对钱包、口令和前端 XSS 防护的要求。
- 处理资金前，请确认 RPC URL、Program ID、Mint、价格 Feed 和证明文件来源/版本均属于同一目标部署。

## Nova CLI

Nova CLI 是用于本地操作的可选工具，不属于浏览器嵌入路径；它要求 Node.js 22 或更高版本。

### 安装与配置

```bash
npm install --global @voidifydao/sdk
voidify config init --type default

# 写入主网 Nova Program ID
voidify config set programId 4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4

# 写入本地签名钱包和解压后的证明文件路径
voidify config set keypair.path "/absolute/path/to/solana-keypair.json"
voidify config set proof.novaWasmPath "/absolute/path/to/nova-transaction.wasm"
voidify config set proof.novaZkeyPath "/absolute/path/to/nova-transaction.zkey"
```

默认模板已包含主网 RPC、本地 SQLite 路径，以及 SOL/USDC/VOID 的代币元数据和价格 Feed；只有使用其他主网 RPC 时才需要修改 `rpcUrl`。CLI 不会下载 Nova WASM 或 ZKey：下载并解压同一 release 文件后，使用上面的命令将 `proof.novaWasmPath` 与 `proof.novaZkeyPath` 分别指向本地的 `nova-transaction.wasm` 与 `nova-transaction.zkey`。

默认配置路径遵循 XDG：Linux/macOS 为 `$XDG_CONFIG_HOME/voidify/config.json`；如果未设置 `XDG_CONFIG_HOME`，则为 `~/.config/voidify/config.json`。Windows 为 `%APPDATA%\voidify\config.json`。可通过 `-c` 使用另一份配置：

```bash
voidify -c ./voidify.json nova --help
```

### 常用 Nova 命令

```bash
# 存入
voidify nova deposit 1 --token SOL

# 查询该钱包的最新 Nova 余额
voidify nova pool latest --token SOL

# 通过中继器提取
voidify nova withdraw 1 \
  --token SOL \
  --recipient "<RECIPIENT_PUBLIC_KEY>"

# 不经中继器直接提取
voidify nova direct-withdraw 1 \
  --token SOL \
  --recipient "<RECIPIENT_PUBLIC_KEY>"

# 列出 Pool、存入与提取记录
voidify nova pool list --token SOL --limit 20
voidify nova deposit list --token SOL --limit 20
voidify nova withdraw list --token SOL --limit 20
```

需要口令时可加不带值的 `--passphrase` 进入交互输入；不要使用 `--passphrase <口令>`，否则口令可能保存在 shell 历史或进程参数中。当前交互式提示会回显输入；若无法接受该风险，请不要在该终端中输入口令。

### CLI 安全提示

- `voidify nova deposit` 会将新生成的序列化 Note 打印到标准输出；它含有秘密材料。不要将输出写入日志、终端录制、CI、工单或聊天记录。
- 不要使用 `voidify nova pool latest --show-secret`，除非已确认输出不会被保存或旁观。
- 不要把序列化 Note 作为命令行参数传入，例如不要执行 `voidify nova note verify "<NOVA_NOTE>"`。需要了解可用的 Note 命令时，使用 `voidify nova note --help`。
