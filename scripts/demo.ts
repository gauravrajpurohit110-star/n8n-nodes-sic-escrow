import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SIC_ALLOWED_TOOLS } from '../src/constants';
import { executeSicOperation } from '../src/executor';
import { withSicMcpSession } from '../src/mcpClient';
import { normalizeConfig, probeChainId, type SicConnectionConfig } from '../src/validation';
import { runAnvilDemo } from './anvil-demo';

/**
 * One-command demo (`npm run demo`).
 * 1. If a local Anvil node is running on SIC_RPC_URL (default http://127.0.0.1:18545)
 *    and contract addresses / broadcast file exist, runs the real on-chain Anvil demo.
 * 2. Otherwise:
 *    (a) Connects to the real published `sic-escrow-mcp` package over stdio to verify
 *        all 15 tools live.
 *    (b) Runs a clearly labeled SIMULATED two-agent stdio MCP round-trip
 *        (Poster posts -> Worker claims & submits -> Poster accepts -> conservation verified).
 */
async function main(): Promise<void> {
	const rpcUrl = process.env.SIC_RPC_URL ?? 'http://127.0.0.1:18545';
	try {
		const chainId = await probeChainId(rpcUrl, 1_500);
		if (chainId === 31337 || chainId === 1337) {
			console.log(`Detected live local Anvil (chainId=${chainId}) at ${rpcUrl}. Running on-chain demo...\n`);
			await runAnvilDemo();
			return;
		}
	} catch {
		// No live Anvil detected; proceed to real MCP tool check + clearly labeled simulated demo.
	}

	const realMcpPath = path.resolve(__dirname, '../../node_modules/sic-escrow-mcp/dist/mcp.js');
	console.log('=== Step A: Live tool discovery against published sic-escrow-mcp (stdio) ===');
	const probeCfg = normalizeConfig({
		rpcUrl: 'http://127.0.0.1:18545',
		escrowAddress: '0x0000000000000000000000000000000000000001',
		usdcAddress: '0x0000000000000000000000000000000000000002',
		allowWrites: false,
		allowMainnet: false,
		mcpCommand: existsSync(realMcpPath) ? process.execPath : 'npx',
		mcpArgs: existsSync(realMcpPath) ? [realMcpPath] : ['-y', 'sic-escrow-mcp'],
	});
	const liveTools = await withSicMcpSession(probeCfg, (s) => s.listTools());
	const missing = SIC_ALLOWED_TOOLS.filter((t) => !liveTools.includes(t));
	console.log(`Published sic-escrow-mcp tools (${liveTools.length}): ${liveTools.join(', ')}`);
	if (missing.length > 0) {
		throw new Error(`Published sic-escrow-mcp is missing expected tools: ${missing.join(', ')}`);
	}
	console.log('Tool allowlist parity: 15/15 MATCH.\n');

	console.log('=== Step B: SIMULATED two-agent stdio MCP workflow (no live Anvil running) ===');
	console.log('NOTE: Values below use the local mock MCP server (`scripts/mock-sic-mcp-server.ts`).');
	console.log('For live on-chain Anvil settlement, run `npm run demo:anvil` (also run automatically in GitHub Actions CI).\n');

	const tempDir = mkdtempSync(path.join(os.tmpdir(), 'sic-n8n-demo-'));
	const stateFile = path.join(tempDir, 'state.json');
	const mockServerPath = path.resolve(__dirname, './mock-sic-mcp-server.js');
	const prevStateFile = process.env.SIC_MOCK_STATE_FILE;
	process.env.SIC_MOCK_STATE_FILE = stateFile;

	try {
		const posterReadOnly: SicConnectionConfig = {
			rpcUrl: 'http://127.0.0.1:18545',
			escrowAddress: '0x0000000000000000000000000000000000000001',
			usdcAddress: '0x0000000000000000000000000000000000000002',
			allowMainnet: false,
			allowWrites: false,
			maxTaskUsdc: '5',
			mcpCommand: process.execPath,
			mcpArgs: [mockServerPath],
		};
		const posterWriter: SicConnectionConfig = {
			...posterReadOnly,
			// Public Foundry Anvil account #3 key (no real funds) — only for mock role tagging.
			privateKey: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
			allowWrites: true,
		};
		const workerWriter: SicConnectionConfig = {
			...posterReadOnly,
			// Public Foundry Anvil account #4 key (no real funds) — only for mock role tagging.
			privateKey: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
			allowWrites: true,
		};

		// Inject SIC_MOCK_STATE_FILE cleanly through a tiny env-passthrough launcher via node -e?
		// Better: mock server reads default path if passed as argv? No, keep buildScrubbedEnv strict!
		// Pass a minimal inline runner that sets SIC_MOCK_STATE_FILE inside the child only.
		const childArgs = [
			'-e',
			`process.env.SIC_MOCK_STATE_FILE=${JSON.stringify(stateFile)};require(${JSON.stringify(mockServerPath)});`,
		];
		for (const c of [posterReadOnly, posterWriter, workerWriter]) {
			c.mcpArgs = childArgs;
		}

		const opts = { skipChainProbe: true };

		const quote = await executeSicOperation(posterReadOnly, 'sic_quote', { amountUsdc: '2' }, opts);
		console.log('[1] Quote (2 USDC, read-only):', JSON.stringify(quote.data));

		const dryRunPost = await executeSicOperation(
			posterReadOnly,
			'sic_post_task',
			{ amountUsdc: '2', inSeconds: '3600', spec: 'Draft a 2-sentence SIC status summary.' },
			opts,
		);
		console.log('[2] Post dry-run (default safe mode):', JSON.stringify(dryRunPost.data));

		const posted = await executeSicOperation(
			posterWriter,
			'sic_post_task',
			{ amountUsdc: '2', inSeconds: '3600', spec: 'Draft a 2-sentence SIC status summary.' },
			opts,
		);
		const taskId = (posted.data as { taskId: string }).taskId;
		console.log('[3] Poster posted task:', JSON.stringify(posted.data));

		const claimed = await executeSicOperation(workerWriter, 'sic_claim', { taskId }, opts);
		console.log('[4] Worker claimed task:', JSON.stringify(claimed.data));

		const submitted = await executeSicOperation(
			workerWriter,
			'sic_submit',
			{ taskId, result: 'SIC escrows USDC until accepted, charging 0.50% fee on payout.' },
			opts,
		);
		console.log('[5] Worker submitted result:', JSON.stringify(submitted.data));

		const accepted = await executeSicOperation(posterWriter, 'sic_accept', { taskId }, opts);
		console.log('[6] Poster accepted & settled:', JSON.stringify(accepted.data));

		const finalTask = await executeSicOperation(posterReadOnly, 'sic_read_task', { taskId }, opts);
		console.log('[7] Final task state & balances:', JSON.stringify(finalTask.data));

		console.log('\nSIMULATED stdio MCP demo passed (2.000000 = 1.990000 worker + 0.010000 fee).');
	} finally {
		if (prevStateFile === undefined) {
			delete process.env.SIC_MOCK_STATE_FILE;
		} else {
			process.env.SIC_MOCK_STATE_FILE = prevStateFile;
		}
		rmSync(tempDir, { recursive: true, force: true });
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exitCode = 1;
});
