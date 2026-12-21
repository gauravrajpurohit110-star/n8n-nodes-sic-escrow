import { BASE_MAINNET_CHAIN_ID } from './constants';
import { withSicMcpSession, type SicToolCallOutput } from './mcpClient';
import {
	assertAllowedTool,
	assertChainSafety,
	isWriteTool,
	looksLikeBaseMainnetUrl,
	normalizeConfig,
	probeChainId,
	redactSecrets,
	validateAndBuildToolArgs,
	type NormalizedSicConfig,
	type SicConnectionConfig,
} from './validation';

export interface ExecuteSicOptions {
	/**
	 * Skip live RPC eth_chainId probe (useful for offline unit tests with a mock MCP server).
	 * Production node execution keeps probing enabled.
	 */
	skipChainProbe?: boolean;
	chainIdProbe?: (rpcUrl: string, timeoutMs: number) => Promise<number>;
	sessionRunner?: <T>(
		config: NormalizedSicConfig,
		fn: (session: { callTool(tool: string, args: Record<string, unknown>): Promise<SicToolCallOutput> }) => Promise<T>,
	) => Promise<T>;
}

export interface ExecuteSicResult {
	tool: string;
	isWriteTool: boolean;
	writesEnabled: boolean;
	chainId: number | null;
	data: unknown;
}

export async function executeSicOperation(
	rawConfig: SicConnectionConfig,
	rawTool: string,
	rawParams: Record<string, unknown> = {},
	options: ExecuteSicOptions = {},
): Promise<ExecuteSicResult> {
	const config = normalizeConfig(rawConfig);
	const tool = assertAllowedTool(rawTool);
	const write = isWriteTool(tool);

	try {
		// Fail closed on obvious Base mainnet endpoints before touching the network or MCP transport.
		if (!config.allowMainnet && looksLikeBaseMainnetUrl(config.rpcUrl)) {
			assertChainSafety(BASE_MAINNET_CHAIN_ID, false);
		}

		// Validate tool arguments & spend limit before spawning stdio or probing the chain.
		const args = validateAndBuildToolArgs(tool, rawParams, {
			maxTaskBaseUnits: config.maxTaskBaseUnits,
		});

		let chainId: number | null = null;
		if (!options.skipChainProbe) {
			const probe = options.chainIdProbe ?? probeChainId;
			chainId = await probe(config.rpcUrl, Math.min(config.timeoutMs, 10_000));
			assertChainSafety(chainId, config.allowMainnet);
		}

		const run = options.sessionRunner ?? withSicMcpSession;
		const output = await run(config, (session) => session.callTool(tool, args));

		return {
			tool,
			isWriteTool: write,
			writesEnabled: config.allowWrites,
			chainId,
			data: output.data,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(redactSecrets(message, [config.privateKey]));
	}
}
