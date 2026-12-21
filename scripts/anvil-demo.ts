import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { executeSicOperation } from '../src/executor';
import { formatUsdc, probeChainId, type SicConnectionConfig } from '../src/validation';

/**
 * Local Anvil ONLY (chain id 31337 or 1337).
 * Public Foundry development accounts (#1 treasury, #2 arbiter, #3 poster, #4 worker).
 * These keys are public and hold no real value. Refused on every other chain id.
 */
const ANVIL = {
	treasury: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
	poster: {
		address: '0x90F79bf6EB2c4f870365E785982E1f101E93b906',
		privateKey: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
	},
	worker: {
		address: '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65',
		privateKey: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
	},
} as const;

const TASK_AMOUNT_USDC = '100';
const TASK_AMOUNT_BASE = 100_000_000n;
const EXPECTED_FEE_BASE = 500_000n;
const EXPECTED_WORKER_BASE = 99_500_000n;
const SPEC = 'n8n two-agent demo: write a two-sentence SIC escrow status summary.';
const RESULT =
	'SIC locks USDC until the poster accepts the submitted result. On acceptance the worker receives the amount minus the 0.50% protocol fee.';

type BroadcastTx = { transactionType?: string; contractName?: string; contractAddress?: string | null };

function discoverContracts(): { usdc: string; escrow: string } {
	if (process.env.SIC_USDC_ADDRESS && process.env.SIC_ESCROW_ADDRESS) {
		return {
			usdc: process.env.SIC_USDC_ADDRESS,
			escrow: process.env.SIC_ESCROW_ADDRESS,
		};
	}
	const root = process.env.SIC_BROADCAST_ROOT || process.cwd();
	const candidates = [
		path.join(root, 'broadcast/DeployLocal.s.sol/31337/run-latest.json'),
		path.join(root, 'broadcast/DeployLocal.s.sol/1337/run-latest.json'),
	];
	const file = candidates.find((c) => existsSync(c));
	if (!file) {
		throw new Error(
			`Provide SIC_USDC_ADDRESS + SIC_ESCROW_ADDRESS or set SIC_BROADCAST_ROOT containing DeployLocal.s.sol run-latest.json.`,
		);
	}
	const json = JSON.parse(readFileSync(file, 'utf8')) as { transactions?: BroadcastTx[] };
	const creates = (json.transactions ?? []).filter((tx) => tx.transactionType === 'CREATE');
	const usdc = creates.find((tx) => tx.contractName === 'MockUSDC')?.contractAddress;
	const escrow = creates.find((tx) => tx.contractName === 'SICEscrow')?.contractAddress;
	if (!usdc || !escrow) {
		throw new Error(`Broadcast file ${file} is missing MockUSDC or SICEscrow.`);
	}
	return { usdc, escrow };
}

async function erc20BalanceOf(rpcUrl: string, token: string, account: string): Promise<bigint> {
	// selector for balanceOf(address): 0x70a08231
	const cleanAddr = account.toLowerCase().replace(/^0x/, '').padStart(64, '0');
	const res = await fetch(rpcUrl, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'eth_call',
			params: [{ to: token, data: `0x70a08231${cleanAddr}` }, 'latest'],
		}),
	});
	const body = (await res.json()) as { result?: string; error?: { message?: string } };
	if (body.error || !body.result) {
		throw new Error(body.error?.message ?? 'balanceOf eth_call failed.');
	}
	return BigInt(body.result);
}

function mcpBin(): { command: string; args: string[] } {
	const localBin = path.resolve(__dirname, '../../node_modules/sic-escrow-mcp/dist/mcp.js');
	if (existsSync(localBin)) {
		return { command: process.execPath, args: [localBin] };
	}
	return { command: 'npx', args: ['-y', 'sic-escrow-mcp'] };
}

export async function runAnvilDemo(): Promise<void> {
	const rpcUrl = process.env.SIC_RPC_URL ?? 'http://127.0.0.1:18545';
	const chainId = await probeChainId(rpcUrl);
	if (chainId !== 31337 && chainId !== 1337) {
		throw new Error(
			`Refusing to load public Anvil development keys on chain id ${chainId}. Local Anvil (31337/1337) only.`,
		);
	}

	const { usdc, escrow } = discoverContracts();
	const bin = mcpBin();

	const posterBase: SicConnectionConfig = {
		rpcUrl,
		escrowAddress: escrow,
		usdcAddress: usdc,
		privateKey: ANVIL.poster.privateKey,
		allowMainnet: false,
		allowWrites: true,
		maxTaskUsdc: '100',
		mcpCommand: bin.command,
		mcpArgs: bin.args,
	};
	const workerConfig: SicConnectionConfig = {
		...posterBase,
		privateKey: ANVIL.worker.privateKey,
	};
	const posterDryRun: SicConnectionConfig = {
		...posterBase,
		allowWrites: false,
	};

	const printBalances = async (label: string) => {
		const [p, w, t, e] = await Promise.all([
			erc20BalanceOf(rpcUrl, usdc, ANVIL.poster.address),
			erc20BalanceOf(rpcUrl, usdc, ANVIL.worker.address),
			erc20BalanceOf(rpcUrl, usdc, ANVIL.treasury),
			erc20BalanceOf(rpcUrl, usdc, escrow),
		]);
		console.log(`\n${label}`);
		console.log(`  Poster   : ${formatUsdc(p)} USDC`);
		console.log(`  Worker   : ${formatUsdc(w)} USDC`);
		console.log(`  Treasury : ${formatUsdc(t)} USDC`);
		console.log(`  Escrow   : ${formatUsdc(e)} USDC`);
		return { p, w, t, e };
	};

	console.log('=== n8n-nodes-sic-escrow: LIVE LOCAL ANVIL TWO-AGENT DEMO ===');
	console.log(`Chain ID : ${chainId} (local Anvil)`);
	console.log(`Escrow   : ${escrow}`);
	console.log(`USDC     : ${usdc}`);
	console.log(`MCP      : ${bin.command} ${bin.args.join(' ')}`);

	const start = await printBalances('Balances before');

	const cfg = await executeSicOperation(posterDryRun, 'sic_config', {});
	console.log('\n[0] sic_config (read-only):', JSON.stringify(cfg.data));

	const quote = await executeSicOperation(posterDryRun, 'sic_quote', { amountUsdc: TASK_AMOUNT_USDC });
	console.log('[1] sic_quote (100 USDC):', JSON.stringify(quote.data));

	const dryPost = await executeSicOperation(posterDryRun, 'sic_post_task', {
		amountUsdc: TASK_AMOUNT_USDC,
		inSeconds: '86400',
		spec: SPEC,
	});
	console.log('[2] sic_post_task (dry-run default check):', JSON.stringify(dryPost.data));

	const posted = await executeSicOperation(posterBase, 'sic_post_task', {
		amountUsdc: TASK_AMOUNT_USDC,
		inSeconds: '86400',
		spec: SPEC,
	});
	const postedData = posted.data as { taskId: string; tx: string };
	const taskId = postedData.taskId;
	console.log(`\n[3] Poster posted task #${taskId}: tx ${postedData.tx}`);
	await printBalances('Balances after post (100 USDC locked)');

	const listed = await executeSicOperation(workerConfig, 'sic_list_tasks', {});
	console.log('\n[4] Worker sic_list_tasks:', JSON.stringify(listed.data));

	const claimed = await executeSicOperation(workerConfig, 'sic_claim', { taskId });
	const claimedData = claimed.data as { tx: string; status: string };
	console.log(`[5] Worker claimed task #${taskId}: status=${claimedData.status} tx=${claimedData.tx}`);

	const submitted = await executeSicOperation(workerConfig, 'sic_submit', { taskId, result: RESULT });
	const submittedData = submitted.data as { tx: string; status: string };
	console.log(`[6] Worker submitted task #${taskId}: status=${submittedData.status} tx=${submittedData.tx}`);

	const accepted = await executeSicOperation(posterBase, 'sic_accept', { taskId });
	const acceptedData = accepted.data as { tx: string; status: string };
	console.log(`[7] Poster accepted task #${taskId}: status=${acceptedData.status} tx=${acceptedData.tx}`);

	const readBack = await executeSicOperation(posterDryRun, 'sic_read_task', { taskId });
	console.log('[8] sic_read_task final:', JSON.stringify(readBack.data));

	const end = await printBalances('Balances after accept');
	const expectedPoster = start.p - TASK_AMOUNT_BASE;
	const ok =
		end.p === expectedPoster &&
		end.w === start.w + EXPECTED_WORKER_BASE &&
		end.t === start.t + EXPECTED_FEE_BASE &&
		end.e === start.e &&
		end.p + end.w + end.t + end.e === start.p + start.w + start.t + start.e;

	if (!ok) {
		throw new Error('Balance conservation / payout assertion failed!');
	}
	console.log('\nANVIL E2E DEMO PASSED: exact conservation verified (100 = 99.50 worker + 0.50 fee).');
}

if (require.main === module) {
	runAnvilDemo().catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exitCode = 1;
	});
}
