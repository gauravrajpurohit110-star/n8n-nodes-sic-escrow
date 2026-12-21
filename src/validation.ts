import {
	BASE_MAINNET_CHAIN_ID,
	DEFAULT_MAX_TASK_USDC,
	DEFAULT_MCP_ARGS,
	DEFAULT_MCP_COMMAND,
	SIC_ALLOWED_TOOL_SET,
	SIC_WRITE_TOOL_SET,
	type SicToolName,
} from './constants';

export interface SicConnectionConfig {
	rpcUrl: string;
	escrowAddress: string;
	usdcAddress: string;
	privateKey?: string;
	allowMainnet?: boolean;
	allowWrites?: boolean;
	maxTaskUsdc?: string;
	mcpCommand?: string;
	mcpArgs?: string[];
	timeoutMs?: number;
}

export interface NormalizedSicConfig {
	rpcUrl: string;
	escrowAddress: string;
	usdcAddress: string;
	privateKey?: string;
	allowMainnet: boolean;
	allowWrites: boolean;
	maxTaskUsdc: string;
	maxTaskBaseUnits: bigint;
	mcpCommand: string;
	mcpArgs: string[];
	timeoutMs: number;
}

const ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const PRIVATE_KEY_RE = /^(0x)?[a-fA-F0-9]{64}$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const NON_NEGATIVE_INT_RE = /^\d+$/;
const DECIMAL_USDC_RE = /^\d+(\.\d+)?$/;
const USDC_DECIMALS = 6;
const SAFE_ENV_KEYS = [
	'PATH',
	'Path',
	'PATHEXT',
	'HOME',
	'USERPROFILE',
	'APPDATA',
	'LOCALAPPDATA',
	'SystemRoot',
	'SYSTEMROOT',
	'ComSpec',
	'TEMP',
	'TMP',
	'TMPDIR',
	'npm_config_cache',
	'NPM_CONFIG_CACHE',
	'XDG_CACHE_HOME',
	'NODE_OPTIONS',
	'SSL_CERT_FILE',
	'NODE_EXTRA_CA_CERTS',
] as const;

export function isFlagEnabled(value: unknown): boolean {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value === 1;
	if (typeof value !== 'string') return false;
	const norm = value.trim().toLowerCase();
	return norm === '1' || norm === 'true' || norm === 'yes';
}

export function assertAllowedTool(tool: string): SicToolName {
	if (!SIC_ALLOWED_TOOL_SET.has(tool)) {
		throw new Error(
			`Refusing unknown SIC tool "${tool}". Allowed tools: ${Array.from(SIC_ALLOWED_TOOL_SET).join(', ')}.`,
		);
	}
	return tool as SicToolName;
}

export function isWriteTool(tool: SicToolName): boolean {
	return SIC_WRITE_TOOL_SET.has(tool);
}

export function assertAddress(value: string, label: string): string {
	const trimmed = value.trim();
	if (!ADDRESS_RE.test(trimmed)) {
		throw new Error(`${label} must be a 0x-prefixed 20-byte address.`);
	}
	return trimmed;
}

export function assertPositiveIntString(value: unknown, label: string): string {
	const s = String(value ?? '').trim();
	if (!POSITIVE_INT_RE.test(s)) {
		throw new Error(`${label} must be a positive integer.`);
	}
	return s;
}

export function assertWorkerBps(value: unknown, label = 'workerBps'): number {
	const s = String(value ?? '').trim();
	if (!NON_NEGATIVE_INT_RE.test(s)) {
		throw new Error(`${label} must be an integer from 0 to 10000.`);
	}
	const n = Number(s);
	if (!Number.isSafeInteger(n) || n < 0 || n > 10_000) {
		throw new Error(`${label} must be an integer from 0 to 10000.`);
	}
	return n;
}

export function parseDecimalUsdc(value: string, decimals = USDC_DECIMALS): bigint {
	const trimmed = value.trim();
	if (!DECIMAL_USDC_RE.test(trimmed)) {
		throw new Error('amountUsdc must be a decimal USDC amount such as "1" or "1.5".');
	}
	const [whole, fraction = ''] = trimmed.split('.');
	if (fraction.length > decimals) {
		throw new Error(`amountUsdc cannot have more than ${decimals} decimal places.`);
	}
	const scale = 10n ** BigInt(decimals);
	const frac = BigInt(fraction.padEnd(decimals, '0') || '0');
	return BigInt(whole) * scale + frac;
}

export function formatUsdc(baseUnits: bigint, decimals = USDC_DECIMALS): string {
	const scale = 10n ** BigInt(decimals);
	const whole = baseUnits / scale;
	const frac = (baseUnits % scale).toString().padStart(decimals, '0');
	return `${whole}.${frac}`;
}

export function parseMcpArgs(raw: string | string[] | undefined): string[] {
	if (Array.isArray(raw)) {
		return raw.map((a) => String(a)).filter((a) => a.length > 0);
	}
	if (!raw || !raw.trim()) {
		return [...DEFAULT_MCP_ARGS];
	}
	return raw
		.trim()
		.split(/\s+/)
		.filter((a) => a.length > 0);
}

export function validateRpcUrl(raw: string): string {
	const trimmed = raw.trim();
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error('rpcUrl must be a valid http(s) URL.');
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(`Unsupported rpcUrl protocol "${parsed.protocol}". Use http:// or https://.`);
	}
	return trimmed;
}

export function normalizeConfig(input: SicConnectionConfig): NormalizedSicConfig {
	const rpcUrl = validateRpcUrl(input.rpcUrl);
	const escrowAddress = assertAddress(input.escrowAddress, 'escrowAddress');
	const usdcAddress = assertAddress(input.usdcAddress, 'usdcAddress');

	let privateKey: string | undefined;
	if (input.privateKey && input.privateKey.trim().length > 0) {
		const trimmed = input.privateKey.trim();
		if (!PRIVATE_KEY_RE.test(trimmed)) {
			throw new Error('privateKey must be a 32-byte hex key (never logged or returned).');
		}
		privateKey = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
	}

	const maxTaskUsdc = (input.maxTaskUsdc ?? DEFAULT_MAX_TASK_USDC).trim() || DEFAULT_MAX_TASK_USDC;
	const maxTaskBaseUnits = parseDecimalUsdc(maxTaskUsdc);
	if (maxTaskBaseUnits <= 0n) {
		throw new Error('maxTaskUsdc must be greater than zero.');
	}

	const mcpCommand = (input.mcpCommand ?? DEFAULT_MCP_COMMAND).trim() || DEFAULT_MCP_COMMAND;
	if (/[\r\n;&|`$<>]/.test(mcpCommand)) {
		throw new Error('mcpCommand contains disallowed shell characters.');
	}
	const mcpArgs = parseMcpArgs(input.mcpArgs);
	for (const arg of mcpArgs) {
		if (/[\r\n]/.test(arg)) {
			throw new Error('mcpArgs must not contain newlines.');
		}
	}

	const timeoutMs = input.timeoutMs ?? 30_000;
	if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 300_000) {
		throw new Error('timeoutMs must be between 1000 and 300000.');
	}

	return {
		rpcUrl,
		escrowAddress,
		usdcAddress,
		privateKey,
		allowMainnet: isFlagEnabled(input.allowMainnet),
		allowWrites: isFlagEnabled(input.allowWrites),
		maxTaskUsdc,
		maxTaskBaseUnits,
		mcpCommand,
		mcpArgs,
		timeoutMs,
	};
}

export function redactSecrets(input: string, knownSecrets: Array<string | undefined> = []): string {
	let output = input;
	for (const secret of knownSecrets) {
		if (!secret) continue;
		const trimmed = secret.trim();
		if (!trimmed) continue;
		const variants = new Set<string>([trimmed]);
		if (trimmed.startsWith('0x')) {
			variants.add(trimmed.slice(2));
		} else if (/^[a-fA-F0-9]{64}$/.test(trimmed)) {
			variants.add(`0x${trimmed}`);
		}
		for (const v of variants) {
			if (v.length < 8) continue;
			const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			output = output.replace(new RegExp(escaped, 'gi'), '[REDACTED_KEY]');
		}
	}
	// Strip labeled private key assignments without corrupting public tx hashes.
	output = output.replace(
		/(SIC_PRIVATE_KEY|privateKey|private_key)(\s*[:=]\s*["']?)(0x)?[a-fA-F0-9]{16,}/gi,
		'$1$2[REDACTED_KEY]',
	);
	return output;
}

export function buildScrubbedEnv(
	config: NormalizedSicConfig,
	hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const env: Record<string, string> = {};
	for (const key of SAFE_ENV_KEYS) {
		const value = hostEnv[key];
		if (typeof value === 'string') {
			env[key] = value;
		}
	}

	env.SIC_RPC_URL = config.rpcUrl;
	env.SIC_ESCROW_ADDRESS = config.escrowAddress;
	env.SIC_USDC_ADDRESS = config.usdcAddress;
	env.SIC_MAINNET = config.allowMainnet ? 'true' : 'false';
	env.SIC_MCP_ALLOW_WRITES = config.allowWrites ? 'true' : 'false';
	env.SIC_MCP_MAX_TASK_USDC = config.maxTaskUsdc;

	if (config.privateKey) {
		env.SIC_PRIVATE_KEY = config.privateKey;
	}
	return env;
}

function cleanOptionalString(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	const s = String(value).trim();
	return s.length > 0 ? s : undefined;
}

function validateAmountPair(
	params: Record<string, unknown>,
	maxTaskBaseUnits?: bigint,
): Record<string, string> {
	const amount = cleanOptionalString(params.amount);
	const amountUsdc = cleanOptionalString(params.amountUsdc);
	if (amount && amountUsdc) {
		throw new Error('Pass amount or amountUsdc, not both.');
	}
	if (!amount && !amountUsdc) {
		throw new Error('Either amount (base units) or amountUsdc (decimal USDC) is required.');
	}
	if (amount) {
		const validated = assertPositiveIntString(amount, 'amount');
		const units = BigInt(validated);
		if (maxTaskBaseUnits !== undefined && units > maxTaskBaseUnits) {
			throw new Error(
				`Refusing task of ${formatUsdc(units)} USDC: exceeds maxTaskUsdc limit (${formatUsdc(maxTaskBaseUnits)} USDC).`,
			);
		}
		return { amount: validated };
	}
	const units = parseDecimalUsdc(amountUsdc!);
	if (units <= 0n) {
		throw new Error('amountUsdc must be greater than zero.');
	}
	if (maxTaskBaseUnits !== undefined && units > maxTaskBaseUnits) {
		throw new Error(
			`Refusing task of ${formatUsdc(units)} USDC: exceeds maxTaskUsdc limit (${formatUsdc(maxTaskBaseUnits)} USDC).`,
		);
	}
	return { amountUsdc: amountUsdc! };
}

function validateDeadlinePair(params: Record<string, unknown>): Record<string, string> {
	const deadline = cleanOptionalString(params.deadline);
	const inSeconds = cleanOptionalString(params.inSeconds);
	if (deadline && inSeconds) {
		throw new Error('Pass deadline or inSeconds, not both.');
	}
	if (!deadline && !inSeconds) {
		throw new Error('Either deadline (unix seconds) or inSeconds is required.');
	}
	if (deadline) {
		const validated = assertPositiveIntString(deadline, 'deadline');
		const now = BigInt(Math.floor(Date.now() / 1000));
		if (BigInt(validated) <= now) {
			throw new Error('deadline must be in the future.');
		}
		return { deadline: validated };
	}
	return { inSeconds: assertPositiveIntString(inSeconds, 'inSeconds') };
}

export function validateAndBuildToolArgs(
	tool: string,
	rawParams: Record<string, unknown> = {},
	options: { maxTaskBaseUnits?: bigint } = {},
): Record<string, unknown> {
	const name = assertAllowedTool(tool);

	switch (name) {
		case 'sic_config':
		case 'sic_list_tasks':
			return {};

		case 'sic_quote':
			// Quote is read-only, so do not block above maxTaskUsdc.
			return validateAmountPair(rawParams);

		case 'sic_read_task':
		case 'sic_claim':
		case 'sic_accept':
		case 'sic_refund':
		case 'sic_cancel':
		case 'sic_finalize':
			return { taskId: assertPositiveIntString(rawParams.taskId, 'taskId') };

		case 'sic_preview_resolve':
			return {
				taskId: assertPositiveIntString(rawParams.taskId, 'taskId'),
				// NOTE: sic-escrow-mcp expects string "workerBps" on sic_preview_resolve.
				workerBps: String(assertWorkerBps(rawParams.workerBps, 'workerBps')),
			};

		case 'sic_post_task': {
			const spec = cleanOptionalString(rawParams.spec);
			if (!spec) {
				throw new Error('spec is required.');
			}
			const worker = cleanOptionalString(rawParams.worker);
			const out: Record<string, unknown> = {
				...validateAmountPair(rawParams, options.maxTaskBaseUnits),
				...validateDeadlinePair(rawParams),
				spec,
			};
			if (worker) {
				out.worker = assertAddress(worker, 'worker');
			}
			return out;
		}

		case 'sic_assign_worker': {
			const worker = cleanOptionalString(rawParams.worker);
			if (!worker) {
				throw new Error('worker is required.');
			}
			return {
				taskId: assertPositiveIntString(rawParams.taskId, 'taskId'),
				worker: assertAddress(worker, 'worker'),
			};
		}

		case 'sic_submit': {
			const result = cleanOptionalString(rawParams.result);
			if (!result) {
				throw new Error('result is required.');
			}
			return {
				taskId: assertPositiveIntString(rawParams.taskId, 'taskId'),
				result,
			};
		}

		case 'sic_dispute': {
			const reason = cleanOptionalString(rawParams.reason);
			if (!reason) {
				throw new Error('reason is required.');
			}
			return {
				taskId: assertPositiveIntString(rawParams.taskId, 'taskId'),
				reason,
			};
		}

		case 'sic_resolve':
			return {
				taskId: assertPositiveIntString(rawParams.taskId, 'taskId'),
				// NOTE: sic-escrow-mcp expects numeric "workerShareBps" on sic_resolve.
				workerShareBps: assertWorkerBps(rawParams.workerShareBps, 'workerShareBps'),
			};
	}
}

export async function probeChainId(rpcUrl: string, timeoutMs = 10_000): Promise<number> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetch(rpcUrl, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
			signal: controller.signal,
		});
		if (!res.ok) {
			throw new Error(`RPC responded HTTP ${res.status} during eth_chainId probe.`);
		}
		const payload = (await res.json()) as { result?: string; error?: { message?: string } };
		if (payload.error || typeof payload.result !== 'string') {
			throw new Error(payload.error?.message ?? 'Invalid eth_chainId JSON-RPC response.');
		}
		const chainId = Number(BigInt(payload.result));
		if (!Number.isSafeInteger(chainId) || chainId <= 0) {
			throw new Error(`Unexpected chainId "${payload.result}".`);
		}
		return chainId;
	} finally {
		clearTimeout(timer);
	}
}

export function assertChainSafety(chainId: number, allowMainnet: boolean): void {
	if (chainId === BASE_MAINNET_CHAIN_ID && !allowMainnet) {
		throw new Error(
			`Refusing Base mainnet (chain id ${BASE_MAINNET_CHAIN_ID}) because SIC_MAINNET=true is not set.`,
		);
	}
}

export function looksLikeBaseMainnetUrl(rpcUrl: string): boolean {
	try {
		const u = new URL(rpcUrl);
		return /(^|\.)mainnet\.base\.org$/i.test(u.hostname);
	} catch {
		return false;
	}
}
