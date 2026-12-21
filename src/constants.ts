export const SIC_PACKAGE_VERSION = '0.1.0';
export const SIC_MCP_PACKAGE = 'sic-escrow-mcp';

export const BASE_MAINNET_CHAIN_ID = 8453;
export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const LOCAL_ANVIL_CHAIN_IDS = [31337, 1337] as const;

export const BASE_MAINNET_ESCROW = '0x6a156bb17046cb941b79ac7691b242163f98a472';
export const BASE_MAINNET_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

export const DEFAULT_MAX_TASK_USDC = '5';
export const DEFAULT_MCP_COMMAND = 'npx';
export const DEFAULT_MCP_ARGS = ['-y', 'sic-escrow-mcp'] as const;
export const DEFAULT_TIMEOUT_MS = 30_000;

export const SIC_READ_TOOLS = [
	'sic_config',
	'sic_quote',
	'sic_list_tasks',
	'sic_read_task',
	'sic_preview_resolve',
] as const;

export const SIC_WRITE_TOOLS = [
	'sic_post_task',
	'sic_assign_worker',
	'sic_claim',
	'sic_submit',
	'sic_accept',
	'sic_finalize',
	'sic_dispute',
	'sic_resolve',
	'sic_refund',
	'sic_cancel',
] as const;

export const SIC_ALLOWED_TOOLS = [...SIC_READ_TOOLS, ...SIC_WRITE_TOOLS] as const;

export type SicReadTool = (typeof SIC_READ_TOOLS)[number];
export type SicWriteTool = (typeof SIC_WRITE_TOOLS)[number];
export type SicToolName = (typeof SIC_ALLOWED_TOOLS)[number];

export const SIC_READ_TOOL_SET: ReadonlySet<string> = new Set(SIC_READ_TOOLS);
export const SIC_WRITE_TOOL_SET: ReadonlySet<string> = new Set(SIC_WRITE_TOOLS);
export const SIC_ALLOWED_TOOL_SET: ReadonlySet<string> = new Set(SIC_ALLOWED_TOOLS);
