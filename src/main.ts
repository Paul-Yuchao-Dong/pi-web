import "@mariozechner/mini-lit/dist/ThemeToggle.js";
import type { Agent } from "@mariozechner/pi-agent-core";
import {
	AppStorage,
	ChatPanel,
	CustomProvidersStore,
	IndexedDBStorageBackend,
	ProviderKeysStore,
	SessionsStore,
	SettingsStore,
	setAppStorage,
} from "@mariozechner/pi-web-ui";
import { html, render } from "lit";
import "./app.css";
import { RemoteAgent, type RemoteAgentStatus } from "./remote-agent.js";

// Create stores
const settings = new SettingsStore();
const providerKeys = new ProviderKeysStore();
const sessions = new SessionsStore();
const customProviders = new CustomProvidersStore();

// Gather configs
const configs = [
	settings.getConfig(),
	SessionsStore.getMetadataConfig(),
	providerKeys.getConfig(),
	customProviders.getConfig(),
	sessions.getConfig(),
];

// Create backend
const backend = new IndexedDBStorageBackend({
	dbName: "pi-web-ui-example",
	version: 2,
	stores: configs,
});

// Wire backend to stores
settings.setBackend(backend);
providerKeys.setBackend(backend);
customProviders.setBackend(backend);
sessions.setBackend(backend);

// Create and set app storage
const storage = new AppStorage(settings, providerKeys, sessions, customProviders, backend);
setAppStorage(storage);

let chatPanel: ChatPanel;
let agent: RemoteAgent;
let agentUnsubscribe: (() => void) | undefined;
let connectionStatus: RemoteAgentStatus = "connecting";
let connectionError = "";

const getBackendUrl = () => import.meta.env.VITE_PI_BACKEND_WS || "ws://localhost:3001/ws";

const connectAgent = async () => {
	if (agentUnsubscribe) {
		agentUnsubscribe();
	}

	agent = new RemoteAgent(getBackendUrl());
	agent.onStatusChange = (status, error) => {
		connectionStatus = status;
		connectionError = error ?? "";
		renderApp();
	};

	try {
		await agent.connect();
	} catch (error) {
		const details = error instanceof Error ? error.message : String(error);
		connectionStatus = "error";
		connectionError = details;
		renderApp();
		return;
	}

	agentUnsubscribe = agent.subscribe(() => {
		renderApp();
	});

	await chatPanel.setAgent(agent as unknown as Agent, {
		onApiKeyRequired: async (provider) => {
			if (!agent.modelAvailable || provider === "unknown") {
				return false;
			}
			return true;
		},
	});

	if (chatPanel.agentInterface) {
		chatPanel.agentInterface.enableAttachments = false;
		chatPanel.agentInterface.enableModelSelector = false;
		chatPanel.agentInterface.enableThinkingSelector = false;
	}
};

// ============================================================================
// RENDER
// ============================================================================
const renderApp = () => {
	const app = document.getElementById("app");
	if (!app) return;

	const statusLabel =
		connectionStatus === "open"
			? "Connected"
			: connectionStatus === "connecting"
				? "Connecting..."
				: "Disconnected";

	const statusClass =
		connectionStatus === "open"
			? "text-emerald-600"
			: connectionStatus === "connecting"
				? "text-muted-foreground"
				: "text-destructive";

	const showModelWarning = agent && !agent.modelAvailable && connectionStatus === "open";

	const appHtml = html`
		<div class="w-full h-screen flex flex-col bg-background text-foreground overflow-hidden">
			<div class="flex items-center justify-between border-b border-border shrink-0">
				<div class="flex items-center gap-3 px-4 py-3">
					<span class="text-base font-semibold text-foreground">Pi Web UI</span>
					<span class="text-xs ${statusClass}">${statusLabel}</span>
				</div>
				<div class="flex items-center gap-2 px-2">
					<theme-toggle></theme-toggle>
				</div>
			</div>

			${connectionError
				? html`
					<div class="px-4 py-2 text-sm bg-destructive/10 text-destructive border-b border-border">
						${connectionError}
					</div>
				`
				: ""}
			${showModelWarning
				? html`
					<div class="px-4 py-2 text-sm bg-amber-500/10 text-amber-700 border-b border-border">
						No model configured on the backend. Add a key in
						<code class="font-mono text-xs">.pi/agent/auth.json</code> or set
						<code class="font-mono text-xs">GEMINI_API_KEY</code>, then restart the server.
					</div>
				`
				: ""}

			${chatPanel}
		</div>
	`;

	render(appHtml, app);
};

// ============================================================================
// INIT
// ============================================================================
async function initApp() {
	const app = document.getElementById("app");
	if (!app) throw new Error("App container not found");

	render(
		html`
			<div class="w-full h-screen flex items-center justify-center bg-background text-foreground">
				<div class="text-muted-foreground">Loading...</div>
			</div>
		`,
		app,
	);

	chatPanel = new ChatPanel();
	await connectAgent();
	renderApp();
}

initApp();
