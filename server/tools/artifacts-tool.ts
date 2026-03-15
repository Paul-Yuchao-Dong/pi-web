import { StringEnum } from "@mariozechner/pi-ai";
import { type Static, Type } from "@sinclair/typebox";
import type { ToolDefinition } from "@mariozechner/pi-coding-agent";

export type ArtifactsToolHandle = {
	tool: ToolDefinition;
	reset: () => void;
};

type ArtifactRecord = {
	filename: string;
	content: string;
	createdAt: Date;
	updatedAt: Date;
};

const artifactsParamsSchema = Type.Object({
	command: StringEnum(["create", "update", "rewrite", "get", "delete", "logs"], {
		description: "The operation to perform",
	}),
	filename: Type.String({ description: "Filename including extension (e.g., 'index.html', 'script.js')" }),
	content: Type.Optional(Type.String({ description: "File content" })),
	old_str: Type.Optional(Type.String({ description: "String to replace (for update command)" })),
	new_str: Type.Optional(Type.String({ description: "Replacement string (for update command)" })),
});

type ArtifactsParams = Static<typeof artifactsParamsSchema>;

export function createArtifactsTool(): ArtifactsToolHandle {
	const artifacts = new Map<string, ArtifactRecord>();

	const getAvailableFiles = () => Array.from(artifacts.keys());

	const createArtifact = (params: ArtifactsParams) => {
		if (!params.filename || !params.content) {
			return "Error: create command requires filename and content";
		}
		if (artifacts.has(params.filename)) {
			return `Error: File ${params.filename} already exists`;
		}
		artifacts.set(params.filename, {
			filename: params.filename,
			content: params.content,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
		return `Created file ${params.filename}`;
	};

	const updateArtifact = (params: ArtifactsParams) => {
		const artifact = artifacts.get(params.filename);
		if (!artifact) {
			const files = getAvailableFiles();
			if (files.length === 0) return `Error: File ${params.filename} not found. No files have been created yet.`;
			return `Error: File ${params.filename} not found. Available files: ${files.join(", ")}`;
		}
		if (!params.old_str || params.new_str === undefined) {
			return "Error: update command requires old_str and new_str";
		}
		if (!artifact.content.includes(params.old_str)) {
			return `Error: String not found in file. Here is the full content:\n\n${artifact.content}`;
		}
		artifact.content = artifact.content.replace(params.old_str, params.new_str);
		artifact.updatedAt = new Date();
		return `Updated file ${params.filename}`;
	};

	const rewriteArtifact = (params: ArtifactsParams) => {
		const artifact = artifacts.get(params.filename);
		if (!artifact) {
			const files = getAvailableFiles();
			if (files.length === 0) return `Error: File ${params.filename} not found. No files have been created yet.`;
			return `Error: File ${params.filename} not found. Available files: ${files.join(", ")}`;
		}
		if (!params.content) {
			return "Error: rewrite command requires content";
		}
		artifact.content = params.content;
		artifact.updatedAt = new Date();
		return "";
	};

	const getArtifact = (params: ArtifactsParams) => {
		const artifact = artifacts.get(params.filename);
		if (!artifact) {
			const files = getAvailableFiles();
			if (files.length === 0) return `Error: File ${params.filename} not found. No files have been created yet.`;
			return `Error: File ${params.filename} not found. Available files: ${files.join(", ")}`;
		}
		return artifact.content;
	};

	const deleteArtifact = (params: ArtifactsParams) => {
		const artifact = artifacts.get(params.filename);
		if (!artifact) {
			const files = getAvailableFiles();
			if (files.length === 0) return `Error: File ${params.filename} not found. No files have been created yet.`;
			return `Error: File ${params.filename} not found. Available files: ${files.join(", ")}`;
		}
		artifacts.delete(params.filename);
		return `Deleted file ${params.filename}`;
	};

	const getLogs = (params: ArtifactsParams) => {
		const artifact = artifacts.get(params.filename);
		if (!artifact) {
			const files = getAvailableFiles();
			if (files.length === 0) return `Error: File ${params.filename} not found. No files have been created yet.`;
			return `Error: File ${params.filename} not found. Available files: ${files.join(", ")}`;
		}
		return "Logs are not available in server mode.";
	};

	const executeCommand = (params: ArtifactsParams) => {
		switch (params.command) {
			case "create":
				return createArtifact(params);
			case "update":
				return updateArtifact(params);
			case "rewrite":
				return rewriteArtifact(params);
			case "get":
				return getArtifact(params);
			case "delete":
				return deleteArtifact(params);
			case "logs":
				return getLogs(params);
			default:
				return `Error: Unknown command ${(params as { command?: string }).command ?? "unknown"}`;
		}
	};

	const tool: ToolDefinition = {
		name: "artifacts",
		label: "Artifacts",
		description: "Create, update, or delete in-memory artifacts for UI rendering.",
		parameters: artifactsParamsSchema,
		execute: async (_toolCallId, params) => {
			const output = executeCommand(params as ArtifactsParams);
			return {
				content: [{ type: "text", text: output }],
				details: {},
			};
		},
	};

	return {
		tool,
		reset: () => {
			artifacts.clear();
		},
	};
}
