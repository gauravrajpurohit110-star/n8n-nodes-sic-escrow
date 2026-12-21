declare module 'n8n-workflow' {
	export type IDataObject = Record<string, unknown>;

	export type NodeConnectionType = 'main' | string;

	export interface INodePropertyOptions {
		name: string;
		value: string | number | boolean;
		description?: string;
		action?: string;
	}

	export interface IDisplayOptions {
		show?: Record<string, Array<string | number | boolean>>;
		hide?: Record<string, Array<string | number | boolean>>;
	}

	export interface INodeProperties {
		displayName: string;
		name: string;
		type:
			| 'string'
			| 'number'
			| 'boolean'
			| 'options'
			| 'json'
			| 'notice'
			| 'hidden';
		typeOptions?: {
			password?: boolean;
			rows?: number;
			minValue?: number;
			maxValue?: number;
		};
		default: string | number | boolean | IDataObject;
		required?: boolean;
		noDataExpression?: boolean;
		placeholder?: string;
		description?: string;
		hint?: string;
		options?: INodePropertyOptions[];
		displayOptions?: IDisplayOptions;
	}

	export interface ICredentialType {
		name: string;
		displayName: string;
		documentationUrl?: string;
		properties: INodeProperties[];
	}

	export interface INodeCredentialDescription {
		name: string;
		required?: boolean;
	}

	export interface INodeTypeDescription {
		displayName: string;
		name: string;
		icon?: string;
		group: string[];
		version: number;
		subtitle?: string;
		description: string;
		defaults: { name: string };
		usableAsTool?: boolean;
		inputs: NodeConnectionType[];
		outputs: NodeConnectionType[];
		credentials?: INodeCredentialDescription[];
		properties: INodeProperties[];
	}

	export interface INodeExecutionData {
		json: IDataObject;
		pairedItem?: { item: number };
	}

	export interface IExecuteFunctions {
		getInputData(): INodeExecutionData[];
		getCredentials(type: string): Promise<IDataObject>;
		getNodeParameter(parameterName: string, itemIndex: number, fallbackValue?: unknown): unknown;
		continueOnFail(): boolean;
	}

	export interface INodeType {
		description: INodeTypeDescription;
		execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]>;
	}
}
