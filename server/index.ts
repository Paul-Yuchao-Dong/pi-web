import {
	AuthStorage,
	createAgentSession,
	createCodingTools,
	DefaultResourceLoader,
	ModelRegistry,
	SessionManager,
	SettingsManager,
	type AgentSession,
} from "@mariozechner/pi-coding-agent";
import { join } from "path";
import type { ServerWebSocket } from "bun";
import type { ClientToServerMessage, ServerToClientMessage, SessionStatePayload } from "../shared/protocol.ts";
import { createArtifactsTool } from "./tools/artifacts-tool.ts";

type WsData = {
	id: string;
};

const port = Number.parseInt(process.env.PI_WEB_PORT ?? "3001", 10);
const clients = new Set<ServerWebSocket<WsData>>();

let session: AgentSession | null = null;
let sessionUnsubscribe: (() => void) | null = null;
const artifactsHandle = createArtifactsTool();

const broadcast = (message: ServerToClientMessage) => {
	const payload = JSON.stringify(message);
	for (const client of clients) {
		if (client.readyState === WebSocket.OPEN) {
			client.send(payload);
		}
	}
};

const buildSessionState = (current: AgentSession): SessionStatePayload => {
	const state = current.agent.state;
	return {
		model: state.model ?? null,
		thinkingLevel: state.thinkingLevel,
		messages: state.messages,
		isStreaming: state.isStreaming,
		pendingToolCalls: Array.from(state.pendingToolCalls ?? []),
	};
};

const sendSessionState = async (ws: ServerWebSocket<WsData>) => {
	const current = await ensureSession();
	ws.send(JSON.stringify({ type: "session_state", state: buildSessionState(current) } satisfies ServerToClientMessage));
};

const ensureSession = async () => {
	if (session) return session;

	const cwd = process.cwd();
	const agentDir = join(cwd, ".pi", "agent");
	const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
	const modelRegistry = new ModelRegistry(authStorage, join(agentDir, "models.json"));
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const sessionManager = SessionManager.create(cwd);
	const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
	await resourceLoader.reload();

	const { session: created } = await createAgentSession({
		cwd,
		settingsManager,
		sessionManager,
		authStorage,
		modelRegistry,
		resourceLoader,
		tools: createCodingTools(cwd),
		customTools: [artifactsHandle.tool],
	});

	session = created;
	sessionUnsubscribe?.();
	sessionUnsubscribe = session.subscribe((event) => {
		broadcast({ type: "agent_event", event });
	});

	return session;
};

const handleCommand = async (ws: ServerWebSocket<WsData>, message: ClientToServerMessage) => {
	const current = await ensureSession();

	switch (message.type) {
		case "hello":
			await sendSessionState(ws);
			return;
		case "prompt":
			if (!message.message?.trim()) return;
			if (current.agent.state.isStreaming) {
				ws.send(JSON.stringify({ type: "error", message: "Agent is busy. Please wait." } satisfies ServerToClientMessage));
				return;
			}
			current.prompt(message.message).catch((error: unknown) => {
				const details = error instanceof Error ? error.message : String(error);
				ws.send(JSON.stringify({ type: "error", message: details } satisfies ServerToClientMessage));
			});
			return;
		case "abort":
			await current.abort();
			return;
		case "new_session": {
			const success = await current.newSession();
			if (!success) {
				ws.send(JSON.stringify({ type: "error", message: "New session was cancelled." } satisfies ServerToClientMessage));
				return;
			}
			artifactsHandle.reset();
			broadcast({ type: "session_state", state: buildSessionState(current) });
			return;
		}
	}
};

const decodeMessage = (data: string | ArrayBuffer | Uint8Array) => {
	if (typeof data === "string") return data;
	if (data instanceof ArrayBuffer) {
		return new TextDecoder().decode(data);
	}
	return new TextDecoder().decode(data);
};

await ensureSession();

Bun.serve<WsData>({
	port,
	fetch(req, server) {
		const url = new URL(req.url);
		if (url.pathname === "/ws" && server.upgrade(req, { data: { id: crypto.randomUUID() } })) {
			return;
		}
		return new Response("Pi Web backend running.");
	},
	websocket: {
		open(ws) {
			clients.add(ws);
			void sendSessionState(ws);
		},
		message(ws, data) {
			try {
				const decoded = decodeMessage(data);
				const parsed = JSON.parse(decoded) as ClientToServerMessage;
				void handleCommand(ws, parsed);
			} catch (error) {
				const details = error instanceof Error ? error.message : String(error);
				ws.send(JSON.stringify({ type: "error", message: `Invalid message: ${details}` } satisfies ServerToClientMessage));
			}
		},
		close(ws) {
			clients.delete(ws);
		},
	},
});

console.log(`Pi Web backend listening on ws://localhost:${port}/ws`);
