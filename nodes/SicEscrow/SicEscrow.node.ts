import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { executeSicOperation } from '../../src/executor';
import type { SicConnectionConfig } from '../../src/validation';

function buildParamsFromNode(ctx: IExecuteFunctions, operation: string, itemIndex: number): Record<string, unknown> {
	const getStr = (name: string): string | undefined => {
		const v = ctx.getNodeParameter(name, itemIndex, '') as unknown;
		if (v === undefined || v === null) return undefined;
		const s = String(v).trim();
		return s.length > 0 ? s : undefined;
	};

	switch (operation) {
		case 'sic_config':
		case 'sic_list_tasks':
			return {};

		case 'sic_quote':
			return {
				amount: getStr('amount'),
				amountUsdc: getStr('amountUsdc'),
			};

		case 'sic_read_task':
		case 'sic_claim':
		case 'sic_accept':
		case 'sic_refund':
		case 'sic_cancel':
		case 'sic_finalize':
			return { taskId: getStr('taskId') };

		case 'sic_preview_resolve':
			return {
				taskId: getStr('taskId'),
				workerBps: getStr('workerBps'),
			};

		case 'sic_post_task':
			return {
				amount: getStr('amount'),
				amountUsdc: getStr('amountUsdc'),
				deadline: getStr('deadline'),
				inSeconds: getStr('inSeconds'),
				spec: getStr('spec'),
				worker: getStr('worker'),
			};

		case 'sic_assign_worker':
			return {
				taskId: getStr('taskId'),
				worker: getStr('worker'),
			};

		case 'sic_submit':
			return {
				taskId: getStr('taskId'),
				result: getStr('result'),
			};

		case 'sic_dispute':
			return {
				taskId: getStr('taskId'),
				reason: getStr('reason'),
			};

		case 'sic_resolve': {
			const rawBps = ctx.getNodeParameter('workerShareBps', itemIndex, 5000);
			return {
				taskId: getStr('taskId'),
				workerShareBps: rawBps,
			};
		}

		default:
			// Forward unknown operations so executor allowlist rejects them cleanly.
			return {};
	}
}

function toConnectionConfig(creds: IDataObject): SicConnectionConfig {
	return {
		rpcUrl: String(creds.rpcUrl ?? ''),
		escrowAddress: String(creds.escrowAddress ?? ''),
		usdcAddress: String(creds.usdcAddress ?? ''),
		privateKey: creds.privateKey ? String(creds.privateKey) : undefined,
		allowWrites: Boolean(creds.allowWrites),
		allowMainnet: Boolean(creds.allowMainnet),
		maxTaskUsdc: creds.maxTaskUsdc ? String(creds.maxTaskUsdc) : undefined,
		mcpCommand: creds.mcpCommand ? String(creds.mcpCommand) : undefined,
		mcpArgs: creds.mcpArgs ? String(creds.mcpArgs).trim().split(/\s+/).filter(Boolean) : undefined,
	};
}

export class SicEscrow implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'SIC Escrow',
		name: 'sicEscrow',
		icon: 'file:sicEscrow.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Interact with the SIC USDC task escrow on Base via sic-escrow-mcp. Read-only / dry-run by default.',
		defaults: {
			name: 'SIC Escrow',
		},
		usableAsTool: true,
		inputs: ['main'],
		outputs: ['main'],
		credentials: [
			{
				name: 'sicEscrowApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				default: 'sic_list_tasks',
				description: 'SIC MCP tool to invoke (strict allowlist of all 15 sic-escrow-mcp tools).',
				options: [
					{ name: 'Config (Read)', value: 'sic_config', action: 'Read escrow configuration' },
					{ name: 'Quote Fee (Read)', value: 'sic_quote', action: 'Quote fee and worker net' },
					{ name: 'List Tasks (Read)', value: 'sic_list_tasks', action: 'List all tasks' },
					{ name: 'Read Task (Read)', value: 'sic_read_task', action: 'Read a single task' },
					{
						name: 'Preview Resolve (Read)',
						value: 'sic_preview_resolve',
						action: 'Preview dispute split',
					},
					{
						name: 'Post Task (Write)',
						value: 'sic_post_task',
						action: 'Post or atomically assign a task',
					},
					{
						name: 'Assign Worker (Write)',
						value: 'sic_assign_worker',
						action: 'Assign worker to open task',
					},
					{ name: 'Claim Task (Write)', value: 'sic_claim', action: 'Claim an open task' },
					{ name: 'Submit Result (Write)', value: 'sic_submit', action: 'Submit task result' },
					{ name: 'Accept Task (Write)', value: 'sic_accept', action: 'Accept and pay worker' },
					{
						name: 'Finalize Task (Write)',
						value: 'sic_finalize',
						action: 'Finalize after review window',
					},
					{ name: 'Dispute Task (Write)', value: 'sic_dispute', action: 'Open a task dispute' },
					{
						name: 'Resolve Dispute (Write)',
						value: 'sic_resolve',
						action: 'Resolve a disputed task (arbiter)',
					},
					{
						name: 'Refund Task (Write)',
						value: 'sic_refund',
						action: 'Refund expired task',
					},
					{
						name: 'Cancel Task (Write)',
						value: 'sic_cancel',
						action: 'Cancel unclaimed task',
					},
				],
			},
			{
				displayName: 'Task ID',
				name: 'taskId',
				type: 'string',
				default: '',
				required: true,
				placeholder: '1',
				description: 'Positive integer task id (first task is 1).',
				displayOptions: {
					show: {
						operation: [
							'sic_read_task',
							'sic_preview_resolve',
							'sic_assign_worker',
							'sic_claim',
							'sic_submit',
							'sic_accept',
							'sic_finalize',
							'sic_dispute',
							'sic_resolve',
							'sic_refund',
							'sic_cancel',
						],
					},
				},
			},
			{
				displayName: 'Amount (USDC Decimal)',
				name: 'amountUsdc',
				type: 'string',
				default: '',
				placeholder: '1.5',
				description: 'Decimal USDC amount (e.g. "1" or "1.5"). Do not also set Amount (Base Units).',
				displayOptions: {
					show: {
						operation: ['sic_quote', 'sic_post_task'],
					},
				},
			},
			{
				displayName: 'Amount (Base Units)',
				name: 'amount',
				type: 'string',
				default: '',
				placeholder: '1500000',
				description: 'Positive integer in 6-decimal USDC base units (1 USDC = 1000000). Do not also set Amount (USDC Decimal).',
				displayOptions: {
					show: {
						operation: ['sic_quote', 'sic_post_task'],
					},
				},
			},
			{
				displayName: 'Deadline (Seconds From Now)',
				name: 'inSeconds',
				type: 'string',
				default: '86400',
				placeholder: '86400',
				description: 'Positive integer seconds from now. Do not also set Deadline (Unix Seconds).',
				displayOptions: {
					show: {
						operation: ['sic_post_task'],
					},
				},
			},
			{
				displayName: 'Deadline (Unix Seconds)',
				name: 'deadline',
				type: 'string',
				default: '',
				placeholder: '1799000000',
				description: 'Future unix timestamp in seconds. Do not also set Deadline (Seconds From Now).',
				displayOptions: {
					show: {
						operation: ['sic_post_task'],
					},
				},
			},
			{
				displayName: 'Task Spec',
				name: 'spec',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				required: true,
				description: 'Task specification text or 0x bytes32 hash.',
				displayOptions: {
					show: {
						operation: ['sic_post_task'],
					},
				},
			},
			{
				displayName: 'Worker Address',
				name: 'worker',
				type: 'string',
				default: '',
				placeholder: '0x...',
				description: 'Optional for Post Task (triggers atomic postAndAssign). Required for Assign Worker.',
				displayOptions: {
					show: {
						operation: ['sic_post_task', 'sic_assign_worker'],
					},
				},
			},
			{
				displayName: 'Result',
				name: 'result',
				type: 'string',
				typeOptions: { rows: 3 },
				default: '',
				required: true,
				description: 'Work submission text or 0x bytes32 hash.',
				displayOptions: {
					show: {
						operation: ['sic_submit'],
					},
				},
			},
			{
				displayName: 'Dispute Reason',
				name: 'reason',
				type: 'string',
				typeOptions: { rows: 2 },
				default: '',
				required: true,
				description: 'Dispute reason text or 0x bytes32 hash.',
				displayOptions: {
					show: {
						operation: ['sic_dispute'],
					},
				},
			},
			{
				displayName: 'Worker Share (bps, Preview)',
				name: 'workerBps',
				type: 'string',
				default: '5000',
				description: 'Integer 0 to 10000 (5000 = 50% gross share to worker). Passed as string workerBps to sic_preview_resolve.',
				displayOptions: {
					show: {
						operation: ['sic_preview_resolve'],
					},
				},
			},
			{
				displayName: 'Worker Share (bps, Resolve)',
				name: 'workerShareBps',
				type: 'number',
				typeOptions: { minValue: 0, maxValue: 10000 },
				default: 5000,
				description: 'Integer 0 to 10000 (5000 = 50% gross share to worker). Passed as integer workerShareBps to sic_resolve.',
				displayOptions: {
					show: {
						operation: ['sic_resolve'],
					},
				},
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const credentials = await this.getCredentials('sicEscrowApi');
		const config = toConnectionConfig(credentials);
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = String(this.getNodeParameter('operation', i));
				const params = buildParamsFromNode(this, operation, i);
				const result = await executeSicOperation(config, operation, params);
				returnData.push({
					json: result as unknown as IDataObject,
					pairedItem: { item: i },
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw new Error(`SIC Escrow node failed on item ${i}: ${message}`);
			}
		}

		return [returnData];
	}
}
