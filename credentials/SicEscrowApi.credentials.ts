import type { ICredentialType, INodeProperties } from 'n8n-workflow';

export class SicEscrowApi implements ICredentialType {
	name = 'sicEscrowApi';
	displayName = 'SIC Escrow API';
	documentationUrl = 'https://github.com/siccfo/sic-escrow';

	properties: INodeProperties[] = [
		{
			displayName: 'RPC URL',
			name: 'rpcUrl',
			type: 'string',
			default: 'http://127.0.0.1:18545',
			required: true,
			placeholder: 'https://sepolia.base.org',
			description:
				'JSON-RPC URL for local Anvil (31337/1337), Base Sepolia (84532), or Base mainnet (8453, requires Allow Mainnet).',
		},
		{
			displayName: 'Escrow Contract Address',
			name: 'escrowAddress',
			type: 'string',
			default: '',
			required: true,
			placeholder: '0x6a156bb17046cb941b79ac7691b242163f98a472',
			description: 'Deployed SICEscrow contract address (0x-prefixed 20-byte address).',
		},
		{
			displayName: 'USDC Token Address',
			name: 'usdcAddress',
			type: 'string',
			default: '',
			required: true,
			placeholder: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
			description: 'Settlement ERC-20 token address (MockUSDC on Anvil or Circle USDC on Base).',
		},
		{
			displayName: 'Private Key (Optional)',
			name: 'privateKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			placeholder: '0xYOUR_DEDICATED_HOT_WALLET_PRIVATE_KEY',
			description:
				'Leave empty for read-only lookups. For writes, use a dedicated low-balance wallet only. Never logged or returned.',
		},
		{
			displayName: 'Allow Writes',
			name: 'allowWrites',
			type: 'boolean',
			default: false,
			description:
				'When false (default), write operations return a dry-run preview without sending transactions.',
		},
		{
			displayName: 'Allow Base Mainnet (Chain 8453)',
			name: 'allowMainnet',
			type: 'boolean',
			default: false,
			description:
				'Safety guard: Base mainnet (chain id 8453) is refused unless explicitly enabled here.',
		},
		{
			displayName: 'Max Task USDC',
			name: 'maxTaskUsdc',
			type: 'string',
			default: '5',
			description:
				'Local per-task spend cap enforced before posting tasks (forwarded as SIC_MCP_MAX_TASK_USDC).',
		},
		{
			displayName: 'MCP Command',
			name: 'mcpCommand',
			type: 'string',
			default: 'npx',
			description: 'Executable used to launch the stdio MCP server (default: npx).',
		},
		{
			displayName: 'MCP Arguments',
			name: 'mcpArgs',
			type: 'string',
			default: '-y sic-escrow-mcp',
			description: 'Whitespace-separated arguments passed to the MCP command.',
		},
	];
}
