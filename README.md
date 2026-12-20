<picture>
  <source media="(prefers-color-scheme: dark)" srcset="readme/shock-wallet-dark.svg">
  <img src="readme/shock-wallet-light.svg" alt="ShockWallet" width="420">
</picture>

![GitHub last commit](https://img.shields.io/github/last-commit/shocknet/wallet2?style=flat-square)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](https://github.com/shocknet/wallet2/pulls)
[![Chat](https://img.shields.io/badge/chat-on%20Telegram-blue?style=flat-square)](https://t.me/ShockBTC)
[![X @ShockBTC](https://img.shields.io/badge/follow-%40ShockBTC-black?style=flat-square&logo=x&logoColor=white)](https://x.com/ShockBTC)

### A Nostr-native Lightning wallet and operator dashboard for Lightning.Pub.

Mobile Lightning nodes cannot receive payments while offline, centralized swap gateways add fees and trust, and opening a channel for every app and device does not scale. Sharing an always-online self-custodial node with friends and family ("Uncle Jim") solves those problems, but historically required managing DNS, SSL, port forwarding, or Tor.

ShockWallet is the reference client for [Lightning.Pub](https://github.com/shocknet/Lightning.Pub). It connects to one or more Lightning.Pub nodes over commodity Nostr relays with NIP-44 end-to-end encryption — no port forwarding, Tor, or custom domain required.

Built with React, Ionic, Capacitor, and Vite from a single codebase for Web/PWA, Android, and iOS.

## Try It Now

**[Web Browser / PWA](https://my.shockwallet.app)** | **[Android APK](https://github.com/shocknet/wallet2/releases/latest)** | **[iOS TestFlight](https://testflight.apple.com/join/soZAKZWj)**

> [!WARNING]
> ShockWallet is under active development. Please report bugs or UX issues on the [issue tracker](https://github.com/shocknet/wallet2/issues). For security vulnerabilities, see [SECURITY.md](SECURITY.md).

## Features

- **Multi-Node Connections** — Connect to multiple Lightning.Pub nodes at the same time. Paste or scan an `nprofile`, an invite code/link from a node operator, or an admin pairing string to get started.
- **Multi-Account & Device Sync** — Switch between multiple profiles on one device. Sign in with email or bring your own Nostr keys (generated, imported, file backup, or NIP-07 browser extension), with encrypted multi-device state sync via NIP-78.
- **CLINK Native** — Built on [CLINK](https://clinkme.dev) for static offers (`noffer`), automatic Lightning Address enrollment (`@shockwallet.app` or your own [Bridgelet](https://github.com/shocknet/bridgelet)), and pre-authorized Linked Apps (`ndebit`) with spending controls.
- **Automation & Swaps** — Schedule recurring payments, manage external app payment authorizations, and run on-chain/Lightning swaps.
- **Encrypted Push Notifications** — Receive payment and node alerts on Web, Android, and iOS.
- **Built-in Node Operator Dashboard** — Pairing a Lightning.Pub admin connection string unlocks the full node dashboard right inside ShockWallet (hidden from guest users).

### Connecting & Receiving

Paste or scan a Lightning.Pub `nprofile`, invite link, or admin connection string from **Node Connections**, then receive via Lightning Address, CLINK Noffer, on-chain, or BOLT11 invoice:

<p>
  <img src="readme/add-source.png" width="260" alt="ShockWallet Add Source screen">
  &nbsp;&nbsp;
  <img src="readme/receive.png" width="260" alt="ShockWallet Receive screen">
</p>

### Node Operator Dashboard

Once paired as a Lightning.Pub administrator, the **Dashboard** appears in the menu with **Overview**, **Assets** (on-chain UTXO origins & liabilities), **Earnings**, **Backups**, **Channels**, **Peers**, **Routing**, **Users & Invite Links**, **Swaps**, and **Manage** settings.

<img src="readme/dashboard-overview.png" width="720" alt="ShockWallet node dashboard, Overview">

<img src="readme/dashboard-channels.png" width="720" alt="ShockWallet node dashboard, Channels">

## Build from Source

Requires Node.js 24+.

```bash
git clone https://github.com/shocknet/wallet2
cd wallet2
npm ci
npm install -g @ionic/cli native-run cordova-res
cp env.production.example .env
```

Edit `.env` to configure relays, app URL, and bridge settings (or start from `env.development.example` for local development).

### Local Development & Tests

```bash
npm run dev        # start Vite dev server
npm run test.unit  # run Vitest unit tests
npm run lint       # run ESLint
```

### Self-Hosting the PWA

Build production static files into `dist/`:

```bash
npm run build:web
```

Example Caddy configuration:

```caddy
your-domain.com {
    encode zstd gzip

    handle {
        root * /path/to/your/wallet2/dist
        try_files {path} /index.html
        file_server
    }

    header {
        X-Frame-Options "SAMEORIGIN"
        Content-Security-Policy "frame-ancestors 'self'"
    }
}
```

### Android

```bash
npm run build:android        # build web assets for Android
npm run android:sync         # build and sync Capacitor Android project
npm run android:release:apk  # build release APK via Gradle
```

### iOS

```bash
npm run build:ios            # build web assets for iOS
npx cap sync ios             # sync Capacitor iOS project (open in Xcode to archive/run)
```

## Documentation

For guides, setup instructions, and FAQs, visit [docs.shock.network](https://docs.shock.network).

## Support Development

> [!IMPORTANT]
> ShockWallet and Lightning.Pub are free software. If you would like to see continued development, please show your [**support**](https://github.com/sponsors/shocknet) 😊

<img src="https://www.gnu.org/graphics/agplv3-with-text-162x68.png" alt="AGPL-3.0">
