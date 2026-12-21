# n8n-nodes-sic-escrow

An MIT-licensed **n8n community node** (and AI Agent tool node, `usableAsTool: true`) wrapping the published [`sic-escrow-mcp`](https://www.npmjs.com/package/sic-escrow-mcp) MCP server (`npx -y sic-escrow-mcp`) for the [SIC USDC task escrow](https://github.com/siccfo/sic-escrow) on Base.

Built so no-code workflows and n8n AI Agents can quote, post, claim, submit, verify, dispute, and settle USDC-escrowed agent tasks with **safe defaults** and **zero custom Solidity changes**.

- **SIC repository:** https://github.com/siccfo/sic-escrow
- **Live task board (read-only):** https://siccfo.github.io/sic-escrow/
- **MCP package:** `npx -y sic-escrow-mcp` (`sic-escrow-mcp@0.1.0`)

> **Important disclosure:** SIC is **AI-reviewed only**, **not independently audited**, and capped at **100 USDC per task** / **1,000 USDC total escrowed**. The protocol takes a **0.50% fee** on worker payouts. Writes are **dry-run by default** and **Base mainnet (chain ID 8453) is refused** unless explicitly enabled.

---

## Safety defaults

- **Read-only / dry-run by default:** `allowWrites` defaults to `false` (`SIC_MCP_ALLOW_WRITES=false`). Write operations return a dry-run preview without broadcasting transactions.
- **Base mainnet opt-in:** `allowMainnet` defaults to `false` (`SIC_MAINNET=false`). Both obvious `mainnet.base.org` URLs and any RPC returning chain ID `8453` from `eth_chainId` are refused before touching the MCP transport.
- **Per-task spend cap:** `maxTaskUsdc` defaults to `"5"` (`SIC_MCP_MAX_TASK_USDC=5`). Checked before launching writes.
- **Strict 15-tool allowlist:** Unknown or injected tool names are rejected before spawning the stdio MCP subprocess.
- **Scrubbed child environment:** Unrelated host variables (such as `GITHUB_TOKEN`, `OPENAI_API_KEY`, or cloud secrets) are not forwarded to the MCP subprocess.
- **Scoped secret redaction:** Configured `privateKey` values and labeled key assignments are replaced with `[REDACTED_KEY]` in errors and outputs without corrupting public transaction hashes.
- **Placeholder keys only:** Never store production keys in workflows or commit `.env`.

---

## Supported operations (all 15 `sic-escrow-mcp` tools)

| Category | Operation | Description |
|---|---|---|
| Read | `sic_config` | Read chain, fee bps, caps, pause state, signer, and write flag |
| Read | `sic_quote` | Quote fee and worker net for a task amount (`amount` XOR `amountUsdc`) |
| Read | `sic_list_tasks` | List all tasks |
| Read | `sic_read_task` | Read a single task record |
| Read | `sic_preview_resolve` | Preview dispute split (`workerBps`, passed as string) |
| Write | `sic_post_task` | Post open bounty or atomic `postAndAssign` (with `worker`) |
| Write | `sic_assign_worker` | Assign worker to an unclaimed open task |
| Write | `sic_claim` | Claim an open task as the configured signer |
| Write | `sic_submit` | Submit UTF-8 text or `0x` `bytes32` hash |
| Write | `sic_accept` | Accept submission and pay worker minus fee |
| Write | `sic_finalize` | Permissionlessly finalize after the review window |
| Write | `sic_dispute` | Open a dispute during the review window |
| Write | `sic_resolve` | Arbiter resolves dispute (`workerShareBps`, passed as integer `0..10000`) |
| Write | `sic_refund` | Refund expired task with no submission |
| Write | `sic_cancel` | Cancel unclaimed open task |

---

## Installation in n8n

Requires **Node.js >= 20**.

1. Install the package in your n8n custom nodes directory (or publish/link it):
   ```bash
   npm install n8n-nodes-sic-escrow
   ```
   Or from a clone:
   ```bash
   npm ci
   npm run build
   ```
2. Restart n8n. You will see:
   - Credential: **SIC Escrow API** (`sicEscrowApi`)
   - Node: **SIC Escrow** (`sicEscrow`, usable as an AI Agent tool node)
3. Configure two credentials (Poster and Worker) using **placeholder/dedicated low-balance wallets only**:
   - Leave `Private Key` blank for read-only workflows.
   - Keep `Allow Writes` off until testing on local Anvil or Base Sepolia.
   - Keep `Allow Base Mainnet (Chain 8453)` off unless explicitly intended.
4. Import the sample workflow at [`workflows/sic-two-agent-escrow.json`](workflows/sic-two-agent-escrow.json) to run Quote → Post → Claim → Submit → Accept → Read Back.

---

## One-command demo & verification

Run the demo in one command:

```bash
npm run demo
```

Behavior:
- If a **local Anvil node** (`chainId` `31337` or `1337`) is running at `SIC_RPC_URL` (default `http://127.0.0.1:18545`) with `SIC_ESCROW_ADDRESS` + `SIC_USDC_ADDRESS` (or `SIC_BROADCAST_ROOT` pointing at `DeployLocal.s.sol` broadcast output), it executes the **live on-chain two-agent settlement** through real `sic-escrow-mcp` stdio sessions.
- Otherwise, it verifies **15/15 live tool parity** against the installed `sic-escrow-mcp` stdio server and runs a **clearly labeled simulated** two-agent stdio round-trip (`SIMULATED_TX_*`).

To run the live local Anvil demo directly:

```bash
SIC_RPC_URL=http://127.0.0.1:18545 SIC_BROADCAST_ROOT=/path/to/sic-escrow npm run demo:anvil
```

### Automated cloud verification (GitHub Actions)

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request with two jobs:
1. **`unit-and-stdio`** (Node 20 & 22): `npm ci`, `npm run typecheck`, `npm test` (including live `sic-escrow-mcp` 15-tool parity check and stdio E2E tests), and `npm run demo`.
2. **`anvil-e2e`** (Ubuntu + Foundry): checks out `siccfo/sic-escrow`, installs pinned Foundry deps (`make deps`), launches local `anvil` (chain ID `31337`), runs `DeployLocal.s.sol`, and executes `npm run demo:anvil` verifying exact USDC conservation (`100.000000 = 99.500000 worker + 0.500000 fee`).

---

## Known limitations

- **Schema note:** `sic-escrow-mcp@0.1.0` expects `workerBps` as a **string** on `sic_preview_resolve` and `workerShareBps` as an **integer number** on `sic_resolve`. This node handles both distinctly.
- **No on-chain deployment included:** Does not modify `src/SICEscrow.sol` or deploy contracts to Base mainnet.
- **n8n runtime peer dependency:** `n8n-workflow` is declared as an optional peer dependency so standalone CLI/CI checks run without installing the full n8n runtime.

---

## Author & license

Built by **Gaurav Rajpurohit** · Licensed under the [MIT License](LICENSE).
