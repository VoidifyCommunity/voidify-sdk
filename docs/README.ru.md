# @voidifydao/sdk

[English](../README.md) | [简体中文](./README.zh-CN.md) | Русский | [日本語](./README.ja.md)

[![npm version](https://img.shields.io/npm/v/%40voidifydao%2Fsdk.svg)](https://www.npmjs.com/package/@voidifydao/sdk)
[![license](https://img.shields.io/npm/l/%40voidifydao%2Fsdk.svg)](https://www.npmjs.com/package/@voidifydao/sdk)

Браузерный TypeScript SDK для добавления SOL- и SPL-депозитов Voidify Nova и выводов через relayer в Solana-фронтенд.

## Встраивание Nova в браузерный фронтенд

Фронтенд создаёт доказательства Nova локально, хранит данные синхронизации в IndexedDB, отправляет депозиты через подключённый кошелёк и передаёт доказательства вывода relayer.

### Что потребуется

- Браузер с IndexedDB, Web Crypto и `fetch`.
- Подключённый Solana-кошелёк, который подписывает транзакции и детерминированно подписывает сообщения.
- RPC URL для Solana mainnet-beta. В этом руководстве используется программа Voidify `4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4`.
- Совместимые публичные proof-артефакты. На шаге 3 скачайте `nova-transaction-artifacts.zip`, распакуйте `nova-transaction.wasm` и `nova-transaction.zkey` и разместите оба файла в приложении. SDK не скачивает и не распаковывает эти файлы. Если этот asset ещё не отображается, не продолжайте и не используйте proof-файлы от другого circuit.
- Совместимый relayer. Для указанного mainnet-развёртывания Nova поддерживает SOL, USDC и VOID; для SPL используйте только USDC и VOID.

### 1. Установка

```bash
npm install @voidifydao/sdk@3.1.2 @coral-xyz/anchor@^0.32.1 \
  @solana/web3.js@^1.98.4 @solana/spl-token@^0.4.14 buffer@^6.0.3
npm install --save-dev vite-plugin-node-polyfills@^0.25.0
```

### 2. Настройка browser bundle в Nuxt 4

SDK поддерживает только ESM. Поддерживаемый копируемый путь для этого выпуска — Nuxt 4 SPA (`ssr: false`) с настройкой ниже. Эта точная схема прошла проверку сборкой в Nuxt 4.4.2. Объедините объект `vite` со своей существующей конфигурацией Nuxt, а не объявляйте его дважды.

```ts
// nuxt.config.ts
import { nodePolyfills } from "vite-plugin-node-polyfills";

export default defineNuxtConfig({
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

Добавьте клиентский Nuxt plugin, чтобы код, использующий глобальный `Buffer`, получил браузерную реализацию:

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

Создавайте и используйте `Context` только в клиентском коде после готовности браузера и кошелька. Эта инструкция относится к Nuxt 4 SPA; Vite/React и Next.js не являются zero-config интеграциями и требуют отдельно проверенной эквивалентной настройки.

### 3. Скачать и раздавать Nova proof-артефакты

В Nuxt файлы в `public/` раздаются из корня сайта. Скачайте release, проверьте его и распакуйте в `public/artifacts`:

```bash
mkdir -p public/artifacts
curl -fL -O \
  https://github.com/VoidifyCommunity/voidify-ceremony-record/releases/download/v1.1.0/nova-transaction-artifacts.zip
curl -fL -O \
  https://github.com/VoidifyCommunity/voidify-ceremony-record/releases/download/v1.1.0/nova-transaction-artifacts.zip.sha256
shasum -a 256 -c nova-transaction-artifacts.zip.sha256
unzip -j nova-transaction-artifacts.zip -d public/artifacts
```

После распаковки браузерные URL должны быть `/artifacts/nova-transaction.wasm` и `/artifacts/nova-transaction.zkey`. Не передавайте URL ZIP-архива в SDK. При другом origin настройте CORS и используйте HTTPS.

### 4. Создание браузерного контекста

Создайте контекст после подключения кошелька и пересоздайте его при смене кошелька. Файлы доказательств должны соответствовать Nova circuit mainnet-развёртывания и быть доступны браузеру (с того же origin либо с включённым CORS).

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

  // Временный bridge: он не добавляет Node-only payer Keypair из Anchor.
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
    // Сохраняем adapter в качестве получателя метода.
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

`novaWasmPath` и `novaZkeyPath` должны указывать на распакованные файлы, которые раздаёт приложение, а не на URL ZIP-архива.

Обычный объект из `useWallet()` не является `Wallet` из `@coral-xyz/anchor`: текущая TypeScript-сигнатура SDK требует Node-ориентированный Anchor Wallet. Переходник выше — временное утверждение типа для адаптера с `publicKey`, `signTransaction` и `signMessage`; он не добавляет возможности кошелька и требует описанной выше настройки Nuxt browser bundle. Не создавайте `Context`, пока эти три возможности кошелька недоступны.

Передайте `signMessage` через `messageSigner`. Она должна возвращать одну и ту же подпись для одного и того же сообщения. Nova использует эту подпись вместе с необязательной парольной фразой для последующего восстановления того же приватного баланса. Для каждой операции с этим балансом используйте тот же кошелёк и парольную фразу. Три ID feed — это mainnet feed для SOL, USDC и VOID; они нужны для расчёта комиссии вывода USDC/VOID через relayer. Делайте имя IndexedDB уникальным для каждой сети и program deployment.

### 5. Текущие лимиты Nova в mainnet

И `deposit`, и `withdraw` используют один и тот же **включительный** диапазон external amount, который проверяет Nova Pool. Следующие значения mainnet были прочитаны из трёх pool-аккаунтов 2026-08-12:

| Токен | Nova Pool | Минимум | Максимум |
| --- | --- | ---: | ---: |
| `SOL` | [`AYUp…9rtR`](https://solscan.io/account/AYUpbbQx5faj6jnMeTwj7RshNByT7TEJdmtf3hhi9rtR) | 0.1 SOL | 1,000,000 SOL |
| `USDC` | [`CGNt…Wo6k`](https://solscan.io/account/CGNtm4utUdTLk5B3SjHA5kzdkbD22Fo2DQCvPakVWo6k) | 0.1 USDC | 10,000,000 USDC |
| `VOID` (ончейн-тикер `∅`) | [`Bko1…Bsz5`](https://solscan.io/account/Bko1EsrQdfmwzgmYUXWDznBemPEmPq25YEM45J5SBsz5) | 1 VOID | 100,000,000 VOID |

Это конфигурация pool на блокчейне, а не константы SDK. Протокол может её изменить, поэтому таблица — только текущая справка; перед включением формы или отправкой операции запрашивайте `fetchNovaExternalAmountLimits`:

```ts
const { minExternalAmount, maxExternalAmount } =
  await voidify.nova.fetchNovaExternalAmountLimits(ctx, "SOL");
```

Возвращаются `bigint` в raw-единицах. Сравнивайте их с `voidify.nova.parseNovaAmount(userInput, "SOL")`, а не фиксируйте числа из таблицы в приложении. Примеры ниже используют `"1"` SOL: сейчас это допустимая сумма, но диапазон может измениться.

### 6. SOL: депозит и вывод через relayer

Суммы — строки в UI-единицах, например `"1"`, а не JavaScript-числа с плавающей точкой. Обёртка ниже намеренно возвращает только подпись депозита: `result.note` — сериализованный секрет, который нельзя логировать, показывать, отправлять или сохранять в приложении.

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
    undefined, // Автоматически выбрать работоспособный relayer.
    undefined, // Использовать настройки синхронизации по умолчанию.
    false, // Не передавать relayer RPC URL фронтенда.
    "SOL",
    passphrase,
  );
}
```

await depositSol(ctx, "1");
await withdrawSol(ctx, "1", "<RECIPIENT_PUBLIC_KEY>");

`recipient` — base58 public key владельца адреса назначения. `withdrawSol` создаёт доказательство в браузере и отправляет его выбранному relayer. Показывайте ход выполнения, пока работают синхронизация и генерация доказательства, и обрабатывайте подтверждение кошелька для депозитов. Для развёртывания должны быть заранее настроены соответствующие SOL Pool, OracleConfig и совместимый relayer.

### 7. Mainnet SPL-токены: USDC и VOID

Для указанного mainnet-развёртывания доступны Nova Pool для SOL, USDC и VOID. Для SPL-интеграции используйте только `USDC` и `VOID`; не передавайте кастомный mint.

| Токен SDK | Mint | Decimals | Nova Pool | Допустимая сумма |
| --- | --- | ---: | --- | --- |
| `USDC` | [`EPjFW…Dt1v`](https://solscan.io/token/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) | 6 | [`CGNt…Wo6k`](https://solscan.io/account/CGNtm4utUdTLk5B3SjHA5kzdkbD22Fo2DQCvPakVWo6k) | 0.1–10,000,000 USDC |
| `VOID` (ончейн-тикер `∅`) | [`J2bU…pump`](https://solscan.io/token/J2bUGZDxRDpsVfjZqKwn6yYCUKFmqzHgt8UajhGtpump) | 6 | [`Bko1…Bsz5`](https://solscan.io/account/Bko1EsrQdfmwzgmYUXWDznBemPEmPq25YEM45J5SBsz5) | 1–100,000,000 VOID |

В приведённый выше `Context` уже добавлены mainnet feed для этих токенов: [`OracleConfig` USDC](https://solscan.io/account/588mmPv6QyfGFYVGM5vuqNofkH1mTK4EjsiThyBPmnSf) использует `0xc07d7198b8683c594dae1ca8e0a40b0059a30f80f7179ee4481b7dbc9c1fd9ab`, а [`OracleConfig` VOID](https://solscan.io/account/E62UedNMiQm5m9JFAWnXo3hNhAUvjMnTRDcFiCs6jG7X) использует `0x5ee19b1c371f5e085f161e8c32b300a6a178df4e6c4bf73ced62b58a2ccfb150`.

Лимиты в таблице совпадают с текущими лимитами депозита/вывода выше и могут меняться. Перед показом формы или отправкой операции получите актуальные лимиты Pool через `await voidify.nova.fetchNovaExternalAmountLimits(ctx, "USDC")` (или `"VOID"`).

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

Оба mint используют legacy SPL Token program. Token-2022 и другие SPL mint не поддерживаются этим Nova-развёртыванием. Pool и OracleConfig не гарантируют, что relayer сейчас доступен или что в его treasury достаточно ликвидности, поэтому обрабатывайте эти ошибки в интерфейсе. Для SPL-депозита у подключённого кошелька должен быть source ATA и достаточный баланс. При relayed SPL-выводе relayer при необходимости создаёт ATA получателя и оплачивает rent. Если ему не хватает SOL на комиссию транзакции или rent, запрос завершится HTTP 503 с кодом `RELAYER_INSUFFICIENT_SOL`; покажите это как ошибку relayer, которую можно повторить.

## Безопасность и UX

- Считайте парольную фразу и сериализованную `note` секретами. Никогда не передавайте их backend, relayer, в логи, аналитику, error tracker, URL, clipboard helper или browser storage.
- Для повторного обнаружения зашифрованных Nova outputs нужны тот же кошелёк и парольная фраза. Очистка IndexedDB вызывает повторную синхронизацию; это не повод сохранять сериализованные Note.
- Используйте HTTPS и проверяйте RPC URL, program ID, proof-артефакты, token mint и feed перед операциями со средствами.
- Первоначальная синхронизация и генерация доказательства могут занять время. Запускайте операции по действию пользователя, а не из render loop, и показывайте состояния кошелька и выполнения.

## Nova CLI

CLI — необязательный локальный инструмент для работы с Nova; для него требуется Node.js 22 или новее.

### Установка и конфигурация

```bash
npm install --global @voidifydao/sdk
voidify config init --type default

# Установите Program ID Nova в mainnet
voidify config set programId 4WJnXP7mFxFY45SYvfyGDwEBdcwafVqdgbYYSHpoded4

# Укажите локального подписанта и распакованные proof-артефакты
voidify config set keypair.path "/absolute/path/to/solana-keypair.json"
voidify config set proof.novaWasmPath "/absolute/path/to/nova-transaction.wasm"
voidify config set proof.novaZkeyPath "/absolute/path/to/nova-transaction.zkey"
```

Шаблон по умолчанию уже содержит mainnet RPC, путь к локальной SQLite-базе и метаданные/feeds для SOL, USDC и VOID. Меняйте `rpcUrl`, только если используете другой mainnet RPC. CLI не загружает Nova WASM или ZKey автоматически: скачайте и распакуйте тот же release asset, затем укажите локальные `nova-transaction.wasm` и `nova-transaction.zkey` командами выше.

По умолчанию путь к конфигурации:

- Linux/macOS: `$XDG_CONFIG_HOME/voidify/config.json`, а если `XDG_CONFIG_HOME` не задана — `~/.config/voidify/config.json`;
- Windows: `%APPDATA%\voidify\config.json`.

Другой файл конфигурации можно передать через `-c`:

```bash
voidify -c ./voidify.json nova --help
```

### Команды Nova

```bash
# Депозит
voidify nova deposit 1 --token SOL --passphrase

# Последний доступный баланс
voidify nova pool latest --token SOL --passphrase

# Вывод через relayer
voidify nova withdraw 1 \
  --token SOL \
  --recipient "<RECIPIENT_PUBLIC_KEY>" \
  --passphrase

# Прямой вывод без relayer
voidify nova direct-withdraw 1 \
  --token SOL \
  --recipient "<RECIPIENT_PUBLIC_KEY>" \
  --passphrase

# Списки commitments, депозитов и выводов
voidify nova pool list --token SOL --limit 20
voidify nova deposit list --token SOL --limit 20
voidify nova withdraw list --token SOL --limit 20
```

### Безопасность CLI

- `voidify nova deposit` печатает сериализованную секретную `Note` в stdout. Не перенаправляйте и не записывайте этот вывод в логи, историю терминала или общие файлы.
- Не передавайте парольную фразу прямо в командной строке: она может попасть в историю shell и список процессов. `--passphrase` без значения запрашивает её интерактивно, но текущий интерактивный запрос отображает ввод.
- Не вставляйте сериализованную `Note` в аргументы командной строки. Для доступных команд работы с Note используйте `voidify nova note --help`.
