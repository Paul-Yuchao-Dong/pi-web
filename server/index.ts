import type {
	LoadExtensionsResult,
	PathMetadata,
	PromptTemplate,
	ResourceDiagnostic,
	ResourceLoader,
	Skill,
	Theme,
	ToolDefinition,
} from "@mariozechner/pi-coding-agent";
import type { AgentEvent, AgentState, AgentTool } from "@mariozechner/pi-agent-core";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Type } from "@sinclair/typebox";

const PORT = Number(process.env.PI_AGENT_PORT ?? 8787);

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

const clients = new Set<ReadableStreamDefaultController<string>>();
const pendingToolCalls = new Map<
	string,
	{
		resolve: (result: { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; details?: any }) => void;
		reject: (error: Error) => void;
	}
>();

const projectDir = process.cwd();
const agentDir = join(projectDir, ".pi", "agent");

process.env.PI_CODING_AGENT_DIR = agentDir;

const sdkUrl = pathToFileURL(
	join(projectDir, "node_modules", "@mariozechner", "pi-coding-agent", "dist", "core", "sdk.js"),
).href;
const extensionsUrl = pathToFileURL(
	join(projectDir, "node_modules", "@mariozechner", "pi-coding-agent", "dist", "core", "extensions", "index.js"),
).href;
const skillsUrl = pathToFileURL(
	join(projectDir, "node_modules", "@mariozechner", "pi-coding-agent", "dist", "core", "skills.js"),
).href;
const sessionManagerUrl = pathToFileURL(
	join(projectDir, "node_modules", "@mariozechner", "pi-coding-agent", "dist", "core", "session-manager.js"),
).href;
const settingsManagerUrl = pathToFileURL(
	join(projectDir, "node_modules", "@mariozechner", "pi-coding-agent", "dist", "core", "settings-manager.js"),
).href;

const { createAgentSession } = await import(sdkUrl);
const { createExtensionRuntime } = await import(extensionsUrl);
const { loadSkills } = await import(skillsUrl);
const { SessionManager } = await import(sessionManagerUrl);
const { SettingsManager } = await import(settingsManagerUrl);

const settingsManager = SettingsManager.inMemory();

class MinimalResourceLoader implements ResourceLoader {
	private extensionsResult: LoadExtensionsResult = {
		extensions: [],
		errors: [],
		runtime: createExtensionRuntime(),
	};
	private skills: Skill[] = [];
	private skillDiagnostics: ResourceDiagnostic[] = [];
	private prompts: PromptTemplate[] = [];
	private promptDiagnostics: ResourceDiagnostic[] = [];
	private themes: Theme[] = [];
	private themeDiagnostics: ResourceDiagnostic[] = [];
	private agentsFiles: Array<{ path: string; content: string }> = [];
	private pathMetadata = new Map<string, PathMetadata>();

	getExtensions() {
		return this.extensionsResult;
	}

	getSkills() {
		return { skills: this.skills, diagnostics: this.skillDiagnostics };
	}

	getPrompts() {
		return { prompts: this.prompts, diagnostics: this.promptDiagnostics };
	}

	getThemes() {
		return { themes: this.themes, diagnostics: this.themeDiagnostics };
	}

	getAgentsFiles() {
		return { agentsFiles: this.agentsFiles };
	}

	getSystemPrompt() {
		return undefined;
	}

	getAppendSystemPrompt() {
		return [];
	}

	getPathMetadata() {
		return this.pathMetadata;
	}

	extendResources() {}

	async reload() {
		const skillPaths = [join(projectDir, ".pi", "skills"), join(agentDir, "skills")];
		const result = loadSkills({
			cwd: projectDir,
			agentDir,
			skillPaths,
			includeDefaults: false,
		});
		this.skills = result.skills;
		this.skillDiagnostics = result.diagnostics;
	}
}

const serializeTool = (tool: AgentTool<any>): SerializedTool => {
	const description = typeof tool.description === "function" ? tool.description() : tool.description;
	return {
		name: tool.name,
		label: tool.label ?? tool.name,
		description,
		parameters: tool.parameters,
	};
};

const serializeState = (state: AgentState): SerializedState => ({
	...state,
	tools: state.tools.map(serializeTool),
	pendingToolCalls: Array.from(state.pendingToolCalls),
});

const sendToClients = (payload: unknown) => {
	const message = `data: ${JSON.stringify(payload)}\n\n`;
	for (const client of clients) {
		client.enqueue(message);
	}
};

const broadcast = (event: AgentEvent) => {
	sendToClients({
		type: "agent_event",
		event,
		state: serializeState(session.state),
	});
};

const broadcastToolRequest = (toolCallId: string, toolName: string, args: unknown) => {
	sendToClients({
		type: "tool_request",
		request: { toolCallId, toolName, args },
	});
};

const awaitToolResult = (toolCallId: string, toolName: string, args: unknown) =>
	new Promise<{ content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; details?: any }>(
		(resolve, reject) => {
			if (clients.size === 0) {
				reject(new Error(`No client connected to execute tool "${toolName}".`));
				return;
			}

			const timeoutId = setTimeout(() => {
				pendingToolCalls.delete(toolCallId);
				reject(new Error(`Tool "${toolName}" timed out.`));
			}, 60000);

			pendingToolCalls.set(toolCallId, {
				resolve: (result) => {
					clearTimeout(timeoutId);
					resolve(result);
				},
				reject: (error) => {
					clearTimeout(timeoutId);
					reject(error);
				},
			});
			broadcastToolRequest(toolCallId, toolName, args);
		},
	);

const readJson = async (req: Request) => {
	try {
		return (await req.json()) as Record<string, any>;
	} catch {
		return {};
	}
};

const json = (data: unknown, status = 200) =>
	new Response(JSON.stringify(data), {
		status,
		headers: {
			"Content-Type": "application/json",
		},
	});

const notFound = () => new Response("Not Found", { status: 404 });

const setRuntimeKey = (provider?: string, apiKey?: string) => {
	if (!provider || !apiKey) return;
	session.modelRegistry.authStorage.setRuntimeApiKey(provider, apiKey);
};

const proxyTool = (name: string, label: string, description: string, parameters: any): ToolDefinition => ({
	name,
	label,
	description,
	parameters,
	execute: async (toolCallId, args) => {
		const result = await awaitToolResult(toolCallId, name, args);
		return {
			content: result.content || [],
			details: result.details,
		};
	},
});

const artifactsParamsSchema = Type.Object({
	command: Type.Union([
		Type.Literal("create"),
		Type.Literal("update"),
		Type.Literal("rewrite"),
		Type.Literal("get"),
		Type.Literal("delete"),
		Type.Literal("logs"),
	]),
	filename: Type.String(),
	content: Type.Optional(Type.String()),
	old_str: Type.Optional(Type.String()),
	new_str: Type.Optional(Type.String()),
});

const javascriptReplSchema = Type.Object({
	title: Type.String(),
	code: Type.String(),
});

const proxyArtifactsTool = proxyTool(
	"artifacts",
	"Artifacts",
	"Create, update, and manage user-visible artifacts like HTML, SVG, Markdown, and text files.",
	artifactsParamsSchema,
);

const proxyJavaScriptReplTool = proxyTool(
	"javascript_repl",
	"JavaScript REPL",
	"Execute JavaScript code in a sandboxed browser environment and return its output.",
	javascriptReplSchema,
);

const resourceLoader = new MinimalResourceLoader();
await resourceLoader.reload();

const { session } = await createAgentSession({
	cwd: projectDir,
	agentDir,
	resourceLoader,
	sessionManager: SessionManager.inMemory(),
	settingsManager,
	customTools: [proxyArtifactsTool, proxyJavaScriptReplTool],
});

session.subscribe((event) => {
	if ("type" in event && event.type.startsWith("auto_")) {
		return;
	}
	broadcast(event as AgentEvent);
});

Bun.serve({
	port: PORT,
	fetch: async (req) => {
		const url = new URL(req.url);
		const { pathname } = url;

		if (pathname === "/api/state" && req.method === "GET") {
			return json({ state: serializeState(session.state) });
		}

		if (pathname === "/api/events" && req.method === "GET") {
			const stream = new ReadableStream<string>({
				start(controller) {
					clients.add(controller);
					const payload = {
						type: "state",
						state: serializeState(session.state),
					};
					controller.enqueue(`data: ${JSON.stringify(payload)}\n\n`);
				},
				cancel(controller) {
					clients.delete(controller as ReadableStreamDefaultController<string>);
				},
			});

			return new Response(stream, {
				headers: {
					"Content-Type": "text/event-stream",
					"Cache-Control": "no-cache",
					Connection: "keep-alive",
				},
			});
		}

		if (pathname === "/api/prompt" && req.method === "POST") {
			const body = await readJson(req);
			setRuntimeKey(body.provider, body.apiKey);

			const content = body.content ?? body.text;
			if (content === undefined) {
				return json({ error: "Missing prompt content" }, 400);
			}

			if (body.streamingBehavior) {
				if (Array.isArray(content)) {
					await session.sendUserMessage(content, { deliverAs: body.streamingBehavior });
				} else {
					await session.prompt(String(content), {
						streamingBehavior: body.streamingBehavior,
						images: body.images,
					});
				}
			} else if (Array.isArray(content)) {
				await session.sendUserMessage(content);
			} else {
				await session.prompt(String(content), { images: body.images });
			}

			return json({ ok: true });
		}

		if (pathname === "/api/model" && req.method === "POST") {
			const body = await readJson(req);
			if (!body.provider || !body.id) {
				return json({ error: "Missing provider/id" }, 400);
			}
			const model = session.modelRegistry.find(body.provider, body.id);
			if (!model) {
				return json({ error: "Model not found" }, 404);
			}
			await session.setModel(model);
			return json({ ok: true });
		}

		if (pathname === "/api/thinking" && req.method === "POST") {
			const body = await readJson(req);
			if (!body.level) return json({ error: "Missing level" }, 400);
			session.setThinkingLevel(body.level);
			return json({ ok: true });
		}

		if (pathname === "/api/abort" && req.method === "POST") {
			await session.abort();
			return json({ ok: true });
		}

		if (pathname === "/api/session/restore" && req.method === "POST") {
			const body = await readJson(req);
			if (body.model?.provider && body.model?.id) {
				const model = session.modelRegistry.find(body.model.provider, body.model.id);
				if (model) {
					await session.setModel(model);
				}
			}
			if (body.thinkingLevel) {
				session.setThinkingLevel(body.thinkingLevel);
			}
			if (Array.isArray(body.messages)) {
				session.agent.replaceMessages(body.messages);
			}
			return json({ ok: true });
		}

		if (pathname === "/api/tool/result" && req.method === "POST") {
			const body = await readJson(req);
			const pending = body.toolCallId ? pendingToolCalls.get(body.toolCallId) : undefined;
			if (!pending) {
				return json({ error: "Unknown toolCallId" }, 404);
			}
			pendingToolCalls.delete(body.toolCallId);
			if (body.isError) {
				pending.reject(new Error(body.errorMessage || "Tool execution failed"));
			} else {
				pending.resolve({
					content: Array.isArray(body.result?.content) ? body.result.content : [],
					details: body.result?.details,
				});
			}
			return json({ ok: true });
		}

		return notFound();
	},
});

console.log(`Pi coding-agent server running on http://localhost:${PORT}`);
