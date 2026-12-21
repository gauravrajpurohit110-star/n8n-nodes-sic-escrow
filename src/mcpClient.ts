import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SIC_PACKAGE_VERSION, type SicToolName } from './constants';
import {
	assertAllowedTool,
	buildScrubbedEnv,
	redactSecrets,
	type NormalizedSicConfig,
} from './validation';

export interface SicToolCallOutput {
	tool: SicToolName;
	isError: boolean;
	data: unknown;
	rawText: string;
}

type TextContentItem = { type?: string; text?: string };

function extractText(content: unknown): string {
	if (!Array.isArray(content)) return '';
	return content
		.map((item) => {
			const c = item as TextContentItem;
			return c && c.type === 'text' && typeof c.text === 'string' ? c.text : '';
		})
		.filter(Boolean)
		.join('\n');
}

function tryParseJson(text: string): unknown {
	const trimmed = text.trim();
	if (!trimmed) return null;
	if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
		try {
			return JSON.parse(trimmed);
		} catch {
			return text;
		}
	}
	return text;
}

export class SicMcpSession {
	private readonly config: NormalizedSicConfig;
	private client: Client | null = null;
	private transport: StdioClientTransport | null = null;

	constructor(config: NormalizedSicConfig) {
		this.config = config;
	}

	async connect(): Promise<void> {
		if (this.client) return;

		const env = buildScrubbedEnv(this.config);
		const transport = new StdioClientTransport({
			command: this.config.mcpCommand,
			args: this.config.mcpArgs,
			env,
			stderr: 'pipe',
		});

		const client = new Client({
			name: 'n8n-nodes-sic-escrow',
			version: SIC_PACKAGE_VERSION,
		});

		try {
			await client.connect(transport);
			this.transport = transport;
			this.client = client;
		} catch (error) {
			await transport.close().catch(() => undefined);
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(
				`Failed to start SIC MCP server: ${redactSecrets(message, [this.config.privateKey])}`,
			);
		}
	}

	async listTools(): Promise<string[]> {
		const client = this.requireClient();
		const res = await client.listTools();
		return res.tools.map((t) => t.name);
	}

	async callTool(tool: string, args: Record<string, unknown> = {}): Promise<SicToolCallOutput> {
		const allowedTool = assertAllowedTool(tool);
		const client = this.requireClient();

		const result = await client.callTool(
			{ name: allowedTool, arguments: args },
			undefined,
			{ timeout: this.config.timeoutMs },
		);

		const rawText = redactSecrets(extractText(result.content), [this.config.privateKey]);
		const data = tryParseJson(rawText);
		const isError = Boolean(result.isError);

		if (isError) {
			throw new Error(rawText || `SIC MCP tool "${allowedTool}" returned an error.`);
		}

		return { tool: allowedTool, isError: false, data, rawText };
	}

	async close(): Promise<void> {
		const client = this.client;
		const transport = this.transport;
		this.client = null;
		this.transport = null;
		if (client) {
			await client.close().catch(() => undefined);
		}
		if (transport) {
			await transport.close().catch(() => undefined);
		}
	}

	private requireClient(): Client {
		if (!this.client) {
			throw new Error('SicMcpSession is not connected.');
		}
		return this.client;
	}
}

export async function withSicMcpSession<T>(
	config: NormalizedSicConfig,
	fn: (session: SicMcpSession) => Promise<T>,
): Promise<T> {
	const session = new SicMcpSession(config);
	try {
		await session.connect();
		return await fn(session);
	} finally {
		await session.close();
	}
}
