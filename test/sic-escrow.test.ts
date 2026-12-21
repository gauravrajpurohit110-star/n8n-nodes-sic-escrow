import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { SicEscrowApi } from '../credentials/SicEscrowApi.credentials';
import { SicEscrow } from '../nodes/SicEscrow/SicEscrow.node';
import { BASE_MAINNET_CHAIN_ID, SIC_ALLOWED_TOOLS } from '../src/constants';
import { executeSicOperation } from '../src/executor';
import { withSicMcpSession } from '../src/mcpClient';
import {
	assertAllowedTool,
	buildScrubbedEnv,
	normalizeConfig,
	redactSecrets,
	validateAndBuildToolArgs,
	type SicConnectionConfig,
} from '../src/validation';

const DUMMY_KEY_A = '0x' + 'a'.repeat(64);
const DUMMY_KEY_B = '0x' + 'b'.repeat(64);
const SAMPLE_ADDR = '0x1111111111111111111111111111111111111111';
const SAMPLE_TX = '0x' + 'c'.repeat(64);

function baseConfig(overrides: Partial<SicConnectionConfig> = {}): SicConnectionConfig {
	return {
		rpcUrl: 'http://127.0.0.1:18545',
		escrowAddress: SAMPLE_ADDR,
		usdcAddress: '0x2222222222222222222222222222222222222222',
		...overrides,
	};
}

describe('Tool allowlist and security guards', () => {
	it('accepts all 15 known tools and rejects unknown/injected tool names', () => {
		assert.equal(SIC_ALLOWED_TOOLS.length, 15);
		for (const tool of SIC_ALLOWED_TOOLS) {
			assert.equal(assertAllowedTool(tool), tool);
		}
		for (const bad of ['sic_drain', 'exec', '__proto__', 'sic_config;rm -rf /', '']) {
			assert.throws(() => assertAllowedTool(bad), /unknown SIC tool/i);
		}
	});

	it('refuses Base mainnet RPC URL before network or transport spawn when allowMainnet=false', async () => {
		let runnerCalled = false;
		await assert.rejects(
			executeSicOperation(
				baseConfig({ rpcUrl: 'https://mainnet.base.org', allowMainnet: false }),
				'sic_config',
				{},
				{
					sessionRunner: async () => {
						runnerCalled = true;
						throw new Error('Should not reach transport');
					},
				},
			),
			/Refusing Base mainnet \(chain id 8453\)/,
		);
		assert.equal(runnerCalled, false);
	});

	it('refuses chain id 8453 from RPC probe on custom URL unless allowMainnet=true', async () => {
		let runnerCalled = false;
		await assert.rejects(
			executeSicOperation(
				baseConfig({ rpcUrl: 'https://rpc.example.invalid', allowMainnet: false }),
				'sic_list_tasks',
				{},
				{
					chainIdProbe: async () => BASE_MAINNET_CHAIN_ID,
					sessionRunner: async () => {
						runnerCalled = true;
						throw new Error('Should not reach transport');
					},
				},
			),
			/Refusing Base mainnet/,
		);
		assert.equal(runnerCalled, false);
	});

	it('allows Base mainnet when allowMainnet=true is explicitly set', async () => {
		const res = await executeSicOperation(
			baseConfig({ rpcUrl: 'https://mainnet.base.org', allowMainnet: true }),
			'sic_config',
			{},
			{
				chainIdProbe: async () => BASE_MAINNET_CHAIN_ID,
				sessionRunner: async (_cfg, fn) =>
					fn({
						callTool: async () => ({
							tool: 'sic_config',
							isError: false,
							data: { chainId: 8453 },
							rawText: '{"chainId":8453}',
						}),
					}),
			},
		);
		assert.equal(res.chainId, BASE_MAINNET_CHAIN_ID);
		assert.equal(res.writesEnabled, false);
	});

	it('defaults allowWrites and allowMainnet to false and maxTaskUsdc to 5', () => {
		const cfg = normalizeConfig(baseConfig({ privateKey: DUMMY_KEY_A }));
		assert.equal(cfg.allowWrites, false);
		assert.equal(cfg.allowMainnet, false);
		assert.equal(cfg.maxTaskUsdc, '5');
		assert.equal(cfg.maxTaskBaseUnits, 5_000_000n);
	});

	it('enforces maxTaskUsdc spend limit on sic_post_task before spawn', async () => {
		let spawned = false;
		await assert.rejects(
			executeSicOperation(
				baseConfig({ maxTaskUsdc: '5' }),
				'sic_post_task',
				{ amountUsdc: '6', inSeconds: '3600', spec: 'Over cap task' },
				{
					skipChainProbe: true,
					sessionRunner: async () => {
						spawned = true;
						throw new Error('Should not spawn');
					},
				},
			),
			/exceeds maxTaskUsdc limit/i,
		);
		assert.equal(spawned, false);
	});

	it('rejects disallowed shell characters in mcpCommand', () => {
		assert.throws(
			() => normalizeConfig(baseConfig({ mcpCommand: 'npx;whoami' })),
			/disallowed shell characters/i,
		);
	});

	it('scrubs unrelated host environment secrets when building child env', () => {
		const cfg = normalizeConfig(baseConfig({ privateKey: DUMMY_KEY_A }));
		const env = buildScrubbedEnv(cfg, {
			PATH: '/usr/bin',
			GITHUB_TOKEN: 'ghp_should_not_leak',
			OPENAI_API_KEY: 'sk-should-not-leak',
			AWS_SECRET_ACCESS_KEY: 'aws_secret_should_not_leak',
		});
		assert.equal(env.PATH, '/usr/bin');
		assert.equal(env.SIC_MAINNET, 'false');
		assert.equal(env.SIC_MCP_ALLOW_WRITES, 'false');
		assert.equal(env.SIC_PRIVATE_KEY, DUMMY_KEY_A);
		assert.equal(env.GITHUB_TOKEN, undefined);
		assert.equal(env.OPENAI_API_KEY, undefined);
		assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined);
	});

	it('redacts private keys without corrupting public tx hashes', () => {
		const leaked = `err key=${DUMMY_KEY_A} bare=${DUMMY_KEY_A.slice(2)} tx=${SAMPLE_TX} privateKey="${DUMMY_KEY_B}"`;
		const redacted = redactSecrets(leaked, [DUMMY_KEY_A]);
		assert.ok(!redacted.includes(DUMMY_KEY_A.slice(2)));
		assert.ok(!redacted.includes(DUMMY_KEY_B.slice(2)));
		assert.ok(redacted.includes(SAMPLE_TX), 'Public tx hash must remain readable');
		assert.match(redacted, /\[REDACTED_KEY\]/);
	});

	it('redacts private key appearing in thrown executor error', async () => {
		await assert.rejects(
			executeSicOperation(
				baseConfig({ privateKey: DUMMY_KEY_A }),
				'sic_read_task',
				{ taskId: '1' },
				{
					skipChainProbe: true,
					sessionRunner: async () => {
						throw new Error(`boom ${DUMMY_KEY_A}`);
					},
				},
			),
			(err: Error) => {
				assert.ok(!err.message.includes(DUMMY_KEY_A.slice(2)));
				assert.ok(err.message.includes('[REDACTED_KEY]'));
				return true;
			},
		);
	});
});

describe('Per-tool schema validation', () => {
	it('handles amount vs amountUsdc and deadline vs inSeconds mutual exclusion', () => {
		assert.throws(
			() => validateAndBuildToolArgs('sic_quote', { amount: '1000000', amountUsdc: '1' }),
			/not both/i,
		);
		assert.throws(
			() =>
				validateAndBuildToolArgs('sic_post_task', {
					amountUsdc: '1',
					deadline: String(Math.floor(Date.now() / 1000) + 600),
					inSeconds: '600',
					spec: 'x',
				}),
			/not both/i,
		);
		assert.throws(
			() =>
				validateAndBuildToolArgs('sic_post_task', {
					amountUsdc: '1',
					deadline: '100',
					spec: 'past deadline',
				}),
			/future/i,
		);
	});

	it('preserves sic-escrow-mcp workerBps (string) vs workerShareBps (number) distinction', () => {
		const prev = validateAndBuildToolArgs('sic_preview_resolve', { taskId: '1', workerBps: 5000 });
		assert.strictEqual(prev.workerBps, '5000');

		const res = validateAndBuildToolArgs('sic_resolve', { taskId: '1', workerShareBps: '7500' });
		assert.strictEqual(res.workerShareBps, 7500);

		assert.throws(
			() => validateAndBuildToolArgs('sic_resolve', { taskId: '1', workerShareBps: 10001 }),
			/0 to 10000/i,
		);
	});

	it('validates taskId, addresses, and required text fields', () => {
		assert.throws(() => validateAndBuildToolArgs('sic_read_task', { taskId: '0' }), /positive integer/i);
		assert.throws(
			() => validateAndBuildToolArgs('sic_assign_worker', { taskId: '1', worker: 'not-an-address' }),
			/20-byte address/i,
		);
		assert.throws(() => validateAndBuildToolArgs('sic_submit', { taskId: '1', result: '  ' }), /required/i);
		assert.throws(() => validateAndBuildToolArgs('sic_dispute', { taskId: '1', reason: '' }), /required/i);
	});

	it('allows sic_quote above maxTaskUsdc because quote is read-only', () => {
		const out = validateAndBuildToolArgs(
			'sic_quote',
			{ amountUsdc: '100' },
			{ maxTaskBaseUnits: 5_000_000n },
		);
		assert.equal(out.amountUsdc, '100');
	});
});

describe('Published sic-escrow-mcp parity & stdio lifecycle', () => {
	it('matches all 15 tools exported by the installed sic-escrow-mcp npm package', async () => {
		const binPath = path.resolve(__dirname, '../../node_modules/sic-escrow-mcp/dist/mcp.js');
		assert.ok(existsSync(binPath), 'sic-escrow-mcp must be installed in node_modules');
		const cfg = normalizeConfig(
			baseConfig({
				mcpCommand: process.execPath,
				mcpArgs: [binPath],
			}),
		);
		const tools = await withSicMcpSession(cfg, (s) => s.listTools());
		assert.deepEqual([...tools].sort(), [...SIC_ALLOWED_TOOLS].sort());
	});

	it('runs end-to-end two-agent hire, claim, submit, accept flow over stdio MCP', async () => {
		const tempDir = mkdtempSync(path.join(os.tmpdir(), 'sic-n8n-test-'));
		const stateFile = path.join(tempDir, 'state.json');
		const mockServerPath = path.resolve(__dirname, '../scripts/mock-sic-mcp-server.js');
		const childArgs = [
			'-e',
			`process.env.SIC_MOCK_STATE_FILE=${JSON.stringify(stateFile)};require(${JSON.stringify(mockServerPath)});`,
		];

		try {
			const posterDry = baseConfig({ mcpCommand: process.execPath, mcpArgs: childArgs, allowWrites: false });
			const posterWrite = baseConfig({
				mcpCommand: process.execPath,
				mcpArgs: childArgs,
				allowWrites: true,
				privateKey: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
			});
			const workerWrite = baseConfig({
				mcpCommand: process.execPath,
				mcpArgs: childArgs,
				allowWrites: true,
				privateKey: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
			});
			const opts = { skipChainProbe: true };

			const dry = await executeSicOperation(
				posterDry,
				'sic_post_task',
				{ amountUsdc: '2', inSeconds: '3600', spec: 'dry run' },
				opts,
			);
			assert.equal((dry.data as { dryRun: boolean }).dryRun, true);

			const posted = await executeSicOperation(
				posterWrite,
				'sic_post_task',
				{ amountUsdc: '2', inSeconds: '3600', spec: 'real mock step' },
				opts,
			);
			const taskId = (posted.data as { taskId: string }).taskId;
			assert.equal(taskId, '1');

			await executeSicOperation(workerWrite, 'sic_claim', { taskId }, opts);
			await executeSicOperation(workerWrite, 'sic_submit', { taskId, result: 'done' }, opts);
			const accepted = await executeSicOperation(posterWrite, 'sic_accept', { taskId }, opts);
			const data = accepted.data as { status: string; workerNet: string; fee: string };
			assert.equal(data.status, 'Accepted');
			assert.equal(data.fee, '10000'); // 0.50% of 2 USDC
			assert.equal(data.workerNet, '1990000');
		} finally {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});
});

describe('n8n node & credential metadata contracts', () => {
	it('exposes usableAsTool=true, all 15 operations, and safe credential defaults', () => {
		const node = new SicEscrow();
		assert.equal(node.description.name, 'sicEscrow');
		assert.equal(node.description.usableAsTool, true);
		const opProp = node.description.properties.find((p) => p.name === 'operation');
		assert.ok(opProp?.options);
		const opValues = opProp.options.map((o) => String(o.value)).sort();
		assert.deepEqual(opValues, [...SIC_ALLOWED_TOOLS].sort());

		const creds = new SicEscrowApi();
		assert.equal(creds.name, 'sicEscrowApi');
		const allowWrites = creds.properties.find((p) => p.name === 'allowWrites');
		const allowMainnet = creds.properties.find((p) => p.name === 'allowMainnet');
		const maxTask = creds.properties.find((p) => p.name === 'maxTaskUsdc');
		const pk = creds.properties.find((p) => p.name === 'privateKey');
		assert.equal(allowWrites?.default, false);
		assert.equal(allowMainnet?.default, false);
		assert.equal(maxTask?.default, '5');
		assert.equal(pk?.typeOptions?.password, true);
	});

	it('executes SicEscrow node cleanly and supports continueOnFail', async () => {
		const node = new SicEscrow();
		const makeCtx = (operation: string, continueOnFail: boolean): IExecuteFunctions =>
			({
				getInputData: () => [{ json: {} } as INodeExecutionData],
				getCredentials: async () => ({
					rpcUrl: 'https://mainnet.base.org',
					escrowAddress: SAMPLE_ADDR,
					usdcAddress: '0x2222222222222222222222222222222222222222',
					allowMainnet: false,
					allowWrites: false,
				}),
				getNodeParameter: (name: string) => (name === 'operation' ? operation : ''),
				continueOnFail: () => continueOnFail,
			}) as IExecuteFunctions;

		const [out] = await node.execute.call(makeCtx('sic_config', true));
		assert.equal(out.length, 1);
		assert.match(String(out[0].json.error), /Refusing Base mainnet/);

		await assert.rejects(() => node.execute.call(makeCtx('sic_config', false)), /Refusing Base mainnet/);
	});

	it('ships a valid importable n8n workflow JSON referencing sicEscrow', () => {
		const wfPath = path.resolve(__dirname, '../../workflows/sic-two-agent-escrow.json');
		const wf = JSON.parse(readFileSync(wfPath, 'utf8')) as {
			nodes: Array<{ type: string; parameters?: { operation?: string } }>;
			connections: Record<string, unknown>;
		};
		const sicNodes = wf.nodes.filter((n) => n.type === 'n8n-nodes-sic-escrow.sicEscrow');
		assert.equal(sicNodes.length, 6);
		assert.deepEqual(
			sicNodes.map((n) => n.parameters?.operation),
			['sic_quote', 'sic_post_task', 'sic_claim', 'sic_submit', 'sic_accept', 'sic_read_task'],
		);
		assert.ok(Object.keys(wf.connections).length >= 6);
	});
});
