// models.yml 与 config.yml 的读写、校验、备份轮转、原子写入、刷新校验与导入导出

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as path from "node:path";
import { hasBuiltInTernLogo, inferProviderIcon, isImageIconPath } from "./icons.ts";
import { resolveBackupsDir } from "./paths.ts";
import { redactProviderForExport } from "./secrets.ts";
import { SUPPORTED_DISCOVERY_TYPES } from "./templates.ts";
import type {
	ModelEntry,
	ModelsFileConfig,
	OmpModelRegistry,
	ProviderConfig,
} from "./types.ts";
import { parseYaml, stringifyYaml } from "./yaml.ts";

const PROVIDER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface ReadModelsResult {
	exists: boolean;
	path: string;
	data: ModelsFileConfig;
}

export interface SaveModelsResult {
	backupPath?: string;
	loadedModelCount?: number;
	warnings: string[];
}

export function isValidProviderName(name: string): boolean {
	return PROVIDER_NAME_RE.test(name);
}

export function isValidHttpUrl(rawUrl: string): boolean {
	try {
		const parsed = new URL(rawUrl);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

export function validateModelEntry(
	providerName: string,
	provider: ProviderConfig,
	model: ModelEntry,
	index: number,
): string[] {
	const errors: string[] = [];
	const prefix = `providers.${providerName}.models[${index}]`;

	if (!model || typeof model !== "object") {
		return [`${prefix}: model entry must be an object.`];
	}
	if (typeof model.id !== "string" || !model.id.trim()) {
		errors.push(`${prefix}.id: must be a non-empty string.`);
	}
	if (!provider.api && !model.api) {
		errors.push(`${prefix}.api: required when provider.api is omitted.`);
	}
	if (
		model.contextWindow !== undefined &&
		(typeof model.contextWindow !== "number" ||
			!Number.isFinite(model.contextWindow) ||
			model.contextWindow <= 0)
	) {
		errors.push(`${prefix}.contextWindow: must be a positive number.`);
	}
	if (
		model.maxTokens !== undefined &&
		(typeof model.maxTokens !== "number" ||
			!Number.isFinite(model.maxTokens) ||
			model.maxTokens <= 0)
	) {
		errors.push(`${prefix}.maxTokens: must be a positive number.`);
	}
	if (model.cost !== undefined) {
		if (!model.cost || typeof model.cost !== "object") {
			errors.push(`${prefix}.cost: must be an object.`);
		} else {
			for (const field of ["input", "output", "cacheRead", "cacheWrite"] as const) {
				const val = model.cost[field];
				if (
					val !== undefined &&
					(typeof val !== "number" || !Number.isFinite(val) || val < 0)
				) {
					errors.push(`${prefix}.cost.${field}: must be a non-negative number.`);
				}
			}
		}
	}
	if (model.input !== undefined) {
		if (
			!Array.isArray(model.input) ||
			model.input.some((item) => typeof item !== "string" || !item.trim())
		) {
			errors.push(`${prefix}.input: must be an array of non-empty strings.`);
		}
	}
	return errors;
}

export function validateProviderConfig(
	name: string,
	provider: ProviderConfig,
): string[] {
	const errors: string[] = [];
	if (!isValidProviderName(name)) {
		errors.push(
			`Provider "${name}": name must start with a letter or digit and contain only letters, digits, ".", "_", or "-".`,
		);
	}
	if (!provider || typeof provider !== "object") {
		return [`Provider "${name}": configuration must be an object.`];
	}

	if (provider.baseUrl !== undefined) {
		if (typeof provider.baseUrl !== "string" || !isValidHttpUrl(provider.baseUrl.trim())) {
			errors.push(`Provider "${name}": baseUrl must be a valid http(s) URL.`);
		}
	}

	if (
		provider.auth !== undefined &&
		provider.auth !== "apiKey" &&
		provider.auth !== "none" &&
		provider.auth !== "oauth"
	) {
		errors.push(`Provider "${name}": auth must be "apiKey", "none", or "oauth".`);
	}

	const models = Array.isArray(provider.models) ? provider.models : [];
	if (models.length > 0) {
		if (!provider.baseUrl || !isValidHttpUrl(provider.baseUrl.trim())) {
			errors.push(`Provider "${name}": baseUrl is required when models are defined.`);
		}
		const requiresApiKey = provider.auth !== "none" && provider.auth !== "oauth";
		const hasApiKey = typeof provider.apiKey === "string" && provider.apiKey.trim().length > 0;
		if (requiresApiKey && !hasApiKey) {
			errors.push(
				`Provider "${name}": apiKey is required when models are defined (unless auth is "none" or "oauth").`,
			);
		}

		const seenIds = new Set<string>();
		models.forEach((model, index) => {
			errors.push(...validateModelEntry(name, provider, model, index));
			if (typeof model?.id === "string" && model.id.trim()) {
				const id = model.id.trim();
				if (seenIds.has(id)) {
					errors.push(`Provider "${name}": duplicate model id "${id}".`);
				}
				seenIds.add(id);
			}
		});
	}

	if (provider.discovery !== undefined) {
		if (
			!provider.discovery ||
			typeof provider.discovery !== "object" ||
			typeof provider.discovery.type !== "string" ||
			!provider.discovery.type.trim()
		) {
			errors.push(`Provider "${name}": discovery.type must be a non-empty string.`);
		} else if (
			provider.discovery.type !== "proxy" &&
			!provider.api &&
			!provider.type
		) {
			errors.push(
				`Provider "${name}": discovery requires provider.api or provider.type.`,
			);
		}
	}

	return errors;
}

export function validateModelsConfig(data: ModelsFileConfig): string[] {
	const errors: string[] = [];
	if (!data || typeof data !== "object") {
		return ["models.yml root must be a YAML mapping."];
	}
	if (data.providers !== undefined && (typeof data.providers !== "object" || Array.isArray(data.providers))) {
		return ["models.yml providers field must be a mapping."];
	}
	if (data.providerIcons !== undefined) {
		if (
			!data.providerIcons ||
			typeof data.providerIcons !== "object" ||
			Array.isArray(data.providerIcons)
		) {
			errors.push("models.yml providerIcons field must be a mapping of provider IDs to icon strings.");
		} else {
			for (const [k, v] of Object.entries(data.providerIcons)) {
				if (typeof v !== "string") {
					errors.push(`providerIcons.${k}: must be a string.`);
				}
			}
		}
	}
	const providers = data.providers ?? {};
	for (const [name, provider] of Object.entries(providers)) {
		errors.push(...validateProviderConfig(name, provider));
	}
	return errors;
}

export async function readModelsFile(modelsPath: string): Promise<ReadModelsResult> {
	if (!fs.existsSync(modelsPath)) {
		return {
			exists: false,
			path: modelsPath,
			data: { providers: {} },
		};
	}

	const raw = await fsp.readFile(modelsPath, "utf-8");
	const parsed = parseYaml<ModelsFileConfig>(raw);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error(`Invalid YAML mapping in ${modelsPath}.`);
	}

	const data: ModelsFileConfig = { ...parsed };
	if (!data.providers || typeof data.providers !== "object" || Array.isArray(data.providers)) {
		data.providers = {};
	}

	return {
		exists: true,
		path: modelsPath,
		data,
	};
}

async function applyRestrictivePermissions(
	targetPath: string,
	platform: NodeJS.Platform = process.platform,
): Promise<void> {
	if (platform === "win32") return;
	try {
		await fsp.chmod(targetPath, 0o600);
	} catch {
		// 部分挂载文件系统不支持 POSIX chmod，忽略非致命权限错误
	}
}

// 备份原配置文件并保留最近 maxBackups 份
export async function backupFile(
	filePath: string,
	maxBackups = 10,
	platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
	if (!fs.existsSync(filePath)) return undefined;

	const backupsDir = resolveBackupsDir(filePath);
	await fsp.mkdir(backupsDir, { recursive: true });

	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	const suffix = crypto.randomBytes(3).toString("hex");
	const ext = path.extname(filePath) || ".yml";
	const base = path.basename(filePath, ext);
	const backupPath = path.join(backupsDir, `${base}.${stamp}.${suffix}${ext}`);

	await fsp.copyFile(filePath, backupPath);
	await applyRestrictivePermissions(backupPath, platform);

	// 清理超出上限的旧备份
	try {
		const entries = (await fsp.readdir(backupsDir))
			.filter((entry) => entry.startsWith(`${base}.`) && entry.endsWith(ext))
			.sort();
		if (entries.length > maxBackups) {
			const toRemove = entries.slice(0, entries.length - maxBackups);
			await Promise.all(
				toRemove.map((entry) => fsp.rm(path.join(backupsDir, entry), { force: true })),
			);
		}
	} catch {
		// 清理失败不影响主流程
	}

	return backupPath;
}

// 临时文件 + rename 实现原子写入，非 Windows 平台收紧权限为 600
export async function writeFileAtomic(
	filePath: string,
	content: string,
	options: {
		restrictPermissions?: boolean;
		platform?: NodeJS.Platform;
	} = {},
): Promise<void> {
	const dir = path.dirname(filePath);
	await fsp.mkdir(dir, { recursive: true });

	const platform = options.platform ?? process.platform;
	const tmpName = `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	const tmpPath = path.join(dir, tmpName);

	try {
		await fsp.writeFile(tmpPath, content, {
			encoding: "utf-8",
			mode: options.restrictPermissions ? 0o600 : undefined,
		});
		if (options.restrictPermissions) {
			await applyRestrictivePermissions(tmpPath, platform);
		}
		try {
			await fsp.rename(tmpPath, filePath);
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			// Windows 上若目标文件已存在且被标记只读或瞬时占用，尝试移除后重命名
			if (platform === "win32" && (code === "EPERM" || code === "EEXIST")) {
				await fsp.rm(filePath, { force: true });
				await fsp.rename(tmpPath, filePath);
			} else {
				throw err;
			}
		}
		if (options.restrictPermissions) {
			await applyRestrictivePermissions(filePath, platform);
		}
	} catch (err) {
		await fsp.rm(tmpPath, { force: true }).catch(() => {});
		throw err;
	}
}

export async function writeModelsFileAtomic(
	modelsPath: string,
	data: ModelsFileConfig,
	options: { maxBackups?: number; platform?: NodeJS.Platform } = {},
): Promise<{ backupPath?: string; existedBefore: boolean }> {
	const existedBefore = fs.existsSync(modelsPath);
	const backupPath = existedBefore
		? await backupFile(modelsPath, options.maxBackups ?? 10, options.platform)
		: undefined;
	const yamlText = stringifyYaml(data);
	await writeFileAtomic(modelsPath, yamlText, {
		restrictPermissions: true,
		platform: options.platform,
	});
	return { backupPath, existedBefore };
}

async function restoreFromBackup(
	modelsPath: string,
	existedBefore: boolean,
	backupPath: string | undefined,
	platform: NodeJS.Platform = process.platform,
): Promise<void> {
	if (!existedBefore) {
		await fsp.rm(modelsPath, { force: true });
		return;
	}
	if (backupPath && fs.existsSync(backupPath)) {
		const previous = await fsp.readFile(backupPath, "utf-8");
		await writeFileAtomic(modelsPath, previous, {
			restrictPermissions: true,
			platform,
		});
	}
}

// 校验、备份、原子写入并刷新 omp ModelRegistry；若 omp 报告校验失败则自动回滚
export async function saveAndVerifyModels(
	modelsPath: string,
	nextData: ModelsFileConfig,
	options: {
		modelRegistry?: OmpModelRegistry;
		verifyProvider?: string;
		maxBackups?: number;
		platform?: NodeJS.Platform;
	} = {},
): Promise<SaveModelsResult> {
	const errors = validateModelsConfig(nextData);
	if (errors.length > 0) {
		throw new Error(`Validation failed:\n- ${errors.join("\n- ")}`);
	}

	const warnings: string[] = [];
	const { backupPath, existedBefore } = await writeModelsFileAtomic(modelsPath, nextData, {
		maxBackups: options.maxBackups,
		platform: options.platform,
	});

	const registry = options.modelRegistry;
	if (registry?.refresh) {
		try {
			await registry.refresh("offline", { refreshCommandCredentials: true });
		} catch (err) {
			await restoreFromBackup(modelsPath, existedBefore, backupPath, options.platform);
			await registry.refresh("offline", { refreshCommandCredentials: true }).catch(() => {});
			throw new Error(
				`omp failed to reload models.yml and changes were rolled back: ${
					err instanceof Error ? err.message : String(err)
				}`,
			);
		}

		const registryError = registry.getError?.();
		if (registryError) {
			await restoreFromBackup(modelsPath, existedBefore, backupPath, options.platform);
			await registry.refresh("offline", { refreshCommandCredentials: true }).catch(() => {});
			throw new Error(
				`omp rejected the updated models.yml and changes were rolled back: ${registryError}`,
			);
		}

		if (options.verifyProvider) {
			const providerCfg = nextData.providers?.[options.verifyProvider];
			const allModels = registry.getAll?.("all") ?? [];
			const loaded = allModels.filter((m) => m.provider === options.verifyProvider);

			// 若配置了 discovery 且尚未加载出静态模型，提示用户可执行在线刷新
			if (
				loaded.length === 0 &&
				providerCfg?.discovery &&
				(!providerCfg.models || providerCfg.models.length === 0)
			) {
				warnings.push(
					`Provider "${options.verifyProvider}" relies on runtime discovery (${providerCfg.discovery.type}) with no static models; run Refresh to populate discovered models.`,
				);
			}

			return {
				backupPath,
				loadedModelCount: loaded.length,
				warnings,
			};
		}
	}

	return { backupPath, warnings };
}

// ===== config.yml 中 modelRoles 读写 =====

export async function readModelRoles(configPath: string): Promise<Record<string, string>> {
	if (!fs.existsSync(configPath)) return {};
	const raw = await fsp.readFile(configPath, "utf-8");
	const parsed = parseYaml<Record<string, unknown>>(raw);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
	const roles = parsed.modelRoles;
	if (!roles || typeof roles !== "object" || Array.isArray(roles)) return {};

	const result: Record<string, string> = {};
	for (const [role, value] of Object.entries(roles as Record<string, unknown>)) {
		if (typeof value === "string" && value.trim()) {
			result[role] = value.trim();
		}
	}
	return result;
}

export async function writeModelRoleToConfig(
	configPath: string,
	role: string,
	selector: string | undefined,
	options: { platform?: NodeJS.Platform } = {},
): Promise<void> {
	let root: Record<string, unknown> = {};
	if (fs.existsSync(configPath)) {
		const raw = await fsp.readFile(configPath, "utf-8");
		const parsed = parseYaml<Record<string, unknown>>(raw);
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			root = { ...parsed };
		}
		await backupFile(configPath, 10, options.platform);
	}

	const roles: Record<string, unknown> =
		root.modelRoles && typeof root.modelRoles === "object" && !Array.isArray(root.modelRoles)
			? { ...(root.modelRoles as Record<string, unknown>) }
			: {};

	if (!selector) {
		delete roles[role];
	} else {
		roles[role] = selector;
	}

	root.modelRoles = roles;
	await writeFileAtomic(configPath, stringifyYaml(root), {
		restrictPermissions: true,
		platform: options.platform,
	});
}

// 移除静态模型中的元数据覆写（contextWindow/maxTokens/input/reasoning/thinking/cost），恢复 omp 内置目录自动继承
export function resetModelMetadataToCatalog(model: ModelEntry): ModelEntry {
	const {
		name: _name,
		contextWindow: _contextWindow,
		maxContextWindow: _maxContextWindow,
		maxTokens: _maxTokens,
		input: _input,
		reasoning: _reasoning,
		thinking: _thinking,
		cost: _cost,
		...rest
	} = model;
	return rest;
}

// ===== providerIcons 维护（新增、更新、重命名迁移、删除清理、批量自动匹配）=====

export function withProviderIcon(
	data: ModelsFileConfig,
	providerName: string,
	icon: string | undefined,
): ModelsFileConfig {
	const nextIcons: Record<string, string> = { ...(data.providerIcons ?? {}) };
	const trimmed = icon?.trim();
	if (trimmed) {
		nextIcons[providerName] = trimmed;
	} else {
		delete nextIcons[providerName];
	}

	const nextData: ModelsFileConfig = { ...data };
	if (Object.keys(nextIcons).length > 0) {
		nextData.providerIcons = nextIcons;
	} else {
		delete nextData.providerIcons;
	}
	return nextData;
}

export function renameProviderIcon(
	data: ModelsFileConfig,
	oldName: string,
	newName: string,
): ModelsFileConfig {
	const existing = data.providerIcons?.[oldName];
	if (!existing) return data;
	const nextIcons: Record<string, string> = {};
	for (const [k, v] of Object.entries(data.providerIcons ?? {})) {
		nextIcons[k === oldName ? newName : k] = v;
	}
	return { ...data, providerIcons: nextIcons };
}

export function autoMatchProviderIcons(
	data: ModelsFileConfig,
	options: { overwrite?: boolean } = {},
): { nextData: ModelsFileConfig; updated: Record<string, string> } {
	const providers = data.providers ?? {};
	const currentIcons = data.providerIcons ?? {};
	const nextIcons: Record<string, string> = { ...currentIcons };
	const updated: Record<string, string> = {};

	for (const [name, cfg] of Object.entries(providers)) {
		const hasExisting = Boolean(currentIcons[name]?.trim());
		if (!options.overwrite && hasExisting) continue;
		if (!options.overwrite && hasBuiltInTernLogo(name)) continue;

		const inferred = inferProviderIcon(name, cfg);
		if (inferred && currentIcons[name] !== inferred) {
			nextIcons[name] = inferred;
			updated[name] = inferred;
		}
	}

	const nextData: ModelsFileConfig = { ...data };
	if (Object.keys(nextIcons).length > 0) {
		nextData.providerIcons = nextIcons;
	} else {
		delete nextData.providerIcons;
	}
	return { nextData, updated };
}

// ===== 导入与导出（导出自动清除密钥）=====

export function exportProvidersYaml(
	providers: Record<string, ProviderConfig>,
	providerIcons?: Record<string, string>,
): string {
	const redacted: Record<string, ProviderConfig> = {};
	const exportedIcons: Record<string, string> = {};
	for (const [name, config] of Object.entries(providers)) {
		redacted[name] = redactProviderForExport(config);
		const icon = providerIcons?.[name]?.trim();
		// 仅导出可跨设备复用的内置图标名，避免泄露本机文件路径
		if (icon && !isImageIconPath(icon)) {
			exportedIcons[name] = icon;
		}
	}
	const payload: Record<string, unknown> = { providers: redacted };
	if (Object.keys(exportedIcons).length > 0) {
		payload.providerIcons = exportedIcons;
	}
	return stringifyYaml(payload);
}

export interface ParsedImportEntry {
	name: string;
	config: ProviderConfig;
	needsApiKey: boolean;
	icon?: string;
}

export function parseImportedProvidersYaml(
	yamlText: string,
	fallbackName?: string,
): ParsedImportEntry[] {
	const parsed = parseYaml<Record<string, unknown>>(yamlText);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new Error("Imported YAML must be a mapping.");
	}

	const rawIcons =
		parsed.providerIcons &&
		typeof parsed.providerIcons === "object" &&
		!Array.isArray(parsed.providerIcons)
			? (parsed.providerIcons as Record<string, unknown>)
			: undefined;

	let map: Record<string, ProviderConfig>;
	if (
		parsed.providers &&
		typeof parsed.providers === "object" &&
		!Array.isArray(parsed.providers)
	) {
		map = parsed.providers as Record<string, ProviderConfig>;
	} else if (typeof parsed.baseUrl === "string" || Array.isArray(parsed.models)) {
		const name =
			(typeof parsed.name === "string" && parsed.name.trim()) ||
			fallbackName?.trim() ||
			"imported-provider";
		const { name: _ignored, ...rest } = parsed;
		map = { [name]: rest as ProviderConfig };
	} else {
		throw new Error(
			'YAML must contain either a top-level "providers:" mapping or a single provider definition with "baseUrl".',
		);
	}

	const entries: ParsedImportEntry[] = [];
	for (const [name, rawCfg] of Object.entries(map)) {
		if (!rawCfg || typeof rawCfg !== "object" || Array.isArray(rawCfg)) {
			throw new Error(`Provider "${name}" must be a YAML mapping.`);
		}
		const config = structuredClone(rawCfg);
		const rawKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
		const isPlaceholder = rawKey === "YOUR_API_KEY" || rawKey === "REDACTED";
		const needsApiKey =
			config.auth !== "none" &&
			config.auth !== "oauth" &&
			(!rawKey || isPlaceholder);

		if (isPlaceholder) {
			delete config.apiKey;
		}

		// 若导入配置里的 discovery.type 不在已知列表，不做硬拒以兼容未来扩展
		if (
			config.discovery &&
			typeof config.discovery.type === "string" &&
			!SUPPORTED_DISCOVERY_TYPES.includes(config.discovery.type)
		) {
			// 保留未知 discovery.type，交给 omp 校验
		}

		const rawIcon = rawIcons?.[name];
		const icon = typeof rawIcon === "string" && rawIcon.trim() ? rawIcon.trim() : undefined;
		entries.push({ name, config, needsApiKey, ...(icon ? { icon } : {}) });
	}

	if (entries.length === 0) {
		throw new Error("No providers found in the imported YAML.");
	}

	return entries;
}
