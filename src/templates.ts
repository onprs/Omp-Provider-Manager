// 常用 Provider 预设模板、合法枚举值与模型元数据默认推断

import type { ModelEntry, ProbeModel, ProviderTemplate, ThinkingMode } from "./types.ts";

export const SUPPORTED_CHAT_APIS: readonly string[] = [
	"openai-completions",
	"openai-responses",
	"openai-codex-responses",
	"azure-openai-responses",
	"anthropic-messages",
	"google-generative-ai",
	"google-vertex",
	"bedrock-converse-stream",
];

export const SUPPORTED_DISCOVERY_TYPES: readonly string[] = [
	"openai-models-list",
	"openrouter",
	"litellm",
	"ollama",
	"lm-studio",
	"llama.cpp",
	"proxy",
];

export const SUPPORTED_THINKING_MODES: readonly ThinkingMode[] = [
	"effort",
	"budget",
	"google-level",
	"anthropic-adaptive",
	"anthropic-budget-effort",
];

export const COMMON_MODEL_ROLES: readonly string[] = [
	"default",
	"smol",
	"slow",
	"plan",
	"commit",
	"compact",
	"vision",
];

export const COMMON_COMPAT_BOOLEANS: readonly {
	key: string;
	label: string;
	defaultHint: string;
}[] = [
	{
		key: "supportsDeveloperRole",
		label: "supportsDeveloperRole",
		defaultHint: "Send developer role instead of system",
	},
	{
		key: "supportsStore",
		label: "supportsStore",
		defaultHint: "Allow store parameter on OpenAI endpoints",
	},
	{
		key: "supportsUsageInStreaming",
		label: "supportsUsageInStreaming",
		defaultHint: "Request stream_options.include_usage",
	},
	{
		key: "supportsReasoningEffort",
		label: "supportsReasoningEffort",
		defaultHint: "Send reasoning_effort parameter",
	},
	{
		key: "supportsToolChoice",
		label: "supportsToolChoice",
		defaultHint: "Allow tool_choice parameter",
	},
	{
		key: "supportsStrictMode",
		label: "supportsStrictMode",
		defaultHint: "Enable strict JSON schema for tool definitions",
	},
];

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
	{
		id: "openai-compatible",
		label: "OpenAI Compatible (Chat Completions)",
		description: "Standard /v1/chat/completions relays, vLLM, OneAPI, NewAPI",
		defaultName: "my-openai",
		defaultBaseUrl: "https://api.example.com/v1",
		api: "openai-completions",
		auth: "apiKey",
		authHeader: true,
		discovery: { type: "openai-models-list" },
		defaultIcon: "provider:openai",
	},
	{
		id: "openai-responses",
		label: "OpenAI Responses API",
		description: "Endpoints supporting /v1/responses (Codex / reasoning relays)",
		defaultName: "my-responses",
		defaultBaseUrl: "https://api.example.com/v1",
		api: "openai-responses",
		auth: "apiKey",
		authHeader: true,
		discovery: { type: "openai-models-list" },
		defaultIcon: "provider:openai",
	},
	{
		id: "anthropic-compatible",
		label: "Anthropic Compatible (Messages API)",
		description: "Claude-compatible /v1/messages endpoints",
		defaultName: "my-anthropic",
		defaultBaseUrl: "https://api.anthropic.com",
		api: "anthropic-messages",
		auth: "apiKey",
		authHeader: false,
		defaultIcon: "provider:anthropic",
	},
	{
		id: "google-gemini",
		label: "Google Gemini Compatible",
		description: "Gemini generative AI endpoints",
		defaultName: "my-gemini",
		defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
		api: "google-generative-ai",
		auth: "apiKey",
		authHeader: false,
		defaultIcon: "provider:gemini",
	},
	{
		id: "deepseek",
		label: "DeepSeek",
		description: "Official DeepSeek API",
		defaultName: "deepseek-custom",
		defaultBaseUrl: "https://api.deepseek.com",
		api: "openai-completions",
		auth: "apiKey",
		authHeader: true,
		discovery: { type: "openai-models-list" },
		defaultIcon: "provider:deepseek",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		description: "OpenRouter gateway with multi-model discovery",
		defaultName: "openrouter-custom",
		defaultBaseUrl: "https://openrouter.ai/api/v1",
		api: "openai-completions",
		auth: "apiKey",
		authHeader: true,
		discovery: { type: "openrouter" },
		defaultIcon: "provider:openrouter",
	},
	{
		id: "ollama",
		label: "Ollama (Local)",
		description: "Local Ollama server without API key",
		defaultName: "ollama-local",
		defaultBaseUrl: "http://localhost:11434/v1",
		api: "openai-completions",
		auth: "none",
		type: "ollama",
		discovery: { type: "ollama" },
		defaultIcon: "provider:ollama",
	},
	{
		id: "lm-studio",
		label: "LM Studio (Local)",
		description: "Local LM Studio server without API key",
		defaultName: "lm-studio-local",
		defaultBaseUrl: "http://localhost:1234/v1",
		api: "openai-completions",
		auth: "none",
		type: "lm-studio",
		discovery: { type: "lm-studio" },
		defaultIcon: "provider:lm-studio",
	},
	{
		id: "custom",
		label: "Custom (Blank)",
		description: "Configure protocol, URL, and authentication manually",
		defaultName: "custom-provider",
		defaultBaseUrl: "https://api.example.com/v1",
		api: "openai-completions",
		auth: "apiKey",
		authHeader: true,
	},
];

// 仅写入远端明确返回的元数据；未返回字段留空，交由 omp 从内置模型目录自动继承准确能力与思考档位
export function buildModelEntryFromProbe(probeModel: ProbeModel): ModelEntry {
	const entry: ModelEntry = {
		id: probeModel.id,
	};

	if (probeModel.name && probeModel.name !== probeModel.id) {
		entry.name = probeModel.name;
	}
	if (probeModel.input && probeModel.input.length > 0) {
		entry.input = [...probeModel.input];
	}
	if (probeModel.contextWindow !== undefined) {
		entry.contextWindow = probeModel.contextWindow;
	}
	if (probeModel.maxTokens !== undefined) {
		entry.maxTokens = probeModel.maxTokens;
	}
	if (probeModel.reasoning !== undefined) {
		entry.reasoning = probeModel.reasoning;
	}
	if (probeModel.cost) {
		entry.cost = { ...probeModel.cost };
	}

	return entry;
}
