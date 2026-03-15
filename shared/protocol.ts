import type { AgentEvent, AgentMessage, ThinkingLevel } from "@mariozechner/pi-agent-core";
import type { Model } from "@mariozechner/pi-ai";

export type ClientToServerMessage =
	| { type: "hello" }
	| { type: "prompt"; message: string }
	| { type: "abort" }
	| { type: "new_session" };

export type SessionStatePayload = {
	model: Model<any> | null;
	thinkingLevel: ThinkingLevel;
	messages: AgentMessage[];
	isStreaming: boolean;
	pendingToolCalls: string[];
};

export type ServerEventPayload = AgentEvent | { type: string; [key: string]: unknown };

export type ServerToClientMessage =
	| { type: "session_state"; state: SessionStatePayload }
	| { type: "agent_event"; event: ServerEventPayload }
	| { type: "error"; message: string };
