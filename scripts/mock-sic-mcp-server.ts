#!/usr/bin/env node
/**
 * Deterministic local stdio mock of sic-escrow-mcp for offline unit tests and
 * the clearly-labeled simulated mode of `npm run demo`.
 * Uses the low-level MCP `Server` (no Zod generic recursion) and stores state
 * in SIC_MOCK_STATE_FILE so separate Poster and Worker stdio processes share
 * one ledger. NEVER touches any blockchain or real funds.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { SIC_ALLOWED_TOOLS } from '../src/constants';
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

const TOOL_DEFS = SIC_ALLOWED_TOOLS.map((name) => ({
	name,
	description: `Mock ${name}`,
	inputSchema: { type: 'object' as const, additionalProperties: true },
}));

let memoryState: MockState = initialState();

function initialState(): MockState {
	return {
		feeBps: 50,
		nextTaskId: 1,
		balances: {
			[POSTER_ADDR]: '10000000000',
			[WORKER_ADDR]: '0',
			[TREASURY_ADDR]: '0',
		},
		escrowed: '0',
		tasks: [],
	};
}

function stateFile(): string {
	return process.env.SIC_MOCK_STATE_FILE || '';
}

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

function signerAddress(): string | null {
	const pk = process.env.SIC_PRIVATE_KEY?.toLowerCase() ?? '';
	if (!pk) return null;
	if (pk.endsWith('34926a')) return WORKER_ADDR;
	return POSTER_ADDR;
}

function ok(payload: Record<string, unknown> | unknown[]) {
	return { content: [{ type: 'text' as const, text: JSON.stringify(payload) }] };
}

function fail(message: string) {
	return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

function dry(wouldCall: string, detail: Record<string, unknown>) {
	return ok({ simulated: true, dryRun: true, writesEnabled: false, wouldCall, ...detail });
}

function fakeTx(step: string, taskId: string): string {
	return `SIMULATED_TX_${step.toUpperCase()}_TASK_${taskId}`;
}

function parseAmount(args: Record<string, unknown>): bigint {
	const amount = typeof args.amount === 'string' ? args.amount : undefined;
	const amountUsdc = typeof args.amountUsdc === 'string' ? args.amountUsdc : undefined;
	if (amount && amountUsdc) throw new Error('Pass amount or amountUsdc, not both.');
	if (amountUsdc) return parseDecimalUsdc(amountUsdc, 6);
	if (amount) return BigInt(amount);
	throw new Error('amount or amountUsdc is required.');
}

function strArg(args: Record<string, unknown>, key: string): string {
	const v = args[key];
	return v === undefined || v === null ? '' : String(v);
}

function handleCall(name: string, args: Record<string, unknown>) {
	const st = loadState();
	const limit = parseDecimalUsdc(process.env.SIC_MCP_MAX_TASK_USDC || '5', 6);

	switch (name) {
		case 'sic_config':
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

		case 'sic_quote': {
			const amt = parseAmount(args);
			const fee = (amt * BigInt(st.feeBps)) / 10_000n;
			const net = amt - fee;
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
		}

		case 'sic_list_tasks':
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

		case 'sic_read_task': {
			const taskId = strArg(args, 'taskId');
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			return ok({
				simulated: true,
				...t,
				amountUsdc: formatUsdc(BigInt(t.amount)),
				balances: st.balances,
				escrowed: st.escrowed,
			});
		}

		case 'sic_preview_resolve': {
			const taskId = strArg(args, 'taskId');
			const workerBps = strArg(args, 'workerBps');
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			const amt = BigInt(t.amount);
			const gross = (amt * BigInt(workerBps)) / 10_000n;
			const fee = (gross * BigInt(t.feeBpsSnapshot)) / 10_000n;
			return ok({
				simulated: true,
				taskId,
				workerBps,
				workerGross: gross.toString(),
				fee: fee.toString(),
				workerNet: (gross - fee).toString(),
				posterRefund: (amt - gross).toString(),
			});
		}

		case 'sic_post_task': {
			const amt = parseAmount(args);
			if (amt > limit) return fail(`Refusing task above SIC_MCP_MAX_TASK_USDC (${formatUsdc(limit)}).`);
			const fee = (amt * BigInt(st.feeBps)) / 10_000n;
			const spec = strArg(args, 'spec');
			const worker = strArg(args, 'worker');
			const deadline =
				strArg(args, 'deadline') ||
				String(Math.floor(Date.now() / 1000) + Number(strArg(args, 'inSeconds') || '86400'));
			if (!writesEnabled()) {
				return dry(worker ? 'postAndAssign' : 'postTask', {
					amount: amt.toString(),
					amountUsdc: formatUsdc(amt),
					fee: fee.toString(),
					spec,
					worker: worker || null,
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
				statusName: worker ? 'Assigned' : 'Open',
				amount: amt.toString(),
				poster,
				worker: worker || ZERO_ADDR,
				spec,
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
				status: worker ? 'Assigned' : 'Open',
			});
		}

		case 'sic_assign_worker': {
			const taskId = strArg(args, 'taskId');
			const worker = strArg(args, 'worker');
			if (!writesEnabled()) return dry('sic_assign_worker', { taskId, worker });
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			t.worker = worker;
			t.statusName = 'Assigned';
			saveState(st);
			return ok({ simulated: true, dryRun: false, taskId, worker, status: t.statusName, tx: fakeTx('assign', taskId) });
		}

		case 'sic_claim': {
			const taskId = strArg(args, 'taskId');
			if (!writesEnabled()) return dry('sic_claim', { taskId });
			const worker = signerAddress();
			if (!worker) return fail('Set SIC_PRIVATE_KEY to send a transaction.');
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			if (t.poster.toLowerCase() === worker.toLowerCase()) return fail('Poster cannot claim own task.');
			t.worker = worker;
			t.statusName = 'Assigned';
			saveState(st);
			return ok({ simulated: true, dryRun: false, taskId, worker, status: t.statusName, tx: fakeTx('claim', taskId) });
		}

		case 'sic_submit': {
			const taskId = strArg(args, 'taskId');
			const result = strArg(args, 'result');
			if (!writesEnabled()) return dry('sic_submit', { taskId, result });
			const t = st.tasks.find((item) => item.id === taskId);
			if (!t) return fail(`Task ${taskId} not found.`);
			t.result = result;
			t.statusName = 'Submitted';
			saveState(st);
			return ok({ simulated: true, dryRun: false, taskId, result, status: t.statusName, tx: fakeTx('submit', taskId) });
		}

		case 'sic_accept': {
			const taskId = strArg(args, 'taskId');
			if (!writesEnabled()) return dry('sic_accept', { taskId });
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
		}

		case 'sic_finalize':
		case 'sic_refund':
		case 'sic_cancel': {
			const taskId = strArg(args, 'taskId');
			if (!writesEnabled()) return dry(name, { taskId });
			return ok({ simulated: true, dryRun: false, taskId, tx: fakeTx(name.replace('sic_', ''), taskId) });
		}

		case 'sic_dispute': {
			const taskId = strArg(args, 'taskId');
			const reason = strArg(args, 'reason');
			if (!writesEnabled()) return dry(name, { taskId, reason });
			return ok({ simulated: true, dryRun: false, taskId, reason, tx: fakeTx('dispute', taskId) });
		}

		case 'sic_resolve': {
			const taskId = strArg(args, 'taskId');
			const workerShareBps = Number(args.workerShareBps);
			if (!writesEnabled()) return dry(name, { taskId, workerShareBps });
			return ok({ simulated: true, dryRun: false, taskId, workerShareBps, tx: fakeTx('resolve', taskId) });
		}

		default:
			return fail(`Unknown mock tool: ${name}`);
	}
}

const server = new Server(
	{ name: 'sic-escrow-mock', version: '0.1.0' },
	{ capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOL_DEFS }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
	try {
		return handleCall(req.params.name, (req.params.arguments ?? {}) as Record<string, unknown>);
	} catch (err) {
		return fail(err instanceof Error ? err.message : String(err));
	}
});

const transport = new StdioServerTransport();
server.connect(transport).catch((err) => {
	process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
	process.exitCode = 1;
});
