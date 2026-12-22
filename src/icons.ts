// Tern Provider 图标列表、格式识别与基于名称/URL/协议/模型的智能品牌推断

import * as path from "node:path";
import type { ProviderConfig } from "./types.ts";

// 与 oh-my-pi / Tern 内置 provider-<id> 图标集保持一致
export const TERN_PROVIDER_LOGOS: readonly string[] = [
	"openai",
	"openai-codex",
	"anthropic",
	"google",
	"gemini",
	"google-vertex",
	"google-antigravity",
	"xai",
	"meta",
	"mistral",
	"deepseek",
	"moonshot",
	"kimi-code",
	"zai",
	"zhipu-coding-plan",
	"minimax",
	"minimax-code",
	"qwen-portal",
	"alibaba-coding-plan",
	"qianfan",
	"stepfun",
	"xiaomi",
	"yandex",
	"gigachat",
	"sakana",
	"sarvam",
	"cohere",
	"perplexity",
	"poolside",
	"inception",
	"liquid",
	"nace",
	"typesafe",
	"nvidia",
	"amazon-bedrock",
	"azure",
	"snowflake",
	"apple-intelligence",
	"github-copilot",
	"gitlab-duo",
	"cursor",
	"devin",
	"kiro",
	"cline-pass",
	"commandcode",
	"charm-hyper",
	"kilo",
	"opencode",
	"opencode-zen",
	"stencil",
	"openrouter",
	"vercel-ai-gateway",
	"cloudflare-ai-gateway",
	"huggingface",
	"groq",
	"cerebras",
	"sambanova",
	"fireworks",
	"together",
	"deepinfra",
	"baseten",
	"friendli",
	"novita",
	"nanogpt",
	"siliconflow",
	"synthetic",
	"venice",
	"coreweave",
	"modal",
	"modular",
	"verda",
	"arkanecloud",
	"helmcode",
	"coralbricks",
	"chutes",
	"singularityapi-dev",
	"abliteration",
	"refuseless",
	"yolo-auto",
	"scaleway",
	"ovhai",
	"gmi-cloud",
	"aimlapi",
	"aiand",
	"zenmux",
	"umans",
	"wafer-serverless",
	"litellm",
	"bifrost",
	"otari",
	"ollama",
	"lm-studio",
	"llama-cpp",
	"vllm",
	"exa",
	"tavily",
	"kagi",
	"parallel",
];

// Tern 内置通用图标名（与 oh-my-pi ProviderIconSheet 保持一致）
export const TERN_GENERIC_ICONS: readonly string[] = [
	"cpu",
	"brain",
	"sparkle",
	"bolt",
	"flame",
	"star",
	"diamond",
	"sun",
	"moon",
	"globe",
	"server",
	"database",
	"cube",
	"box",
	"code",
	"terminal",
	"rocket",
	"shield",
	"key-round",
	"wrench",
	"gauge",
	"compass",
	"eye",
	"bug",
];

// 常用品牌 Logo 置顶列表（方便快速挑选）
export const POPULAR_PROVIDER_LOGOS: readonly string[] = [
	"openai",
	"openai-codex",
	"anthropic",
	"gemini",
	"google",
	"deepseek",
	"openrouter",
	"ollama",
	"lm-studio",
	"llama-cpp",
	"vllm",
	"opencode",
	"commandcode",
	"zai",
	"moonshot",
	"kimi-code",
	"qwen-portal",
	"minimax",
	"xai",
	"mistral",
	"groq",
	"together",
	"fireworks",
	"huggingface",
	"nvidia",
	"azure",
	"amazon-bedrock",
	"google-vertex",
	"litellm",
	"siliconflow",
	"github-copilot",
	"cursor",
];

const LOGO_SET = new Set<string>(TERN_PROVIDER_LOGOS);
const GENERIC_ICON_SET = new Set<string>(TERN_GENERIC_ICONS);

const IMAGE_EXTENSIONS = new Set<string>([
	".png",
	".jpg",
	".jpeg",
	".gif",
	".webp",
	".bmp",
	".ico",
	".tif",
	".tiff",
	".avif",
	".heic",
]);

export function normalizeLogoId(raw: string): string {
	return raw.replace(/[^a-z0-9-]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase();
}

export function hasBuiltInTernLogo(providerName: string): boolean {
	return LOGO_SET.has(normalizeLogoId(providerName));
}

export function isImageIconPath(value: string): boolean {
	const ext = path.extname(value.trim()).toLowerCase();
	return IMAGE_EXTENSIONS.has(ext);
}

// 规范化用户输入的图标值：支持简写内置品牌名（如 openai -> provider:openai）、通用图标名和图片路径
export function normalizeIconValue(raw: string): string {
	const trimmed = raw.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
	if (!trimmed) return "";
	if (isImageIconPath(trimmed)) return trimmed;
	if (trimmed.startsWith("provider:")) {
		return `provider:${normalizeLogoId(trimmed.slice("provider:".length))}`;
	}
	if (trimmed.startsWith("provider-")) {
		const id = normalizeLogoId(trimmed.slice("provider-".length));
		return LOGO_SET.has(id) ? `provider:${id}` : trimmed;
	}
	const lower = trimmed.toLowerCase();
	if (GENERIC_ICON_SET.has(lower)) {
		return lower;
	}
	const asLogo = normalizeLogoId(trimmed);
	if (LOGO_SET.has(asLogo)) {
		return `provider:${asLogo}`;
	}
	return trimmed;
}

// 按优先级排序的名称关键词规则（允许驼峰拆分后的空格或连字符）
const NAME_RULES: readonly [RegExp, string][] = [
	[/\b(open[-_.\s]?ai[-_.\s]?codex|codex)\b/i, "openai-codex"],
	[/\b(open[-_.\s]?code[-_.\s]?zen)\b/i, "opencode-zen"],
	[/\bopen[-_.\s]?code\b/i, "opencode"],
	[/\bcommand[-_.\s]?code\b/i, "commandcode"],
	[/\bopen[-_.\s]?router\b/i, "openrouter"],
	[/\b(anthropic|claude)\b/i, "anthropic"],
	[/\bgoogle[-_.\s]?antigravity\b|\bantigravity\b/i, "google-antigravity"],
	[/\bgoogle[-_.\s]?vertex\b|\bvertex\b/i, "google-vertex"],
	[/\bgemini\b/i, "gemini"],
	[/\bgoogle\b/i, "google"],
	[/\bdeep[-_.\s]?seek\b/i, "deepseek"],
	[/\b(zhipu[-_.\s]?coding[-_.\s]?plan)\b/i, "zhipu-coding-plan"],
	[/\b(zai|zhipu|big[-_.\s]?model|glm)\b/i, "zai"],
	[/\b(kimi[-_.\s]?code|kimi)\b/i, "kimi-code"],
	[/\bmoon[-_.\s]?shot\b/i, "moonshot"],
	[/\b(mini[-_.\s]?max[-_.\s]?code)\b/i, "minimax-code"],
	[/\bmini[-_.\s]?max\b/i, "minimax"],
	[/\b(alibaba[-_.\s]?coding[-_.\s]?plan)\b/i, "alibaba-coding-plan"],
	[/\b(qwen|dash[-_.\s]?scope|alibaba|aliyun)\b/i, "qwen-portal"],
	[/\bqian[-_.\s]?fan\b/i, "qianfan"],
	[/\bstep[-_.\s]?fun\b/i, "stepfun"],
	[/\bxiaomi\b/i, "xiaomi"],
	[/\b(lm[-_.\s]?studio)\b/i, "lm-studio"],
	[/\b(llama[-_.\s]?cpp)\b/i, "llama-cpp"],
	[/\bollama\b/i, "ollama"],
	[/\bvllm\b/i, "vllm"],
	[/\blite[-_.\s]?llm\b/i, "litellm"],
	[/\b(github[-_.\s]?copilot|copilot)\b/i, "github-copilot"],
	[/\bgitlab[-_.\s]?duo\b/i, "gitlab-duo"],
	[/\bcursor\b/i, "cursor"],
	[/\b(amazon[-_.\s]?bedrock|bedrock)\b/i, "amazon-bedrock"],
	[/\bazure\b/i, "azure"],
	[/\bcloud[-_.\s]?flare\b/i, "cloudflare-ai-gateway"],
	[/\bvercel\b/i, "vercel-ai-gateway"],
	[/\bsilicon[-_.\s]?flow\b/i, "siliconflow"],
	[/\b(hugging[-_.\s]?face|hf)\b/i, "huggingface"],
	[/\bnvidia\b/i, "nvidia"],
	[/\b(x[-_.\s]?ai|grok)\b/i, "xai"],
	[/\bmistral\b/i, "mistral"],
	[/\bgroq\b/i, "groq"],
	[/\bcerebras\b/i, "cerebras"],
	[/\bsamba[-_.\s]?nova\b/i, "sambanova"],
	[/\bfire[-_.\s]?works\b/i, "fireworks"],
	[/\btogether\b/i, "together"],
	[/\bdeep[-_.\s]?infra\b/i, "deepinfra"],
	[/\bbase[-_.\s]?ten\b/i, "baseten"],
	[/\bnovita\b/i, "novita"],
	[/\bnano[-_.\s]?gpt\b/i, "nanogpt"],
	[/\bvenice\b/i, "venice"],
	[/\bzen[-_.\s]?mux\b/i, "zenmux"],
	[/\bcohere\b/i, "cohere"],
	[/\bperplexity\b/i, "perplexity"],
	[/\bkilo\b/i, "kilo"],
	[/\bmeta\b/i, "meta"],
	[/\b(open[-_.\s]?ai|chat[-_.\s]?gpt|gpt)\b/i, "openai"],
];

const HOST_RULES: readonly [RegExp, string][] = [
	[/openrouter\.ai/i, "openrouter"],
	[/api\.anthropic\.com/i, "anthropic"],
	[/generativelanguage\.googleapis\.com/i, "gemini"],
	[/aiplatform\.googleapis\.com/i, "google-vertex"],
	[/api\.deepseek\.com/i, "deepseek"],
	[/api\.openai\.com/i, "openai"],
	[/\.openai\.azure\.com/i, "azure"],
	[/api\.x\.ai/i, "xai"],
	[/api\.mistral\.ai/i, "mistral"],
	[/api\.groq\.com/i, "groq"],
	[/api\.together\.xyz/i, "together"],
	[/api\.fireworks\.ai/i, "fireworks"],
	[/api\.cerebras\.ai/i, "cerebras"],
	[/api\.moonshot\.(cn|ai)/i, "moonshot"],
	[/open\.bigmodel\.cn|api\.z\.ai/i, "zai"],
	[/dashscope\.aliyuncs\.com/i, "alibaba-coding-plan"],
	[/api\.siliconflow\.(cn|com)/i, "siliconflow"],
	[/api\.minimax\.(chat|io)/i, "minimax"],
	[/huggingface\.co/i, "huggingface"],
	[/integrate\.api\.nvidia\.com/i, "nvidia"],
	[/gateway\.ai\.cloudflare\.com/i, "cloudflare-ai-gateway"],
	[/ai-gateway\.vercel\.sh/i, "vercel-ai-gateway"],
	[/localhost:11434|127\.0\.0\.1:11434/i, "ollama"],
	[/localhost:1234|127\.0\.0\.1:1234/i, "lm-studio"],
];

function matchNameToLogo(rawName: string): string | undefined {
	// 1. 整体归一化精确命中 Tern 内置 Logo
	const exact = normalizeLogoId(rawName);
	if (LOGO_SET.has(exact)) return exact;

	// 2. 去掉常见 custom. 前缀后，按“最早出现位置优先，同起点最长匹配优先”选取品牌
	const stripped = rawName.replace(/^custom[._-]/i, "");
	const tokenized = stripped.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[._-]+/g, " ");

	let best: { index: number; length: number; order: number; logo: string } | undefined;

	const consider = (text: string): void => {
		NAME_RULES.forEach(([pattern, logo], order) => {
			const match = pattern.exec(text);
			if (!match) return;
			const candidate = {
				index: match.index,
				length: match[0].length,
				order,
				logo,
			};
			if (
				!best ||
				candidate.index < best.index ||
				(candidate.index === best.index && candidate.length > best.length) ||
				(candidate.index === best.index &&
					candidate.length === best.length &&
					candidate.order < best.order)
			) {
				best = candidate;
			}
		});
	};

	consider(tokenized);
	consider(stripped);
	if (best) return best.logo;

	// 3. 逐词精确匹配内置 Logo
	for (const token of tokenized.toLowerCase().split(/\s+/)) {
		if (token.length >= 3 && LOGO_SET.has(token)) {
			return token;
		}
	}
	return undefined;
}

function matchHostToLogo(baseUrl: string | undefined): string | undefined {
	if (!baseUrl) return undefined;
	try {
		const parsed = new URL(baseUrl);
		const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
		for (const [pattern, logo] of HOST_RULES) {
			if (pattern.test(hostPort) || pattern.test(parsed.hostname)) {
				return logo;
			}
		}
	} catch {
		// 忽略无效 URL
	}
	return undefined;
}

function matchModelsToLogo(provider: ProviderConfig): string | undefined {
	const models = provider.models ?? [];
	if (models.length === 0) return undefined;

	const counts = new Map<string, number>();
	for (const m of models) {
		const id = (m.id ?? "").toLowerCase();
		let matched: string | undefined;
		if (id.includes("codex")) matched = "openai-codex";
		else if (id.startsWith("claude") || id.includes("/claude")) matched = "anthropic";
		else if (id.startsWith("gemini") || id.includes("/gemini")) matched = "gemini";
		else if (id.startsWith("deepseek") || id.includes("/deepseek")) matched = "deepseek";
		else if (id.startsWith("glm") || id.includes("/glm")) matched = "zai";
		else if (id.startsWith("kimi") || id.includes("/kimi")) matched = "kimi-code";
		else if (id.startsWith("qwen") || id.includes("/qwen")) matched = "qwen-portal";
		else if (id.startsWith("minimax") || id.includes("/minimax")) matched = "minimax";
		else if (id.startsWith("grok") || id.includes("/grok")) matched = "xai";
		else if (id.startsWith("mistral") || id.includes("/mistral")) matched = "mistral";
		else if (id.startsWith("gpt-") || id.includes("/gpt-") || /^o[134](-|$)/.test(id))
			matched = "openai";

		if (matched) {
			counts.set(matched, (counts.get(matched) ?? 0) + 1);
		}
	}

	// 仅在多数模型指向同一品牌时采纳，避免聚合网关误判
	let topLogo: string | undefined;
	let topCount = 0;
	for (const [logo, count] of counts) {
		if (count > topCount) {
			topLogo = logo;
			topCount = count;
		}
	}
	if (topLogo && topCount / models.length >= 0.6) {
		return topLogo;
	}
	return undefined;
}

function matchApiToLogo(provider: ProviderConfig): string | undefined {
	const engine = (provider.type ?? "").toLowerCase();
	const discovery = (provider.discovery?.type ?? "").toLowerCase();
	for (const hint of [engine, discovery]) {
		if (hint === "ollama") return "ollama";
		if (hint === "lm-studio") return "lm-studio";
		if (hint === "llama.cpp" || hint === "llama-cpp") return "llama-cpp";
		if (hint === "openrouter") return "openrouter";
		if (hint === "litellm") return "litellm";
	}

	const api = (provider.api ?? "").toLowerCase();
	switch (api) {
		case "openai-codex-responses":
			return "openai-codex";
		case "openai-responses":
		case "openai-completions":
			return "openai";
		case "azure-openai-responses":
			return "azure";
		case "anthropic-messages":
			return "anthropic";
		case "google-generative-ai":
			return "gemini";
		case "google-vertex":
			return "google-vertex";
		case "bedrock-converse-stream":
			return "amazon-bedrock";
		default:
			return undefined;
	}
}

// 为自定义 provider 推断最匹配的 Tern 图标值（例如 provider:openai-codex）
export function inferProviderIcon(
	providerName: string,
	provider: ProviderConfig,
	templateDefaultIcon?: string,
): string | undefined {
	const fromName = matchNameToLogo(providerName);
	if (fromName) return `provider:${fromName}`;

	const fromHost = matchHostToLogo(provider.baseUrl);
	if (fromHost) return `provider:${fromHost}`;

	if (templateDefaultIcon) return templateDefaultIcon;

	const fromModels = matchModelsToLogo(provider);
	if (fromModels) return `provider:${fromModels}`;

	const fromApi = matchApiToLogo(provider);
	if (fromApi) return `provider:${fromApi}`;

	return undefined;
}

// 计算某 provider 当前在 Tern 里的图标展示说明
export function describeProviderIcon(
	providerName: string,
	configuredIcon: string | undefined,
): string {
	if (configuredIcon?.trim()) {
		return configuredIcon.trim();
	}
	if (hasBuiltInTernLogo(providerName)) {
		return `auto (provider:${normalizeLogoId(providerName)})`;
	}
	return "default (initials)";
}
