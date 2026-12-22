// API Key 来源识别、脱敏打码、探测期解析与导出清理

import { execFile } from "node:child_process";
import type {
	KeyClassification,
	KeyResolutionResult,
	ProviderConfig,
} from "./types.ts";

const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]*$/;

const SENSITIVE_HEADER_RE =
	/(authorization|api[-_]?key|token|secret|cookie|x-goog-api-key|x-api-key)/i;

// 将敏感字符串脱敏为短预览，避免明文出现在终端或日志中
export function maskSecret(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) return "(empty)";
	if (trimmed.length <= 8) return "****";
	const prefixLen = Math.min(4, Math.floor(trimmed.length / 4));
	const suffixLen = 4;
	return `${trimmed.slice(0, prefixLen)}...${trimmed.slice(-suffixLen)}`;
}

// 对 !command 文本做精简预览，同时屏蔽可能内嵌的密钥参数
function summarizeCommand(raw: string): string {
	const cmd = raw.slice(1).trim();
	if (!cmd) return "!(empty)";
	const sanitized = cmd.replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{10,}|Bearer\s+\S+)/gi, "<redacted>");
	return sanitized.length > 42 ? `!${sanitized.slice(0, 39)}...` : `!${sanitized}`;
}

// 规范化用户输入的 key 表达式：支持 $ENV_NAME 快捷写法、!command 和字面值
export function normalizeKeyInput(rawInput: string): string {
	const trimmed = rawInput.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("$")) {
		const candidate = trimmed.slice(1).trim();
		if (ENV_NAME_RE.test(candidate)) {
			return candidate;
		}
	}
	return trimmed;
}

export function classifyApiKey(
	provider: ProviderConfig,
	env: Record<string, string | undefined> = process.env,
): KeyClassification {
	const raw = typeof provider.apiKey === "string" ? provider.apiKey.trim() : "";

	if (!raw) {
		if (provider.auth === "none") {
			return { kind: "none", display: "none (keyless)" };
		}
		if (provider.auth === "oauth") {
			return { kind: "oauth", display: "oauth" };
		}
		return { kind: "missing", display: "missing" };
	}

	if (raw.startsWith("!")) {
		return {
			kind: "command",
			display: `cmd (${summarizeCommand(raw)})`,
		};
	}

	if (ENV_NAME_RE.test(raw)) {
		const resolved = env[raw]?.trim();
		const envSet = Boolean(resolved);
		return {
			kind: "env",
			envName: raw,
			envSet,
			display: `env:${raw} (${envSet ? "set" : "unset"})`,
		};
	}

	return {
		kind: "literal",
		display: `literal (${maskSecret(raw)})`,
	};
}

// 跨平台执行 !command 取 stdout（10 秒超时，与 omp resolve-config-value 语义一致）
export async function executeSecretCommand(
	rawCommandValue: string,
	options: { timeoutMs?: number; platform?: NodeJS.Platform; cwd?: string } = {},
): Promise<{ ok: boolean; value?: string; error?: string }> {
	const command = rawCommandValue.startsWith("!")
		? rawCommandValue.slice(1).trim()
		: rawCommandValue.trim();

	if (!command) {
		return { ok: false, error: "Command secret is empty." };
	}

	const timeoutMs = options.timeoutMs ?? 10_000;
	const platform = options.platform ?? process.platform;
	const shellFile = platform === "win32" ? "cmd.exe" : "/bin/sh";
	const shellArgs = platform === "win32" ? ["/d", "/s", "/c", command] : ["-c", command];

	return new Promise((resolve) => {
		execFile(
			shellFile,
			shellArgs,
			{
				cwd: options.cwd,
				timeout: timeoutMs,
				maxBuffer: 1024 * 1024,
				windowsHide: true,
			},
			(err, stdout) => {
				if (err) {
					const code = (err as NodeJS.ErrnoException).code;
					resolve({
						ok: false,
						error: `Command secret failed (${code ?? "exit error"}).`,
					});
					return;
				}
				const trimmed = String(stdout ?? "").trim();
				if (!trimmed) {
					resolve({
						ok: false,
						error: "Command secret returned empty output.",
					});
					return;
				}
				resolve({ ok: true, value: trimmed });
			},
		);
	});
}

// 解析 provider 的有效 API Key，供连通性测试、模型拉取与手动迁移使用
export async function resolveApiKeyValue(
	provider: ProviderConfig,
	options: {
		env?: Record<string, string | undefined>;
		timeoutMs?: number;
		platform?: NodeJS.Platform;
	} = {},
): Promise<KeyResolutionResult> {
	const env = options.env ?? process.env;
	const classified = classifyApiKey(provider, env);

	if (classified.kind === "none") {
		return { ok: true, kind: "none", value: undefined };
	}
	if (classified.kind === "oauth") {
		return { ok: true, kind: "oauth", value: undefined };
	}
	if (classified.kind === "missing") {
		return { ok: false, kind: "missing", error: "Provider has no apiKey configured." };
	}

	const raw = provider.apiKey!.trim();

	if (classified.kind === "command") {
		const res = await executeSecretCommand(raw, {
			timeoutMs: options.timeoutMs,
			platform: options.platform,
		});
		if (!res.ok) {
			return { ok: false, kind: "command", error: res.error };
		}
		return { ok: true, kind: "command", value: res.value };
	}

	// 与 omp 保持一致：先查环境变量，未设置则退回字面值
	const envValue = env[raw]?.trim();
	if (envValue) {
		return { ok: true, kind: "env", value: envValue };
	}
	if (classified.kind === "env") {
		return {
			ok: false,
			kind: "env",
			error: `Environment variable ${raw} is not set or empty.`,
		};
	}

	return { ok: true, kind: "literal", value: raw };
}

// 解析 provider.headers 中的值（支持 !command 与环境变量）
export async function resolveHeaders(
	headers: Record<string, string> | undefined,
	options: {
		env?: Record<string, string | undefined>;
		timeoutMs?: number;
		platform?: NodeJS.Platform;
	} = {},
): Promise<Record<string, string>> {
	if (!headers) return {};
	const env = options.env ?? process.env;
	const resolved: Record<string, string> = {};

	for (const [key, rawValue] of Object.entries(headers)) {
		if (typeof rawValue !== "string") continue;
		const trimmed = rawValue.trim();
		if (trimmed.startsWith("!")) {
			const res = await executeSecretCommand(trimmed, {
				timeoutMs: options.timeoutMs,
				platform: options.platform,
			});
			if (res.ok && res.value) {
				resolved[key] = res.value;
			}
		} else if (ENV_NAME_RE.test(trimmed) && env[trimmed]?.trim()) {
			resolved[key] = env[trimmed]!.trim();
		} else {
			resolved[key] = rawValue;
		}
	}
	return resolved;
}

// 导出分享配置时清除明文密钥、本机命令引用及敏感请求头
export function redactProviderForExport(provider: ProviderConfig): ProviderConfig {
	const clone = structuredClone(provider);

	if (typeof clone.apiKey === "string") {
		const raw = clone.apiKey.trim();
		if (!raw) {
			delete clone.apiKey;
		} else if (ENV_NAME_RE.test(raw)) {
			// 环境变量名不含密钥本身，可安全保留
			clone.apiKey = raw;
		} else {
			clone.apiKey = "YOUR_API_KEY";
		}
	}

	if (clone.headers && typeof clone.headers === "object") {
		const nextHeaders: Record<string, string> = {};
		for (const [headerName, headerVal] of Object.entries(clone.headers)) {
			if (typeof headerVal !== "string") continue;
			if (headerVal.trim().startsWith("!") || SENSITIVE_HEADER_RE.test(headerName)) {
				nextHeaders[headerName] = "REDACTED";
			} else {
				nextHeaders[headerName] = headerVal;
			}
		}
		clone.headers = nextHeaders;
	}

	if (Array.isArray(clone.models)) {
		clone.models = clone.models.map((model) => {
			if (!model.headers) return model;
			const nextModelHeaders: Record<string, string> = {};
			for (const [headerName, headerVal] of Object.entries(model.headers)) {
				if (typeof headerVal !== "string") continue;
				if (headerVal.trim().startsWith("!") || SENSITIVE_HEADER_RE.test(headerName)) {
					nextModelHeaders[headerName] = "REDACTED";
				} else {
					nextModelHeaders[headerName] = headerVal;
				}
			}
			return { ...model, headers: nextModelHeaders };
		});
	}

	return clone;
}
