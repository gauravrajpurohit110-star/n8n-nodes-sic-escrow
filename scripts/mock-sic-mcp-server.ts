#!/usr/bin/env node
/**
 * Deterministic local stdio mock of sic-escrow-mcp for offline unit tests and
 * the clearly-labeled simulated mode of `npm run demo`.
 * Stores state in SIC_MOCK_STATE_FILE so separate Poster and Worker stdio
 * processes share one ledger. NEVER touches any blockchain or real funds.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { formatUsdc, parseDecimalUsdc } from '../src/validation';

interface MockTask {
	id: string;
	statusName: 'Open' | 'Assigned' | 'Submitted' | 'Accepted' | 'Disputed' | 'Resolved' | 'Refunded' | 'Cancelled';
	amount: string;
	poster: string;
	worker: string;
	spec: string;
	result: string | null;
	reason: string | null;
	deadline: string;
	feeBpsSnapshot: number;
}

interface MockState {
	feeBps: number;
	nextTaskId: number;
	balances: Record<string, string>;
	escrowed: string;
	tasks: MockTask[];
}

const POSTER_ADDR = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const WORKER_ADDR = '0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65';
const TREASURY_ADDR = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const ARBITER_ADDR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

const POSTER_KEY_TAG = 'poster';
const WORKER_KEY_TAG = 'worker';

function stateFile(): string {
	return process.env.SIC_MOCK_STATE_FILE || '';
}

function initialState(): MockState {
	return {
		feeBps: 50,
		nextTaskId: 1,
		balances: {
			[POSTER_ADDR]: '10000000000', // 10,000.000000 simulated USDC
			[WORKER_ADDR]: '0',
			[TREASURY_ADDR]: '0',
		},
		escrowed: '0',
		tasks: [],
	};
}

let memoryState: MockState = initialState();

function loadState(): MockState {
	const file = stateFile();
	if (file && existsSync(file)) {
		return JSON.parse(readFileSync(file, 'utf8')) as MockState;
	}
	return memoryState;
}

function saveState(state: MockState): void {
	const file = stateFile();
	if (file) {
		writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
	} else {
		memoryState = state;
	}
}

function writesEnabled(): boolean {
	const raw = process.env.SIC_MCP_ALLOW_WRITES?.trim().toLowerCase();
	return raw === '1' || raw === 'true' || raw === 'yes';
}

function signerRole(): string {
	const pk = process.env.SIC_PRIVATE_KEY?.toLowerCase() ?? '';
	if (!pk) return '';
	if (pk.endsWith('b007a6')) return POSTER_KEY_TAG;
	if (pk.endsWith('34926a')) return WORKER_KEY_TAG;
	return POSTER_KEY_TAG;
}

function signerAddress(): string | null {
	const role = signerRole();
	if (role === POSTER_KEY_TAG) return POSTER_ADDR;
	if (role === WORKER_KEY_TAG) return WORKER_ADDR;
	return null;
}

function ok(payload: Record<string, unknown> | unknown[]) {
	return {
		content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
	};
}

function fail(message: string) {
	return {
		isError: true,
		content: [{ type: 'text' as const, text: message }],
	};
}

function parseAmount(input: { amount?: string; amountUsdc?: string }): bigint {
	if (input.amount && input.amountUsdc) throw new Error('Pass amount or amountUsdc, not both.');
	if (input.amountUsdc) return parseDecimalUsdc(input.amountUsdc, 6);
	if (input.amount) return BigInt(input.amount);
	throw new Error('amount or amountUsdc is required.');
}

function fakeTx(step: string, taskId: string): string {
	return `SIMULATED_TX_${step.toUpperCase()}_TASK_${taskId}`;
}

function dry(wouldCall: string, detail: Record<string, unknown>) {
	return ok({
		simulated: true,
		dryRun: true,
		writesEnabled: false,
		wouldCall,
		...detail,
	});
}

function main(): McpServer {
	const server = new McpServer({ name: 'sic-escrow-mock', version: '0.1.0' });

	server.registerTool('sic_config', { description: 'Mock config', inputSchema: {} }, async () => {
		const st = loadState();
		const limit = parseDecimalUsdc(process.env.SIC_MCP_MAX_TASK_USDC || '5', 6);
		return ok({
			simulated: true,
			chainId: 31337,
			escrow: process.env.SIC_ESCROW_ADDRESS,
			usdc: process.env.SIC_USDC_ADDRESS,
			feeRecipient: TREASURY_ADDR,
			arbiter: ARBITER_ADDR,
			feeBps: st.feeBps,
			maxTaskAmount: '100000000',
			maxTotalEscrowed: '1000000000',
			totalEscrowed: st.escrowed,
			mcpSpendLimitBaseUnits: limit.toString(),
			writesEnabled: writesEnabled(),
			signer: signerAddress(),
			audited: false,
		});
	});

	server.registerTool(
		'sic_quote',
		{
			description: 'Mock quote',
			inputSchema: { amount: z.string().optional(), amountUsdc: z.string().optional() },
		},
		async (input) => {
			try {
				const st = loadState();
				const amt = parseAmount(input);
				const fee = (amt * BigInt(st.feeBps)) / 10_000n;
				const net = amt - fee;
				const limit = parseDecimalUsdc(process.env.SIC_MCP_MAX_TASK_USDC || '5', 6);
				return ok({
					simulated: true,
					amount: amt.toString(),
					amountUsdc: formatUsdc(amt),
					feeBps: st.feeBps,
					fee: fee.toString(),
					feeUsdc: formatUsdc(fee),
					workerNet: net.toString(),
					workerNetUsdc: formatUsdc(net),
					withinSpendLimit: amt <= limit,
					withinTaskCap: amt <= 100_000_000n,
				});
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
		},
	);

	server.registerTool('sic_list_tasks', { description: 'Mock list', inputSchema: {} }, async () => {
		const st = loadState();
		return ok(
			st.tasks.map((t) => ({
				simulated: true,
				id: t.id,
				status: t.statusName,
				amount: t.amount,
				amountUsdc: formatUsdc(BigInt(t.amount)),
				poster: t.poster,
				worker: t.worker,
				deadlineUnixSeconds: t.deadline,
			})),
		);
	});

	server.registerTool(
		'sic_read_task',
		{ description: 'Mock read', inputSchema: { taskId: z.string() } },
		async ({ taskId }) => {
			const st = loadState();
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			return ok({
				simulated: true,
				...t,
				amountUsdc: formatUsdc(BigInt(t.amount)),
				balances: st.balances,
				escrowed: st.escrowed,
			});
		},
	);

	server.registerTool(
		'sic_preview_resolve',
		{ description: 'Mock preview resolve', inputSchema: { taskId: z.string(), workerBps: z.string() } },
		async ({ taskId, workerBps }) => {
			const st = loadState();
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			const amt = BigInt(t.amount);
			const bps = BigInt(workerBps);
			const gross = (amt * bps) / 10_000n;
			const fee = (gross * BigInt(t.feeBpsSnapshot)) / 10_000n;
			const net = gross - fee;
			const refund = amt - gross;
			return ok({
				simulated: true,
				taskId,
				workerBps,
				workerGross: gross.toString(),
				fee: fee.toString(),
				workerNet: net.toString(),
				posterRefund: refund.toString(),
			});
		},
	);

	server.registerTool(
		'sic_post_task',
		{
			description: 'Mock post task',
			inputSchema: {
				amount: z.string().optional(),
				amountUsdc: z.string().optional(),
				deadline: z.string().optional(),
				inSeconds: z.string().optional(),
				spec: z.string(),
				worker: z.string().optional(),
			},
		},
		async (input) => {
			try {
				const st = loadState();
				const amt = parseAmount(input);
				const limit = parseDecimalUsdc(process.env.SIC_MCP_MAX_TASK_USDC || '5', 6);
				if (amt > limit) return fail(`Refusing task above SIC_MCP_MAX_TASK_USDC (${formatUsdc(limit)}).`);
				const fee = (amt * BigInt(st.feeBps)) / 10_000n;
				const deadline = input.deadline ?? String(Math.floor(Date.now() / 1000) + Number(input.inSeconds ?? '86400'));
				if (!writesEnabled()) {
					return dry(input.worker ? 'postAndAssign' : 'postTask', {
						amount: amt.toString(),
						amountUsdc: formatUsdc(amt),
						fee: fee.toString(),
						spec: input.spec,
						worker: input.worker ?? null,
						deadlineUnixSeconds: deadline,
					});
				}
				const poster = signerAddress();
				if (!poster) return fail('Set SIC_PRIVATE_KEY to send a transaction.');
				const bal = BigInt(st.balances[poster] ?? '0');
				if (bal < amt) return fail('Insufficient USDC balance.');
				const id = String(st.nextTaskId++);
				st.balances[poster] = (bal - amt).toString();
				st.escrowed = (BigInt(st.escrowed) + amt).toString();
				st.tasks.push({
					id,
					statusName: input.worker ? 'Assigned' : 'Open',
					amount: amt.toString(),
					poster,
					worker: input.worker ?? ZERO_ADDR,
					spec: input.spec,
					result: null,
					reason: null,
					deadline,
					feeBpsSnapshot: st.feeBps,
				});
				saveState(st);
				return ok({
					simulated: true,
					dryRun: false,
					taskId: id,
					tx: fakeTx('post', id),
					amount: amt.toString(),
					amountUsdc: formatUsdc(amt),
					status: input.worker ? 'Assigned' : 'Open',
				});
			} catch (e) {
				return fail(e instanceof Error ? e.message : String(e));
			}
		},
	);

	server.registerTool(
		'sic_assign_worker',
		{ description: 'Mock assign worker', inputSchema: { taskId: z.string(), worker: z.string() } },
		async ({ taskId, worker }) => {
			if (!writesEnabled()) return dry('sic_assign_worker', { taskId, worker });
			const st = loadState();
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			t.worker = worker;
			t.statusName = 'Assigned';
			saveState(st);
			return ok({ simulated: true, dryRun: false, taskId, worker, status: t.statusName, tx: fakeTx('assign', taskId) });
		},
	);

	server.registerTool('sic_claim', { description: 'Mock claim', inputSchema: { taskId: z.string() } }, async ({ taskId }) => {
		if (!writesEnabled()) return dry('sic_claim', { taskId });
		const worker = signerAddress();
		if (!worker) return fail('Set SIC_PRIVATE_KEY to send a transaction.');
		const st = loadState();
		const t = st.tasks.find((item) => item.id === taskId);
		if (!t) return fail(`Task ${taskId} not found.`);
		if (t.poster.toLowerCase() === worker.toLowerCase()) return fail('Poster cannot claim own task.');
		t.worker = worker;
		t.statusName = 'Assigned';
		saveState(st);
		return ok({ simulated: true, dryRun: false, taskId, worker, status: t.statusName, tx: fakeTx('claim', taskId) });
	});

	server.registerTool(
		'sic_submit',
		{ description: 'Mock submit', inputSchema: { taskId: z.string(), result: z.string() } },
		async ({ taskId, result }) => {
			if (!writesEnabled()) return dry('sic_submit', { taskId, result });
			const st = loadState();
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			t.result = result;
			t.statusName = 'Submitted';
			saveState(st);
			return ok({ simulated: true, dryRun: false, taskId, result, status: t.statusName, tx: fakeTx('submit', taskId) });
		},
	);

	server.registerTool('sic_accept', { description: 'Mock accept', inputSchema: { taskId: z.string() } }, async ({ taskId }) => {
		if (!writesEnabled()) return dry('sic_accept', { taskId });
		const st = loadState();
		const t = st.tasks.find((item) => item.id === taskId);
		if (!t) return fail(`Task ${taskId} not found.`);
		const amt = BigInt(t.amount);
		const fee = (amt * BigInt(t.feeBpsSnapshot)) / 10_000n;
		const workerNet = amt - fee;
		st.escrowed = (BigInt(st.escrowed) - amt).toString();
		st.balances[t.worker] = (BigInt(st.balances[t.worker] ?? '0') + workerNet).toString();
		st.balances[TREASURY_ADDR] = (BigInt(st.balances[TREASURY_ADDR] ?? '0') + fee).toString();
		t.statusName = 'Accepted';
		saveState(st);
		return ok({
			simulated: true,
			dryRun: false,
			taskId,
			status: t.statusName,
			workerNet: workerNet.toString(),
			workerNetUsdc: formatUsdc(workerNet),
			fee: fee.toString(),
			feeUsdc: formatUsdc(fee),
			tx: fakeTx('accept', taskId),
		});
	});

	server.registerTool('sic_finalize', { description: 'Mock finalize', inputSchema: { taskId: z.string() } }, async ({ taskId }) => {
		if (!writesEnabled()) return dry('sic_finalize', { taskId });
		return ok({ simulated: true, dryRun: false, taskId, tx: fakeTx('finalize', taskId) });
	});

	server.registerTool(
		'sic_dispute',
		{ description: 'Mock dispute', inputSchema: { taskId: z.string(), reason: z.string() } },
		async ({ taskId, reason }) => {
			if (!writesEnabled()) return dry('sic_dispute', { taskId, reason });
			return ok({ simulated: true, dryRun: false, taskId, reason, tx: fakeTx('dispute', taskId) });
		},
	);

	server.registerTool(
		'sic_resolve',
		{ description: 'Mock resolve', inputSchema: { taskId: z.string(), workerShareBps: z.number().int().min(0).max(10000) } },
		async ({ taskId, workerShareBps }) => {
			if (!writesEnabled()) return dry('sic_resolve', { taskId, workerShareBps });
			return ok({ simulated: true, dryRun: false, taskId, workerShareBps, tx: fakeTx('resolve', taskId) });
		},
	);

	server.registerTool('sic_refund', { description: 'Mock refund', inputSchema: { taskId: z.string() } }, async ({ taskId }) => {
		if (!writesEnabled()) return dry('sic_refund', { taskId });
		return ok({ simulated: true, dryRun: false, taskId, tx: fakeTx('refund', taskId) });
	});

	server.registerTool('sic_cancel', { description: 'Mock cancel', inputSchema: { taskId: z.string() } }, async ({ taskId }) => {
		if (!writesEnabled()) return dry('sic_cancel', { taskId });
		return ok({ simulated: true, dryRun: false, taskId, tx: fakeTx('cancel', taskId) });
	});

	return server;
}

const server = main();
const transport = new StdioServerTransport();
server.connect(transport).catch((err) => {
	process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
	process.exitCode = 1;
});
