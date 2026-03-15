import type { AgentEvent, AgentMessage, AgentState, AgentTool, ThinkingLevel } from "@mariozechner/pi-agent-core";
import type { ImageContent, Model, TextContent } from "@mariozechner/pi-ai";
import { getAppStorage } from "@mariozechner/pi-web-ui";

type SerializedTool = {
	name: string;
	label?: string;
	description?: string;
	parameters?: any;
};

type SerializedState = Omit<AgentState, "tools" | "pendingToolCalls"> & {
	tools: SerializedTool[];
	pendingToolCalls: string[];
};

type ServerEvent =
	| { type: "state"; state: SerializedState }
	| { type: "agent_event"; event: AgentEvent; state: SerializedState }
	| { type: "tool_request"; request: { toolCallId: string; toolName: string; args: any } };

type UserMessageWithAttachments = {
	role: "user-with-attachments";
	content: string | (TextContent | ImageContent)[];
	timestamp: number;
	attachments?: Array<{
		type: "image" | "document";
		fileName: string;
		mimeType: string;
		content: string;
		extractedText?: string;
	}>;
};

function isUserMessageWithAttachments(message: AgentMessage): message is UserMessageWithAttachments {
	return (message as UserMessageWithAttachments).role === "user-with-attachments";
}

function convertAttachments(attachments: UserMessageWithAttachments["attachments"]): (TextContent | ImageContent)[] {
	const content: (TextContent | ImageContent)[] = [];
	for (const attachment of attachments ?? []) {
		if (attachment.type === "image") {
			content.push({
				type: "image",
				data: attachment.content,
				mimeType: attachment.mimeType,
			});
		} else if (attachment.type === "document" && attachment.extractedText) {
			content.push({
				type: "text",
				text: `\n\n[Document: ${attachment.fileName}]\n${attachment.extractedText}`,
			});
		}
	}
	return content;
}

function toContentBlocks(message: UserMessageWithAttachments): (TextContent | ImageContent)[] {
	const blocks: (TextContent | ImageContent)[] = [];

	if (typeof message.content === "string") {
		if (message.content.trim()) {
			blocks.push({ type: "text", text: message.content });
		}
	} else {
		blocks.push(...message.content);
	}

	blocks.push(...convertAttachments(message.attachments));
	return blocks;
}

function toTool(tool: SerializedTool): AgentTool<any> {
	return {
		name: tool.name,
		label: tool.label ?? tool.name,
		description: tool.description ?? "",
		parameters: tool.parameters ?? {},
		execute: async () => ({
			content: [],
			details: undefined,
		}),
	};
}

function deserializeState(state: SerializedState): AgentState {
	return {
		...state,
		tools: state.tools.map(toTool),
		pendingToolCalls: new Set(state.pendingToolCalls),
	};
}

function serializeModel(model: Model<any> | undefined) {
	if (!model) return undefined;
	return { provider: model.provider, id: model.id };
}

export class RemoteAgent {
	private _state: AgentState;
	private listeners = new Set<(event: AgentEvent) => void>();
	private uiTools: AgentTool<any>[] = [];
	private eventSource?: EventSource;

	constructor(private baseUrl: string = "/api") {
		this._state = {
			systemPrompt: "",
			model: undefined as unknown as Model<any>,
			thinkingLevel: "off",
			tools: [],
			messages: [],
			isStreaming: false,
			streamMessage: null,
			pendingToolCalls: new Set<string>(),
		};
	}

	get state(): AgentState {
		if (!this.uiTools.length) return this._state;
		const merged = new Map<string, AgentTool<any>>();
		for (const tool of this._state.tools) {
			merged.set(tool.name, tool);
		}
		for (const tool of this.uiTools) {
			merged.set(tool.name, tool);
		}
		return { ...this._state, tools: Array.from(merged.values()) };
	}

	private setState(state: SerializedState) {
		this._state = deserializeState(state);
	}

	private emit(event: AgentEvent) {
		for (const listener of this.listeners) {
			listener(event);
		}
	}

	async connect() {
		const state = await this.fetchState();
		this.setState(state);
		this.connectEvents();
	}

	async restoreSession(state: Partial<AgentState>) {
		await fetch(`${this.baseUrl}/session/restore`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				model: serializeModel(state.model as Model<any> | undefined),
				thinkingLevel: state.thinkingLevel,
				messages: state.messages,
			}),
		});
		const refreshed = await this.fetchState();
		this.setState(refreshed);
	}

	subscribe(fn: (event: AgentEvent) => void) {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	setTools(tools: AgentTool<any>[]) {
		this.uiTools = tools;
	}

	async prompt(input: AgentMessage | AgentMessage[] | string, images?: ImageContent[]) {
		if (Array.isArray(input)) {
			throw new Error("RemoteAgent.prompt does not support batch prompts.");
		}

		let content: string | (TextContent | ImageContent)[] | undefined;
		let text: string | undefined;

		if (typeof input === "string") {
			text = input;
		} else if (isUserMessageWithAttachments(input)) {
			content = toContentBlocks(input);
		} else if (input.role === "user") {
			content = input.content as any;
		} else {
			throw new Error("RemoteAgent.prompt only supports user messages.");
		}

		const provider = this.state.model?.provider;
		const apiKey = provider ? await getAppStorage().providerKeys.get(provider) : undefined;

		await fetch(`${this.baseUrl}/prompt`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text,
				content,
				images,
				apiKey,
				provider,
			}),
		});
	}

	async steer(message: AgentMessage) {
		if (message.role === "system-notification") {
			this._state.messages = [...this._state.messages, message];
			this.emit({
				type: "message_end",
				message,
			} as AgentEvent);
			return;
		}

		if (isUserMessageWithAttachments(message)) {
			await this.sendQueuedMessage("steer", toContentBlocks(message));
			return;
		}

		if (message.role === "user") {
			await this.sendQueuedMessage("steer", message.content as any);
			return;
		}
	}

	async followUp(message: AgentMessage) {
		if (isUserMessageWithAttachments(message)) {
			await this.sendQueuedMessage("followUp", toContentBlocks(message));
			return;
		}

		if (message.role === "user") {
			await this.sendQueuedMessage("followUp", message.content as any);
			return;
		}
	}

	private async sendQueuedMessage(mode: "steer" | "followUp", content: string | (TextContent | ImageContent)[]) {
		const provider = this.state.model?.provider;
		const apiKey = provider ? await getAppStorage().providerKeys.get(provider) : undefined;

		await fetch(`${this.baseUrl}/prompt`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				content,
				streamingBehavior: mode,
				apiKey,
				provider,
			}),
		});
	}

	async setModel(model: Model<any>) {
		await fetch(`${this.baseUrl}/model`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(serializeModel(model)),
		});
	}

	setThinkingLevel(level: ThinkingLevel) {
		fetch(`${this.baseUrl}/thinking`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ level }),
		});
	}

	async abort() {
		await fetch(`${this.baseUrl}/abort`, { method: "POST" });
	}

	private async fetchState(): Promise<SerializedState> {
		const response = await fetch(`${this.baseUrl}/state`);
		if (!response.ok) {
			throw new Error(`Failed to fetch agent state: ${response.status}`);
		}
		const data = (await response.json()) as { state: SerializedState };
		return data.state;
	}

	private connectEvents() {
		if (this.eventSource) {
			this.eventSource.close();
		}

		this.eventSource = new EventSource(`${this.baseUrl}/events`);
		this.eventSource.onmessage = (event) => {
			const payload = JSON.parse(event.data) as ServerEvent;
			if (payload.type === "state") {
				this.setState(payload.state);
				return;
			}
			if (payload.type === "agent_event") {
				this.setState(payload.state);
				this.emit(payload.event);
				return;
			}
			if (payload.type === "tool_request") {
				void this.handleToolRequest(payload.request.toolCallId, payload.request.toolName, payload.request.args);
			}
		};
	}

	private async handleToolRequest(toolCallId: string, toolName: string, args: any) {
		const tool = this.uiTools.find((t) => t.name === toolName);
		if (!tool) {
			await fetch(`${this.baseUrl}/tool/result`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					toolCallId,
					toolName,
					isError: true,
					errorMessage: `No client tool registered for ${toolName}`,
				}),
			});
			return;
		}

		try {
			const result = await tool.execute(toolCallId, args, undefined);
			await fetch(`${this.baseUrl}/tool/result`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					toolCallId,
					toolName,
					result,
					isError: false,
				}),
			});
		} catch (error) {
			await fetch(`${this.baseUrl}/tool/result`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					toolCallId,
					toolName,
					isError: true,
					errorMessage: error instanceof Error ? error.message : String(error),
				}),
			});
		}
	}
}
