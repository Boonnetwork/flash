# FlashArb: Modular Multi-Hop Flash Loan Arbitrage Bot

A full-stack, mobile-friendly **web app + PWA** for running a low-latency flash-loan
arbitrage bot on EVM Layer-2 networks (Base, Arbitrum, and any chain you add).

**Zero hardcoding:** networks, RPCs, DEX routers/factories, tokens and pairs are
all configured from the dashboard and stored in SQLite. Nothing chain-specific
lives in the code.

---

## Architecture

| Workspace | Stack | Role |
|-----------|-------|------|
| `contracts/` | Solidity 0.8.24 + Hardhat | `FlashArbExecutor`: multi-hop swap executor with flash-loan callback, strict profit gate, pause/withdraw |
| `backend/` | Node + TypeScript + viem + Express + ws + Prisma/SQLite | RPC pool, quote fetcher, graph pathfinder, gas/L1-fee simulator, private relay sender, REST + WS API |
| `frontend/` | Next.js 15 App Router + Tailwind + PWA | Dark-mode control center and no-code configuration manager |

Flow: the engine builds a token graph from your active DEXs/tokens/pairs, finds cycles,
quotes each hop, simulates the exact `executeArbitrage` call, and (unless dry-run)
submits the best route via public RPC or a private relay.

---

## Requirements

- Node.js 20+ (tested on 24)
- npm 10+
- Optional: a Solidity toolchain is bundled via Hardhat (no global install needed)

---

## Local setup

```bash
# 1. Install all workspaces
npm install

# 2. Backend env
cp backend/.env.example backend/.env
#    edit backend/.env: set WALLET_ENCRYPTION_KEY to a 32-byte hex key:
#    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. Database (SQLite) + seed (Base & Arbitrum defaults, admin user)
npm run db:push
npm run db:seed

# 4. Contracts (compile + test)
npm run contracts:test

# 5. Run the backend API   -> http://localhost:4000
npm run dev:backend

# 6. In a second terminal, run the dashboard -> http://localhost:3000
npm run dev:frontend
```

Log in with **admin / changeme**, then change the password. Dry-run is on by default.

### Configure it in the UI

1. **Networks & RPCs**: pick your network, add RPC endpoints (free or paid), ping them,
   set the flash-loan vault and the deployed executor address.
2. **DEXs**: add each DEX with its router + factory and protocol type (V2 / V3 / Solidly).
3. **Tokens & Pairs**: paste token addresses (symbol/decimals auto-fetched), then
   **Auto-discover from factory** to populate pairs, or add them manually.
4. **Strategy**: set min profit, gas cap, slippage, hops (2/3/4), trade size.
5. **Control**: Start the bot. Keep dry-run on until you've watched the live feed.

---

## Deploying the executor contract

```bash
cd contracts
cp .env.example .env          # set DEPLOYER_PRIVATE_KEY (and optional RPC urls)
npm run deploy:base          # or: npm run deploy:arbitrum
```

Paste the printed address into **Networks & RPCs → Executor contract**.

---

## Production deploy (Ubuntu VPS + PM2)

```bash
# --- on the VPS ---
sudo apt update && sudo apt install -y git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo npm i -g pm2

git clone <your-repo> flasharb && cd flasharb
npm install

# backend env + db
cp backend/.env.example backend/.env     # edit secrets!
npm run db:push && npm run db:seed

# contracts
cd contracts && cp .env.example .env && npm run compile && cd ..

# frontend build (API URL is baked in at build time)
cd frontend
echo "NEXT_PUBLIC_API_URL=https://your-domain.example" > .env.local
npm run build
cd ..

# start with PM2
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup            # follow the printed command to enable on boot
```

`ecosystem.config.cjs` runs the backend (port 4000) and the Next.js server (port 3000).
Put nginx/caddy in front and terminate TLS there.

### Security checklist before going live

- [ ] Change the admin password.
- [ ] Set a strong `WALLET_ENCRYPTION_KEY` and back it up (losing it loses the wallet key).
- [ ] Serve over HTTPS only; the session token travels in headers/query.
- [ ] Use a dedicated executor wallet funded only with gas.
- [ ] Keep dry-run on until you trust the routes.
- [ ] Back up `backend/prisma/dev.db`.

---

## Scripts (root)

| Command | Does |
|---------|------|
| `npm run dev:backend` | Backend with hot reload |
| `npm run dev:frontend` | Next.js dev server |
| `npm run build` | Build backend, compile contracts, build frontend |
| `npm run test` | Contract test suite |
| `npm run db:push` / `db:seed` / `db:studio` | Database lifecycle |
| `npm run contracts:test` | Compile + test contracts |

---

## Honest limitations

- Profit is not guaranteed. The contract reverts atomically if net profit is below
  your threshold, so a failed trade costs gas, never principal, but slippage, MEV,
  and fee-on-transfer tokens can still eat into returns.
- V2/Solidly quotes are reserve-math approximations; V3 uses the on-chain Quoter
  when a quoter is configured.
- Validate on live networks with small capital and dry-run first.
