import type { AgentEvent, AgentMessage, AgentState, AgentTool, ThinkingLevel } from "@mariozechner/pi-agent-core";
import type { Model } from "@mariozechner/pi-ai";
import type { ClientToServerMessage, ServerEventPayload, ServerToClientMessage, SessionStatePayload } from "../shared/protocol.ts";

export type RemoteAgentStatus = "connecting" | "open" | "closed" | "error";

type AgentListener = (event: AgentEvent) => void;

const missingModel: Model<any> = {
	id: "missing",
	name: "No model configured",
	api: "unknown",
	provider: "unknown",
} as Model<any>;

export class RemoteAgent {
	public state: AgentState;
	public getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;

	private socket: WebSocket | null = null;
	private listeners = new Set<AgentListener>();
	private readyPromise: Promise<void> | null = null;
	private readyResolve: (() => void) | null = null;
	private readyReject: ((reason?: unknown) => void) | null = null;
	private status: RemoteAgentStatus = "connecting";
	private statusError = "";
	private url: string;
	public modelAvailable = false;

	public onStatusChange?: (status: RemoteAgentStatus, error?: string) => void;

	constructor(url: string) {
		this.url = url;
		this.state = {
			systemPrompt: "",
			model: missingModel,
			thinkingLevel: "off",
			tools: [],
			messages: [],
			isStreaming: false,
			streamMessage: null,
			pendingToolCalls: new Set<string>(),
		};
	}

	get connectionStatus() {
		return this.status;
	}

	get connectionError() {
		return this.statusError;
	}

	public async connect(): Promise<void> {
		if (this.readyPromise) {
			return this.readyPromise;
		}

		this.readyPromise = new Promise((resolve, reject) => {
			this.readyResolve = resolve;
			this.readyReject = reject;
		});

		this.setStatus("connecting");
		this.socket = new WebSocket(this.url);

		this.socket.addEventListener("open", () => {
			this.setStatus("open");
			this.send({ type: "hello" });
		});

		this.socket.addEventListener("message", (event) => {
			const data = typeof event.data === "string" ? event.data : "";
			if (!data) return;
			try {
				const message = JSON.parse(data) as ServerToClientMessage;
				this.handleServerMessage(message);
			} catch (error) {
				const details = error instanceof Error ? error.message : String(error);
				this.setStatus("error", `Invalid server message: ${details}`);
			}
		});

		this.socket.addEventListener("close", () => {
			this.setStatus("closed");
		});

		this.socket.addEventListener("error", () => {
			this.setStatus("error", "WebSocket connection error.");
		});

		return this.readyPromise;
	}

	public subscribe(listener: AgentListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	public setTools(tools: AgentTool<any>[]) {
		this.state.tools = [...tools];
	}

	public setModel(_model: Model<any>): void {
		// Server-controlled in minimal mode.
	}

	public setThinkingLevel(_level: ThinkingLevel): void {
		// Server-controlled in minimal mode.
	}

	public async prompt(message: AgentMessage | AgentMessage[] | string): Promise<void> {
		const text = this.extractPromptText(message);
		if (!text) return;
		if (this.state.isStreaming) return;
		if (!this.modelAvailable) {
			return;
		}
		if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
			this.setStatus("error", "Not connected to backend.");
			return;
		}

		const userMessage: AgentMessage = {
			role: "user",
			content: text,
			timestamp: Date.now(),
		};

		this.state.messages = [...this.state.messages, userMessage];
		this.emit({ type: "message_end", message: userMessage });
		this.send({ type: "prompt", message: text });
	}

	public async abort(): Promise<void> {
		this.send({ type: "abort" });
	}

	public async newSession(): Promise<void> {
		this.state.messages = [];
		this.state.pendingToolCalls = new Set<string>();
		this.state.isStreaming = false;
		this.state.streamMessage = null;
		this.emit({ type: "agent_end", messages: this.state.messages });
		this.send({ type: "new_session" });
	}

	private extractPromptText(message: AgentMessage | AgentMessage[] | string): string {
		if (typeof message === "string") return message;
		if (Array.isArray(message)) {
			const first = message[0];
			if (!first) return "";
			return this.extractPromptText(first);
		}
		if (message.role === "user") {
			if (typeof message.content === "string") return message.content;
			const textBlocks = message.content.filter((block: any) => block.type === "text");
			return textBlocks.map((block: any) => block.text || "").join(" ");
		}
		if (message.role === "user-with-attachments") {
			if (typeof message.content === "string") return message.content;
			const textBlocks = message.content.filter((block: any) => block.type === "text");
			return textBlocks.map((block: any) => block.text || "").join(" ");
		}
		return "";
	}

	private handleServerMessage(message: ServerToClientMessage) {
		switch (message.type) {
			case "session_state":
				this.applySessionState(message.state);
				this.readyResolve?.();
				this.readyResolve = null;
				this.readyReject = null;
				return;
			case "agent_event":
				this.applyAgentEvent(message.event);
				return;
			case "error":
				this.setStatus("error", message.message);
				return;
		}
	}

	private applySessionState(state: SessionStatePayload) {
		if (state.model && state.model.provider) {
			this.state.model = state.model;
			this.modelAvailable = true;
		} else {
			this.state.model = missingModel;
			this.modelAvailable = false;
		}
		this.state.thinkingLevel = state.thinkingLevel;
		this.state.messages = [...state.messages];
		this.state.isStreaming = state.isStreaming;
		this.state.pendingToolCalls = new Set(state.pendingToolCalls ?? []);
		this.state.streamMessage = null;
		this.emit({ type: "agent_end", messages: this.state.messages });
	}

	private applyAgentEvent(event: ServerEventPayload) {
		if (!event || typeof event !== "object" || !("type" in event)) return;

		const agentEvent = event as AgentEvent;

		switch (agentEvent.type) {
			case "agent_start":
				this.state.isStreaming = true;
				break;
			case "agent_end":
				this.state.isStreaming = false;
				this.state.streamMessage = null;
				break;
			case "message_start":
				if (agentEvent.message?.role === "assistant") {
					this.state.streamMessage = agentEvent.message;
				}
				break;
			case "message_update":
				this.state.streamMessage = agentEvent.message ?? null;
				break;
			case "message_end":
				if (agentEvent.message?.role === "assistant") {
					this.state.messages = [...this.state.messages, agentEvent.message];
					this.state.streamMessage = null;
				}
				break;
			case "tool_execution_start":
				if (agentEvent.toolCallId) {
					this.state.pendingToolCalls.add(agentEvent.toolCallId);
				}
				break;
			case "tool_execution_end":
				if (agentEvent.toolCallId) {
					this.state.pendingToolCalls.delete(agentEvent.toolCallId);
				}
				break;
			case "turn_end":
				if (agentEvent.toolResults?.length) {
					this.state.messages = [...this.state.messages, ...agentEvent.toolResults];
				}
				break;
			case "turn_start":
				break;
			default:
				return;
		}

		this.emit(agentEvent);
	}

	private send(message: ClientToServerMessage) {
		if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
		this.socket.send(JSON.stringify(message));
	}

	private emit(event: AgentEvent) {
		for (const listener of this.listeners) {
			listener(event);
		}
	}

	private setStatus(status: RemoteAgentStatus, error?: string) {
		this.status = status;
		this.statusError = error ?? "";
		this.onStatusChange?.(status, error);
		if ((status === "error" || status === "closed") && this.readyReject) {
			this.readyReject(error ?? "Connection closed.");
			this.readyResolve = null;
			this.readyReject = null;
		}
	}
}
