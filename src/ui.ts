// /provider 交互式界面（基于 omp 原生 ctx.ui 对话框，兼容普通终端与 Tern 原生界面）

import {
	describeProviderIcon,
	hasBuiltInTernLogo,
	inferProviderIcon,
	normalizeIconValue,
	POPULAR_PROVIDER_LOGOS,
	TERN_GENERIC_ICONS,
	TERN_PROVIDER_LOGOS,
} from "./icons.ts";
import { resolveConfigPath, resolveModelsPath } from "./paths.ts";
import { probeProvider } from "./probe.ts";
import {
	classifyApiKey,
	maskSecret,
	normalizeKeyInput,
	resolveApiKeyValue,
} from "./secrets.ts";
import {
	autoMatchProviderIcons,
	exportProvidersYaml,
	isValidHttpUrl,
	isValidProviderName,
	parseImportedProvidersYaml,
	readModelRoles,
	readModelsFile,
	renameProviderIcon,
	resetModelMetadataToCatalog,
	saveAndVerifyModels,
	withProviderIcon,
	writeModelRoleToConfig,
} from "./store.ts";
import {
	buildModelEntryFromProbe,
	COMMON_COMPAT_BOOLEANS,
	COMMON_MODEL_ROLES,
	PROVIDER_TEMPLATES,
	SUPPORTED_CHAT_APIS,
	SUPPORTED_DISCOVERY_TYPES,
	SUPPORTED_THINKING_MODES,
} from "./templates.ts";
import type {
	AuthMode,
	ModelEntry,
	ModelsFileConfig,
	OmpCommandContext,
	OmpExtensionApi,
	ProbeModel,
	ProviderConfig,
	ThinkingEffort,
	ThinkingMode,
} from "./types.ts";
import { parseYaml, stringifyYaml } from "./yaml.ts";

function formatProviderRow(
	name: string,
	provider: ProviderConfig,
	loadedCounts: Map<string, number>,
): string {
	const keyInfo = classifyApiKey(provider);
	const configuredCount = Array.isArray(provider.models) ? provider.models.length : 0;
	const loadedCount = loadedCounts.get(name) ?? 0;
	const modelSummary =
		configuredCount > 0
			? `${configuredCount} models`
			: loadedCount > 0
				? `${loadedCount} discovered`
				: provider.discovery
					? `discovery:${provider.discovery.type}`
					: "0 models";
	const api = provider.api ?? "per-model";
	const url = provider.baseUrl ?? "(no baseUrl)";
	return `${name}  [${api} | ${modelSummary} | ${keyInfo.display}]  ${url}`;
}

function getLoadedModelCounts(ctx: OmpCommandContext): Map<string, number> {
	const counts = new Map<string, number>();
	const all = ctx.modelRegistry?.getAll?.("all") ?? [];
	for (const model of all) {
		counts.set(model.provider, (counts.get(model.provider) ?? 0) + 1);
	}
	return counts;
}

// 持久化 models.yml 并刷新注册表，自动处理错误提示与警告
async function commitModels(
	ctx: OmpCommandContext,
	modelsPath: string,
	nextData: ModelsFileConfig,
	verifyProvider?: string,
	successMessage?: string,
): Promise<boolean> {
	try {
		const res = await saveAndVerifyModels(modelsPath, nextData, {
			modelRegistry: ctx.modelRegistry,
			verifyProvider,
		});
		if (successMessage) {
			ctx.ui.notify(successMessage, "info");
		}
		for (const warning of res.warnings) {
			ctx.ui.notify(warning, "warning");
		}
		return true;
	} catch (err) {
		ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
		return false;
	}
}

// 原生 checkbox 多选模型（支持筛选、全选、清空、手动追加）
async function pickModelsCheckbox(
	ctx: OmpCommandContext,
	title: string,
	remoteModels: ProbeModel[],
	initiallySelectedIds: Set<string>,
): Promise<ProbeModel[] | undefined> {
	const byId = new Map<string, ProbeModel>();
	for (const m of remoteModels) {
		byId.set(m.id, m);
	}
	for (const id of initiallySelectedIds) {
		if (!byId.has(id)) {
			byId.set(id, { id });
		}
	}

	const selected = new Set<string>(initiallySelectedIds);
	let filter = "";
	let cursorIndex = 0;

	while (true) {
		const allList = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
		const filtered = filter
			? allList.filter(
					(m) =>
						m.id.toLowerCase().includes(filter.toLowerCase()) ||
						(m.name && m.name.toLowerCase().includes(filter.toLowerCase())),
				)
			: allList;

		const modelLabels = filtered.map((m) => {
			const meta: string[] = [];
			if (m.contextWindow) meta.push(`${Math.round(m.contextWindow / 1000)}k ctx`);
			if (m.input?.includes("image")) meta.push("image");
			if (m.reasoning) meta.push("reasoning");
			return meta.length > 0 ? `${m.id}  (${meta.join(", ")})` : m.id;
		});

		const checkedIndices: number[] = [];
		filtered.forEach((m, idx) => {
			if (selected.has(m.id)) checkedIndices.push(idx);
		});

		const confirmAction = `Confirm (${selected.size} selected)`;
		const filterAction = filter ? `Filter: "${filter}" (click to change/clear)` : "Filter models…";
		const selectAllAction = filter ? "Select all shown" : "Select all";
		const clearAllAction = filter ? "Clear all shown" : "Clear all";
		const addManualAction = "+ Add model ID manually…";
		const cancelAction = "Cancel";

		const options = [
			...modelLabels,
			confirmAction,
			filterAction,
			selectAllAction,
			clearAllAction,
			addManualAction,
			cancelAction,
		];

		const header = filter
			? `${title} — ${filtered.length}/${allList.length} shown, ${selected.size} selected`
			: `${title} — ${allList.length} models, ${selected.size} selected`;

		const choice = await ctx.ui.select(header, options, {
			initialIndex: Math.min(cursorIndex, options.length - 1),
			selectionMarker: "checkbox",
			checkedIndices,
			markableCount: modelLabels.length,
			helpText: "Enter to toggle a model, or pick Confirm at the bottom",
		});

		if (choice === undefined || choice === cancelAction) {
			return undefined;
		}
		if (choice === confirmAction) {
			return [...selected]
				.sort((a, b) => a.localeCompare(b))
				.map((id) => byId.get(id) ?? { id });
		}
		if (choice === filterAction) {
			const nextFilter = await ctx.ui.input(
				"Filter models (leave empty to clear)",
				filter || "e.g. claude, gpt, gemini",
			);
			if (nextFilter !== undefined) {
				filter = nextFilter.trim();
				cursorIndex = 0;
			}
			continue;
		}
		if (choice === selectAllAction) {
			for (const m of filtered) selected.add(m.id);
			cursorIndex = modelLabels.length;
			continue;
		}
		if (choice === clearAllAction) {
			for (const m of filtered) selected.delete(m.id);
			cursorIndex = 0;
			continue;
		}
		if (choice === addManualAction) {
			const manualId = await ctx.ui.input("Model ID", "e.g. gpt-5.2 or deepseek-reasoner");
			const trimmed = manualId?.trim();
			if (trimmed) {
				if (!byId.has(trimmed)) byId.set(trimmed, { id: trimmed });
				selected.add(trimmed);
			}
			continue;
		}

		const pickedIdx = modelLabels.indexOf(choice);
		if (pickedIdx >= 0 && pickedIdx < filtered.length) {
			const id = filtered[pickedIdx]!.id;
			if (selected.has(id)) selected.delete(id);
			else selected.add(id);
			cursorIndex = pickedIdx;
		}
	}
}

// ===== 引导输入辅助 =====

async function promptAuthAndKey(
	ctx: OmpCommandContext,
	defaultAuth: AuthMode,
	currentKey?: string,
): Promise<{ auth: AuthMode; apiKey?: string } | undefined> {
	const authOptions = [
		"API Key (literal, $ENV_VAR, or !command)",
		"None (keyless local server)",
		"OAuth (use stored OAuth credentials)",
	];
	const initialIndex = defaultAuth === "none" ? 1 : defaultAuth === "oauth" ? 2 : 0;
	const pickedAuth = await ctx.ui.select("Authentication mode", authOptions, {
		initialIndex,
	});
	if (pickedAuth === undefined) return undefined;

	if (pickedAuth === authOptions[1]) {
		return { auth: "none", apiKey: undefined };
	}
	if (pickedAuth === authOptions[2]) {
		return { auth: "oauth", apiKey: undefined };
	}

	const keyHint = currentKey
		? "Leave empty to keep current key, or enter new key / $ENV_VAR / !command"
		: "sk-… / $MY_API_KEY / !command";
	const rawKey = await ctx.ui.input("API Key", keyHint, { secret: true });
	if (rawKey === undefined) return undefined;

	const normalized = normalizeKeyInput(rawKey);
	if (!normalized) {
		if (currentKey) {
			return { auth: "apiKey", apiKey: currentKey };
		}
		ctx.ui.notify("API key cannot be empty for apiKey authentication.", "warning");
		return undefined;
	}

	return { auth: "apiKey", apiKey: normalized };
}

// ===== 新增 Provider 向导 =====

async function runAddProviderWizard(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	modelsPath: string,
): Promise<void> {
	const templateLabels = PROVIDER_TEMPLATES.map(
		(t) => `${t.label} — ${t.description}`,
	);
	const pickedTemplateLabel = await ctx.ui.select("Choose a provider template", templateLabels);
	if (pickedTemplateLabel === undefined) return;
	const template = PROVIDER_TEMPLATES[templateLabels.indexOf(pickedTemplateLabel)];
	if (!template) return;

	const { data } = await readModelsFile(modelsPath);
	const providers = data.providers ?? {};

	// 1. Provider 名称
	let name = "";
	while (true) {
		const rawName = await ctx.ui.input("Provider ID", template.defaultName);
		if (rawName === undefined) return;
		const candidate = rawName.trim() || template.defaultName;
		if (!isValidProviderName(candidate)) {
			ctx.ui.notify(
				'Invalid ID: use letters, digits, ".", "_", or "-" (must start with letter/digit).',
				"warning",
			);
			continue;
		}
		if (providers[candidate]) {
			ctx.ui.notify(`Provider "${candidate}" already exists.`, "warning");
			continue;
		}
		name = candidate;
		break;
	}

	// 2. Base URL
	let baseUrl = "";
	while (true) {
		const rawUrl = await ctx.ui.input("Base URL", template.defaultBaseUrl);
		if (rawUrl === undefined) return;
		const candidate = (rawUrl.trim() || template.defaultBaseUrl).replace(/\/+$/, "");
		if (!isValidHttpUrl(candidate)) {
			ctx.ui.notify("Please enter a valid http:// or https:// URL.", "warning");
			continue;
		}
		baseUrl = candidate;
		break;
	}

	// 3. API 协议（Custom 模板必选，其他模板默认带出也可修改）
	let api = template.api;
	if (template.id === "custom") {
		const pickedApi = await ctx.ui.select("API protocol", [...SUPPORTED_CHAT_APIS]);
		if (pickedApi === undefined) return;
		api = pickedApi;
	}

	// 4. 认证方式与 API Key
	const authRes = await promptAuthAndKey(ctx, template.auth);
	if (!authRes) return;

	const newProvider: ProviderConfig = {
		baseUrl,
		api,
	};
	if (authRes.auth === "none") {
		newProvider.auth = "none";
	} else if (authRes.auth === "oauth") {
		newProvider.auth = "oauth";
	} else if (authRes.apiKey) {
		newProvider.apiKey = authRes.apiKey;
		if (api === "anthropic-messages") {
			newProvider.auth = "apiKey";
		}
	}
	if (template.authHeader !== undefined && authRes.auth === "apiKey") {
		newProvider.authHeader = template.authHeader;
	}
	if (template.type) {
		newProvider.type = template.type;
	}
	if (template.discovery) {
		newProvider.discovery = { ...template.discovery };
	}
	if (template.compat) {
		newProvider.compat = { ...template.compat };
	}

	// 5. 测试连通性并拉取远端模型
	const shouldProbe = await ctx.ui.confirm(
		"Fetch models?",
		`Test connection to ${baseUrl} and fetch available models now?`,
	);

	let selectedModels: ModelEntry[] = [];
	if (shouldProbe) {
		ctx.ui.notify(`Probing ${baseUrl}…`, "info");
		const probe = await probeProvider(newProvider);
		if (probe.ok) {
			ctx.ui.notify(
				`Connected (${probe.status}, ${probe.latencyMs} ms) — found ${probe.models.length} models.`,
				"info",
			);
			if (probe.models.length > 0) {
				const picked = await pickModelsCheckbox(
					ctx,
					`Select models for ${name}`,
					probe.models,
					new Set(),
				);
				if (picked === undefined) return;
				selectedModels = picked.map(buildModelEntryFromProbe);
			}
		} else {
			ctx.ui.notify(`Connection probe failed: ${probe.error}`, "warning");
			const keepGoing = await ctx.ui.confirm(
				"Continue anyway?",
				"Save this provider without fetched models (you can add model IDs manually)?",
			);
			if (!keepGoing) return;
		}
	}

	// 6. 若未选中任何模型且无 discovery，引导手动输入至少一个模型 ID
	if (selectedModels.length === 0) {
		const rawIds = await ctx.ui.input(
			"Model IDs (comma-separated, optional if using discovery)",
			"e.g. gpt-5.2, deepseek-chat",
		);
		if (rawIds === undefined) return;
		const manualIds = rawIds
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		selectedModels = [...new Set(manualIds)].map((id) =>
			buildModelEntryFromProbe({ id }),
		);
	}

	if (selectedModels.length > 0) {
		newProvider.models = selectedModels;
		// 已明确勾选或指定静态模型，关闭自动全量发现以避免未选模型进入列表
		delete newProvider.discovery;
	}

	let nextData: ModelsFileConfig = {
		...data,
		providers: {
			...providers,
			[name]: newProvider,
		},
	};

	// 若自定义名称未命中 Tern 内置 Logo，自动写入最匹配的 providerIcons 条目
	let inferredIcon: string | undefined;
	if (!hasBuiltInTernLogo(name)) {
		inferredIcon = inferProviderIcon(name, newProvider, template.defaultIcon);
		if (inferredIcon) {
			nextData = withProviderIcon(nextData, name, inferredIcon);
		}
	}

	const saved = await commitModels(
		ctx,
		modelsPath,
		nextData,
		name,
		inferredIcon
			? `Saved provider "${name}" (${selectedModels.length} static models, icon: ${inferredIcon}).`
			: `Saved provider "${name}" (${selectedModels.length} static models).`,
	);
	if (!saved) return;

	// 询问是否立即切换到第一个模型
	if (selectedModels.length > 0) {
		const firstId = selectedModels[0]!.id;
		const selector = `${name}/${firstId}`;
		const switchNow = await ctx.ui.confirm(
			"Switch model?",
			`Switch the active session model to ${selector} now?`,
		);
		if (switchNow) {
			await switchActiveModel(pi, ctx, selector);
		}
	}
}

// ===== 切换模型与分配角色 =====

async function switchActiveModel(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	selector: string,
): Promise<boolean> {
	const target =
		ctx.models?.resolve(selector) ??
		ctx.modelRegistry
			?.getAll?.("all")
			?.find((m) => `${m.provider}/${m.id}` === selector);
	if (!target) {
		ctx.ui.notify(`Model "${selector}" not found in registry.`, "warning");
		return false;
	}
	const ok = await pi.setModel(target);
	if (ok) {
		ctx.ui.notify(`Active model switched to ${selector}.`, "info");
	} else {
		ctx.ui.notify(
			`Failed to switch to ${selector}: credential could not be resolved.`,
			"error",
		);
	}
	return ok;
}

async function assignRoleInteractive(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	selector: string,
): Promise<void> {
	const configPath = resolveConfigPath({ ctx });
	const currentRoles = await readModelRoles(configPath);
	const options = [
		...COMMON_MODEL_ROLES.map((role) => {
			const existing = currentRoles[role];
			return existing ? `${role}  (current: ${existing})` : role;
		}),
		"Custom role name…",
	];

	const choice = await ctx.ui.select(`Assign ${selector} to role`, options);
	if (choice === undefined) return;

	let roleName = "";
	if (choice === options[options.length - 1]) {
		const input = await ctx.ui.input("Role name", "e.g. review");
		if (!input?.trim()) return;
		roleName = input.trim();
	} else {
		roleName = COMMON_MODEL_ROLES[options.indexOf(choice)] ?? "";
	}
	if (!roleName) return;

	if (typeof pi.pi?.settings?.setModelRole === "function") {
		pi.pi.settings.setModelRole(roleName, selector);
	} else {
		await writeModelRoleToConfig(configPath, roleName, selector);
	}
	ctx.ui.notify(`Role "${roleName}" set to ${selector}.`, "info");
}

// ===== 单个模型元数据编辑 =====

const VALID_THINKING_EFFORTS = new Set<string>([
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
	"persistent",
]);

function formatEffectiveThinking(
	configured: ModelEntry["thinking"],
	liveThinking: unknown,
): string {
	if (configured) {
		return `${configured.mode}: ${configured.efforts.join(",")} (custom)`;
	}
	if (Array.isArray(liveThinking) && liveThinking.length > 0) {
		return `${liveThinking.join(",")} (catalog)`;
	}
	if (
		liveThinking &&
		typeof liveThinking === "object" &&
		Array.isArray((liveThinking as { efforts?: unknown }).efforts)
	) {
		const t = liveThinking as { mode?: string; efforts: string[] };
		const label = t.mode ? `${t.mode}: ${t.efforts.join(",")}` : t.efforts.join(",");
		return `${label} (catalog)`;
	}
	return "inherit (catalog)";
}

function hasCustomModelMetadata(model: ModelEntry): boolean {
	return (
		model.name !== undefined ||
		model.contextWindow !== undefined ||
		model.maxContextWindow !== undefined ||
		model.maxTokens !== undefined ||
		model.input !== undefined ||
		model.reasoning !== undefined ||
		model.thinking !== undefined ||
		model.cost !== undefined
	);
}

async function manageSingleModel(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	modelsPath: string,
	providerName: string,
	modelId: string,
): Promise<void> {
	while (true) {
		const { data } = await readModelsFile(modelsPath);
		const provider = data.providers?.[providerName];
		const models = provider?.models ?? [];
		const idx = models.findIndex((m) => m.id === modelId);
		if (!provider || idx < 0) return;
		const model = models[idx]!;
		const selector = `${providerName}/${model.id}`;
		const live = ctx.modelRegistry
			?.getAll?.("all")
			?.find((m) => m.provider === providerName && m.id === model.id);

		const effCtx = model.contextWindow ?? live?.contextWindow;
		const effMaxOut = model.maxTokens ?? live?.maxTokens;
		const effInput = model.input ?? live?.input ?? ["text"];
		const effReasoning = model.reasoning ?? live?.reasoning;

		const summary = [
			`ctx:${effCtx ?? "-"}`,
			`maxOut:${effMaxOut ?? "-"}`,
			`input:${effInput.join("+")}`,
			`reasoning:${effReasoning ? "on" : "off"}`,
		].join(" | ");

		const ctxLabel =
			model.contextWindow !== undefined
				? `${model.contextWindow} (custom)`
				: live?.contextWindow !== undefined
					? `${live.contextWindow} (catalog)`
					: "inherit";
		const maxOutLabel =
			model.maxTokens !== undefined
				? `${model.maxTokens} (custom)`
				: live?.maxTokens !== undefined
					? `${live.maxTokens} (catalog)`
					: "inherit";
		const inputLabel =
			model.input !== undefined
				? `${model.input.join(", ")} (custom)`
				: live?.input !== undefined
					? `${live.input.join(", ")} (catalog)`
					: "inherit";
		const reasoningLabel =
			model.reasoning !== undefined
				? `${model.reasoning} (custom)`
				: live?.reasoning !== undefined
					? `${live.reasoning} (catalog)`
					: "inherit";
		const thinkingLabel = formatEffectiveThinking(model.thinking, live?.thinking);
		const pricingLabel = model.cost
			? `in:${model.cost.input} out:${model.cost.output} (custom)`
			: live?.cost
				? `in:${live.cost.input} out:${live.cost.output} (catalog)`
				: "inherit";

		const resetAction = "Reset metadata to omp catalog defaults";
		const hasOverrides = hasCustomModelMetadata(model);

		const actions = [
			"Switch active model to this",
			"Assign model role (default / smol / slow / plan…)",
			`Context window (${ctxLabel})`,
			`Max output tokens (${maxOutLabel})`,
			`Input modalities (${inputLabel})`,
			`Reasoning (${reasoningLabel})`,
			`Thinking config (${thinkingLabel})`,
			`Pricing (${pricingLabel})`,
			...(hasOverrides ? [resetAction] : []),
			"Edit raw model YAML",
			"Remove model",
			"Back",
		];

		const choice = await ctx.ui.select(`${selector}  [${summary}]`, actions);
		if (choice === undefined || choice === "Back") return;

		const updateModel = async (updated: ModelEntry, msg: string): Promise<void> => {
			const nextModels = [...models];
			nextModels[idx] = updated;
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: {
						...provider,
						models: nextModels,
					},
				},
			};
			await commitModels(ctx, modelsPath, nextData, providerName, msg);
		};

		if (choice === actions[0]) {
			await switchActiveModel(pi, ctx, selector);
			continue;
		}
		if (choice === actions[1]) {
			await assignRoleInteractive(pi, ctx, selector);
			continue;
		}
		if (choice === actions[2]) {
			const raw = await ctx.ui.input(
				"Context window in tokens (leave empty to inherit from omp catalog)",
				effCtx ? String(effCtx) : "e.g. 200000",
			);
			if (raw === undefined) continue;
			if (!raw.trim()) {
				const { contextWindow: _cw, ...rest } = model;
				await updateModel(rest, "Reset contextWindow to inherit from omp catalog.");
				continue;
			}
			const n = Number(raw.trim());
			if (!Number.isFinite(n) || n <= 0) {
				ctx.ui.notify("Enter a positive number.", "warning");
				continue;
			}
			await updateModel({ ...model, contextWindow: Math.floor(n) }, `Updated contextWindow=${Math.floor(n)}.`);
			continue;
		}
		if (choice === actions[3]) {
			const raw = await ctx.ui.input(
				"Max output tokens (leave empty to inherit from omp catalog)",
				effMaxOut ? String(effMaxOut) : "e.g. 65536",
			);
			if (raw === undefined) continue;
			if (!raw.trim()) {
				const { maxTokens: _mt, ...rest } = model;
				await updateModel(rest, "Reset maxTokens to inherit from omp catalog.");
				continue;
			}
			const n = Number(raw.trim());
			if (!Number.isFinite(n) || n <= 0) {
				ctx.ui.notify("Enter a positive number.", "warning");
				continue;
			}
			await updateModel({ ...model, maxTokens: Math.floor(n) }, `Updated maxTokens=${Math.floor(n)}.`);
			continue;
		}
		if (choice === actions[4]) {
			const modChoice = await ctx.ui.select("Supported input modalities", [
				"Inherit from omp catalog",
				"text + image",
				"text only",
			]);
			if (!modChoice) continue;
			if (modChoice === "Inherit from omp catalog") {
				const { input: _in, ...rest } = model;
				await updateModel(rest, "Reset input modalities to inherit from omp catalog.");
				continue;
			}
			const nextInput = modChoice === "text + image" ? ["text", "image"] : ["text"];
			await updateModel({ ...model, input: nextInput }, `Updated input=${nextInput.join("+")}.`);
			continue;
		}
		if (choice === actions[5]) {
			const picked = await ctx.ui.select("Reasoning capability", [
				"Inherit from omp catalog",
				"true",
				"false",
			]);
			if (!picked) continue;
			if (picked === "Inherit from omp catalog") {
				const { reasoning: _r, ...rest } = model;
				await updateModel(rest, "Reset reasoning to inherit from omp catalog.");
				continue;
			}
			const nextReasoning = picked === "true";
			await updateModel({ ...model, reasoning: nextReasoning }, `reasoning set to ${nextReasoning}.`);
			continue;
		}
		if (choice === actions[6]) {
			const modeOptions = [
				"Inherit from omp catalog",
				...SUPPORTED_THINKING_MODES,
				"Disable thinking",
			];
			const pickedMode = await ctx.ui.select("Thinking mode", modeOptions);
			if (!pickedMode) continue;
			if (pickedMode === "Inherit from omp catalog") {
				const { thinking: _removed, ...rest } = model;
				await updateModel(rest, "Reset thinking config to inherit from omp catalog.");
				continue;
			}
			if (pickedMode === "Disable thinking") {
				const { thinking: _removed, ...rest } = model;
				await updateModel({ ...rest, reasoning: false }, "Disabled thinking for this model.");
				continue;
			}
			const defaultEfforts = model.thinking?.efforts?.join(", ") ?? "low, medium, high";
			const rawEfforts = await ctx.ui.input(
				"Efforts (comma-separated: minimal, low, medium, high, xhigh, max)",
				defaultEfforts,
			);
			if (rawEfforts === undefined) continue;
			const efforts = (rawEfforts.trim() || defaultEfforts)
				.split(",")
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean);
			const invalid = efforts.filter((e) => !VALID_THINKING_EFFORTS.has(e));
			if (efforts.length === 0 || invalid.length > 0) {
				ctx.ui.notify(
					invalid.length > 0
						? `Invalid effort level(s): ${invalid.join(", ")}.`
						: "At least one effort level is required.",
					"warning",
				);
				continue;
			}
			await updateModel(
				{
					...model,
					reasoning: true,
					thinking: {
						...(model.thinking ?? {}),
						mode: pickedMode as ThinkingMode,
						efforts: efforts as ThinkingEffort[],
					},
				},
				`Updated thinking (${pickedMode}).`,
			);
			continue;
		}
		if (choice === actions[7]) {
			const current = model.cost;
			const placeholder = current
				? `${current.input}, ${current.output}, ${current.cacheRead ?? 0}, ${current.cacheWrite ?? 0}`
				: "input, output, cacheRead, cacheWrite (per 1M tokens)";
			const raw = await ctx.ui.input(
				"Cost per 1M tokens: input, output[, cacheRead[, cacheWrite]] (empty to inherit)",
				placeholder,
			);
			if (raw === undefined) continue;
			if (!raw.trim()) {
				const { cost: _removed, ...rest } = model;
				await updateModel(rest, "Reset pricing to inherit from omp catalog.");
				continue;
			}
			const rawParts = raw
				.split(",")
				.map((s) => s.trim())
				.filter((s) => s.length > 0);
			const parts = rawParts.map((s) => Number(s));
			if (
				parts.length < 2 ||
				parts.length > 4 ||
				parts.some((n) => !Number.isFinite(n) || n < 0)
			) {
				ctx.ui.notify(
					"Enter 2 to 4 non-negative numbers: input, output[, cacheRead[, cacheWrite]].",
					"warning",
				);
				continue;
			}
			const cost = {
				input: parts[0]!,
				output: parts[1]!,
				...(parts[2] !== undefined ? { cacheRead: parts[2] } : {}),
				...(parts[3] !== undefined ? { cacheWrite: parts[3] } : {}),
			};
			await updateModel({ ...model, cost }, "Updated pricing.");
			continue;
		}
		if (choice === resetAction) {
			await updateModel(
				resetModelMetadataToCatalog(model),
				`Reset "${model.id}" metadata to inherit from omp catalog.`,
			);
			continue;
		}
		if (choice === "Edit raw model YAML") {
			const edited = await ctx.ui.editor(
				`Edit model YAML (${selector})`,
				stringifyYaml(model),
			);
			if (edited === undefined) continue;
			try {
				const parsed = parseYaml<ModelEntry>(edited);
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
					throw new Error("Model YAML must be a mapping.");
				}
				const nextId = typeof parsed.id === "string" ? parsed.id.trim() : "";
				if (!nextId) throw new Error("Model id is required.");
				await updateModel(parsed, `Updated model "${nextId}".`);
				modelId = nextId;
			} catch (err) {
				ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
			}
			continue;
		}
		if (choice === "Remove model") {
			const confirmed = await ctx.ui.confirm(
				"Remove model?",
				`Remove "${modelId}" from provider "${providerName}"?`,
			);
			if (!confirmed) continue;
			const nextModels = models.filter((m) => m.id !== modelId);
			const nextProvider: ProviderConfig = { ...provider };
			if (nextModels.length > 0) nextProvider.models = nextModels;
			else delete nextProvider.models;
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: nextProvider,
				},
			};
			await commitModels(ctx, modelsPath, nextData, providerName, `Removed model "${modelId}".`);
			return;
		}
	}
}

// ===== Provider 模型列表管理 =====

async function manageProviderModels(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	modelsPath: string,
	providerName: string,
): Promise<void> {
	while (true) {
		const { data } = await readModelsFile(modelsPath);
		const provider = data.providers?.[providerName];
		if (!provider) return;
		const models = provider.models ?? [];
		const liveById = new Map(
			(ctx.modelRegistry?.getAll?.("all") ?? [])
				.filter((m) => m.provider === providerName)
				.map((m) => [m.id, m]),
		);

		const rows = models.map((m) => {
			const live = liveById.get(m.id);
			const meta: string[] = [];
			const ctxWin = m.contextWindow ?? live?.contextWindow;
			const input = m.input ?? live?.input;
			const reasoning = m.reasoning ?? live?.reasoning;
			if (ctxWin) meta.push(`${Math.round(ctxWin / 1000)}k`);
			if (input?.includes("image")) meta.push("vision");
			if (reasoning) meta.push("reasoning");
			return meta.length > 0 ? `${m.id}  [${meta.join(", ")}]` : m.id;
		});

		const addAction = "+ Add model manually…";
		const disableDiscoveryAction =
			provider.discovery && models.length > 0
				? `Disable auto-discovery (currently loading extra remote models)`
				: undefined;
		const overriddenCount = models.filter(hasCustomModelMetadata).length;
		const resetAllMetaAction =
			overriddenCount > 0
				? `Reset metadata to omp catalog defaults (${overriddenCount} model(s))`
				: undefined;
		const backAction = "Back";
		const choice = await ctx.ui.select(
			`${providerName} — Models (${models.length})`,
			[
				...rows,
				addAction,
				...(disableDiscoveryAction ? [disableDiscoveryAction] : []),
				...(resetAllMetaAction ? [resetAllMetaAction] : []),
				backAction,
			],
		);
		if (choice === undefined || choice === backAction) return;

		if (choice === addAction) {
			const rawId = await ctx.ui.input("Model ID", "e.g. gpt-5.2");
			const id = rawId?.trim();
			if (!id) continue;
			if (models.some((m) => m.id === id)) {
				ctx.ui.notify(`Model "${id}" already exists in "${providerName}".`, "warning");
				continue;
			}
			const nextEntry = buildModelEntryFromProbe({ id });
			const nextProvider: ProviderConfig = {
				...provider,
				models: [...models, nextEntry],
			};
			// 手动维护静态模型列表时关闭自动发现，避免未选模型进入列表
			delete nextProvider.discovery;
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: nextProvider,
				},
			};
			const ok = await commitModels(ctx, modelsPath, nextData, providerName, `Added model "${id}".`);
			if (ok) {
				await manageSingleModel(pi, ctx, modelsPath, providerName, id);
			}
			continue;
		}

		if (disableDiscoveryAction && choice === disableDiscoveryAction) {
			const nextProvider: ProviderConfig = { ...provider };
			delete nextProvider.discovery;
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: nextProvider,
				},
			};
			await commitModels(
				ctx,
				modelsPath,
				nextData,
				providerName,
				`Disabled auto-discovery for "${providerName}"; only configured models will be listed.`,
			);
			continue;
		}

		if (resetAllMetaAction && choice === resetAllMetaAction) {
			const nextModels = models.map(resetModelMetadataToCatalog);
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: {
						...provider,
						models: nextModels,
					},
				},
			};
			await commitModels(
				ctx,
				modelsPath,
				nextData,
				providerName,
				`Reset metadata for ${overriddenCount} model(s) in "${providerName}" to inherit from omp catalog.`,
			);
			continue;
		}

		const idx = rows.indexOf(choice);
		if (idx >= 0 && models[idx]) {
			await manageSingleModel(pi, ctx, modelsPath, providerName, models[idx]!.id);
		}
	}
}

// ===== 编辑 Provider 连接、认证、Headers 与 Compat =====

async function editProviderConnection(
	ctx: OmpCommandContext,
	modelsPath: string,
	providerName: string,
): Promise<void> {
	while (true) {
		const { data } = await readModelsFile(modelsPath);
		const provider = data.providers?.[providerName];
		if (!provider) return;
		const keyInfo = classifyApiKey(provider);

		const actions: string[] = [
			`Base URL: ${provider.baseUrl ?? "(unset)"}`,
			`API protocol: ${provider.api ?? "(per-model)"}`,
			`API Key / auth: ${keyInfo.display}`,
			`authHeader: ${provider.authHeader === true ? "true" : provider.authHeader === false ? "false" : "(default)"}`,
			`Discovery: ${provider.discovery?.type ?? "off"}`,
			`Headers (${Object.keys(provider.headers ?? {}).length})`,
			`Compat options (${Object.keys(provider.compat ?? {}).length})`,
		];
		const migrateAction = "Migrate !command key to literal key in models.yml";
		if (keyInfo.kind === "command") {
			actions.push(migrateAction);
		}
		actions.push("Back");

		const choice = await ctx.ui.select(`Connection & auth — ${providerName}`, actions);
		if (choice === undefined || choice === "Back") return;

		const saveProvider = async (nextProvider: ProviderConfig, msg: string): Promise<void> => {
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: nextProvider,
				},
			};
			await commitModels(ctx, modelsPath, nextData, providerName, msg);
		};

		if (choice === actions[0]) {
			const edited = await ctx.ui.editor("Base URL", provider.baseUrl ?? "https://");
			if (edited === undefined) continue;
			const nextUrl = edited.trim().replace(/\/+$/, "");
			if (!isValidHttpUrl(nextUrl)) {
				ctx.ui.notify("Please enter a valid http:// or https:// URL.", "warning");
				continue;
			}
			await saveProvider({ ...provider, baseUrl: nextUrl }, `Updated baseUrl to ${nextUrl}.`);
			continue;
		}
		if (choice === actions[1]) {
			const pickedApi = await ctx.ui.select("API protocol", [...SUPPORTED_CHAT_APIS], {
				initialIndex: Math.max(0, SUPPORTED_CHAT_APIS.indexOf(provider.api ?? "")),
			});
			if (!pickedApi) continue;
			await saveProvider({ ...provider, api: pickedApi }, `Updated api to ${pickedApi}.`);
			continue;
		}
		if (choice === actions[2]) {
			const authRes = await promptAuthAndKey(
				ctx,
				provider.auth ?? "apiKey",
				provider.apiKey,
			);
			if (!authRes) continue;
			const nextProvider: ProviderConfig = { ...provider };
			if (authRes.auth === "none") {
				nextProvider.auth = "none";
				delete nextProvider.apiKey;
			} else if (authRes.auth === "oauth") {
				nextProvider.auth = "oauth";
				delete nextProvider.apiKey;
			} else {
				nextProvider.apiKey = authRes.apiKey;
				if (nextProvider.auth === "none" || nextProvider.auth === "oauth") {
					nextProvider.auth = "apiKey";
				}
			}
			await saveProvider(nextProvider, `Updated credentials for "${providerName}".`);
			continue;
		}
		if (choice === actions[3]) {
			const picked = await ctx.ui.select("authHeader (inject Authorization: Bearer)", [
				"true",
				"false",
				"unset (default)",
			]);
			if (!picked) continue;
			const nextProvider: ProviderConfig = { ...provider };
			if (picked === "true") nextProvider.authHeader = true;
			else if (picked === "false") nextProvider.authHeader = false;
			else delete nextProvider.authHeader;
			await saveProvider(nextProvider, `Updated authHeader=${picked}.`);
			continue;
		}
		if (choice === actions[4]) {
			const opts = [...SUPPORTED_DISCOVERY_TYPES, "Disable discovery"];
			const picked = await ctx.ui.select("Runtime model discovery", opts, {
				initialIndex: Math.max(
					0,
					provider.discovery?.type
						? SUPPORTED_DISCOVERY_TYPES.indexOf(provider.discovery.type)
						: opts.length - 1,
				),
			});
			if (!picked) continue;
			const nextProvider: ProviderConfig = { ...provider };
			if (picked === "Disable discovery") {
				delete nextProvider.discovery;
			} else {
				nextProvider.discovery = { ...(provider.discovery ?? {}), type: picked };
			}
			await saveProvider(nextProvider, `Updated discovery=${picked}.`);
			continue;
		}
		if (choice === actions[5]) {
			const initialYaml =
				provider.headers && Object.keys(provider.headers).length > 0
					? stringifyYaml(provider.headers)
					: "# Key: Value pairs\n";
			const edited = await ctx.ui.editor(`Headers YAML — ${providerName}`, initialYaml);
			if (edited === undefined) continue;
			try {
				const parsed = parseYaml<Record<string, unknown>>(edited);
				if (parsed && (typeof parsed !== "object" || Array.isArray(parsed))) {
					throw new Error("Headers must be a YAML mapping of string values.");
				}
				const nextHeaders: Record<string, string> = {};
				for (const [k, v] of Object.entries(parsed ?? {})) {
					if (v !== undefined && v !== null) nextHeaders[k] = String(v);
				}
				const nextProvider: ProviderConfig = { ...provider };
				if (Object.keys(nextHeaders).length > 0) nextProvider.headers = nextHeaders;
				else delete nextProvider.headers;
				await saveProvider(nextProvider, `Updated headers (${Object.keys(nextHeaders).length}).`);
			} catch (err) {
				ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
			}
			continue;
		}
		if (choice === actions[6]) {
			await editCompatOptions(ctx, modelsPath, providerName);
			continue;
		}
		if (choice === migrateAction) {
			const resolved = await resolveApiKeyValue(provider);
			if (!resolved.ok || !resolved.value) {
				ctx.ui.notify(`Cannot migrate: ${resolved.error ?? "key resolved to empty."}`, "error");
				continue;
			}
			const confirmed = await ctx.ui.confirm(
				"Migrate command key?",
				`Replace !command with literal key (${maskSecret(resolved.value)}) in models.yml (chmod 600)?`,
			);
			if (!confirmed) continue;
			await saveProvider(
				{ ...provider, apiKey: resolved.value },
				`Migrated "${providerName}" to literal API key (${maskSecret(resolved.value)}).`,
			);
		}
	}
}

async function editCompatOptions(
	ctx: OmpCommandContext,
	modelsPath: string,
	providerName: string,
): Promise<void> {
	while (true) {
		const { data } = await readModelsFile(modelsPath);
		const provider = data.providers?.[providerName];
		if (!provider) return;
		const compat = { ...(provider.compat ?? {}) };

		const rows = COMMON_COMPAT_BOOLEANS.map((item) => {
			const val = compat[item.key];
			const state = val === true ? "true" : val === false ? "false" : "unset";
			return `${item.label}: ${state}  — ${item.defaultHint}`;
		});
		const rawAction = "Edit raw compat YAML…";
		const backAction = "Back";

		const choice = await ctx.ui.select(
			`Compat options — ${providerName}`,
			[...rows, rawAction, backAction],
		);
		if (choice === undefined || choice === backAction) return;

		const saveCompat = async (nextCompat: Record<string, unknown>, msg: string): Promise<void> => {
			const nextProvider: ProviderConfig = { ...provider };
			if (Object.keys(nextCompat).length > 0) nextProvider.compat = nextCompat;
			else delete nextProvider.compat;
			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: nextProvider,
				},
			};
			await commitModels(ctx, modelsPath, nextData, providerName, msg);
		};

		if (choice === rawAction) {
			const initial = Object.keys(compat).length > 0 ? stringifyYaml(compat) : "# e.g.\n# supportsDeveloperRole: false\n";
			const edited = await ctx.ui.editor(`Compat YAML — ${providerName}`, initial);
			if (edited === undefined) continue;
			try {
				const parsed = parseYaml<Record<string, unknown>>(edited);
				if (parsed && (typeof parsed !== "object" || Array.isArray(parsed))) {
					throw new Error("compat must be a YAML mapping.");
				}
				await saveCompat(parsed ?? {}, "Updated compat options.");
			} catch (err) {
				ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
			}
			continue;
		}

		const idx = rows.indexOf(choice);
		if (idx >= 0) {
			const spec = COMMON_COMPAT_BOOLEANS[idx]!;
			const cur = compat[spec.key];
			// 三态轮换：unset -> true -> false -> unset
			if (cur === undefined) compat[spec.key] = true;
			else if (cur === true) compat[spec.key] = false;
			else delete compat[spec.key];
			const label = compat[spec.key] === undefined ? "unset" : String(compat[spec.key]);
			await saveCompat(compat, `${spec.key} = ${label}`);
		}
	}
}

// ===== 设置 Tern Provider 图标（models.yml 根级 providerIcons）=====

async function editProviderIcon(
	ctx: OmpCommandContext,
	modelsPath: string,
	providerName: string,
): Promise<void> {
	while (true) {
		const { data } = await readModelsFile(modelsPath);
		const provider = data.providers?.[providerName];
		if (!provider) return;

		const currentIcon = data.providerIcons?.[providerName];
		const recommended = inferProviderIcon(providerName, provider);

		const autoAction = recommended
			? `Auto-match recommended (${recommended})`
			: undefined;
		const pickLogoAction = "Choose brand logo (provider:*)…";
		const pickGenericAction = "Choose generic Tern icon…";
		const customAction = "Enter custom icon name or image path…";
		const resetAction = "Reset to default";
		const backAction = "Back";

		const options: string[] = [];
		if (autoAction) options.push(autoAction);
		options.push(pickLogoAction, pickGenericAction, customAction);
		if (currentIcon) options.push(resetAction);
		options.push(backAction);

		const choice = await ctx.ui.select(
			`Tern icon — ${providerName} (${describeProviderIcon(providerName, currentIcon)})`,
			options,
		);
		if (choice === undefined || choice === backAction) return;

		const saveIcon = async (nextIcon: string | undefined, msg: string): Promise<void> => {
			const nextData = withProviderIcon(data, providerName, nextIcon);
			await commitModels(ctx, modelsPath, nextData, providerName, msg);
		};

		if (autoAction && choice === autoAction && recommended) {
			await saveIcon(recommended, `Set Tern icon for "${providerName}" to ${recommended}.`);
			return;
		}

		if (choice === pickLogoAction) {
			const popularSet = new Set<string>(POPULAR_PROVIDER_LOGOS);
			const restLogos = TERN_PROVIDER_LOGOS.filter((id) => !popularSet.has(id));
			const orderedLogos = [...POPULAR_PROVIDER_LOGOS, ...restLogos];
			const logoOptions = [
				"Filter logos…",
				...orderedLogos.map((id) => `provider:${id}`),
				"Back",
			];
			const picked = await ctx.ui.select(`Brand logos — ${providerName}`, logoOptions);
			if (!picked || picked === "Back") continue;

			if (picked === "Filter logos…") {
				const query = await ctx.ui.input("Search brand logo", "e.g. openai, codex, deepseek, claude");
				const q = query?.trim().toLowerCase();
				if (!q) continue;
				const matched = orderedLogos
					.filter((id) => id.includes(q))
					.map((id) => `provider:${id}`);
				if (matched.length === 0) {
					ctx.ui.notify(`No Tern brand logo matched "${q}".`, "warning");
					continue;
				}
				const pickedFiltered = await ctx.ui.select(
					`Matching logos (${matched.length})`,
					[...matched, "Back"],
				);
				if (!pickedFiltered || pickedFiltered === "Back") continue;
				await saveIcon(pickedFiltered, `Set Tern icon for "${providerName}" to ${pickedFiltered}.`);
				return;
			}

			await saveIcon(picked, `Set Tern icon for "${providerName}" to ${picked}.`);
			return;
		}

		if (choice === pickGenericAction) {
			const picked = await ctx.ui.select(
				`Generic Tern icons — ${providerName}`,
				[...TERN_GENERIC_ICONS, "Back"],
			);
			if (!picked || picked === "Back") continue;
			await saveIcon(picked, `Set Tern icon for "${providerName}" to ${picked}.`);
			return;
		}

		if (choice === customAction) {
			const raw = await ctx.ui.input(
				"Icon name or image path (relative to models.yml or ~)",
				currentIcon ?? recommended ?? "provider:openai",
			);
			if (raw === undefined) continue;
			const normalized = normalizeIconValue(raw);
			if (!normalized) {
				ctx.ui.notify("Icon value cannot be empty.", "warning");
				continue;
			}
			await saveIcon(normalized, `Set Tern icon for "${providerName}" to ${normalized}.`);
			return;
		}

		if (choice === resetAction) {
			await saveIcon(undefined, `Reset Tern icon for "${providerName}" to default.`);
			return;
		}
	}
}

// ===== 单个 Provider 详情页 =====

async function manageSingleProvider(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
	modelsPath: string,
	providerName: string,
): Promise<void> {
	while (true) {
		const { data } = await readModelsFile(modelsPath);
		const provider = data.providers?.[providerName];
		if (!provider) return;

		const keyInfo = classifyApiKey(provider);
		const staticCount = provider.models?.length ?? 0;
		const loadedCount = getLoadedModelCounts(ctx).get(providerName) ?? 0;
		const iconLabel = describeProviderIcon(providerName, data.providerIcons?.[providerName]);

		const actions = [
			"Test connection & latency",
			"Sync / pick models from remote",
			`Manage models (${staticCount} configured, ${loadedCount} loaded)`,
			"Edit connection, API key, headers & compat",
			`Set Tern icon (${iconLabel})`,
			"Switch active model from this provider",
			"Export provider (redacted YAML)",
			"Rename provider",
			"Delete provider",
			"Back",
		];

		const header = `${providerName}  [${provider.api ?? "per-model"} | ${keyInfo.display}]  ${provider.baseUrl ?? ""}`;
		const choice = await ctx.ui.select(header, actions);
		if (choice === undefined || choice === "Back") return;

		if (choice === actions[0]) {
			ctx.ui.notify(`Testing ${providerName}…`, "info");
			const res = await probeProvider(provider);
			if (res.ok) {
				ctx.ui.notify(
					`${providerName}: OK (HTTP ${res.status}, ${res.latencyMs} ms, ${res.models.length} remote models).`,
					"info",
				);
			} else {
				ctx.ui.notify(
					`${providerName}: FAILED (${res.latencyMs} ms) — ${res.error}`,
					"error",
				);
			}
			continue;
		}

		if (choice === actions[1]) {
			ctx.ui.notify(`Fetching models from ${provider.baseUrl ?? providerName}…`, "info");
			const res = await probeProvider(provider);
			if (!res.ok) {
				ctx.ui.notify(`Failed to fetch models: ${res.error}`, "error");
				continue;
			}
			const existingModels = provider.models ?? [];
			const existingById = new Map(existingModels.map((m) => [m.id, m]));
			const picked = await pickModelsCheckbox(
				ctx,
				`Sync models for ${providerName}`,
				res.models,
				new Set(existingById.keys()),
			);
			if (picked === undefined) continue;

			// 保留已有模型的自定义元数据，仅为新增模型生成最小条目（继承 omp 内置目录元数据）
			const merged: ModelEntry[] = picked.map(
				(pm) => existingById.get(pm.id) ?? buildModelEntryFromProbe(pm),
			);
			const hadDiscovery = Boolean(provider.discovery);
			const nextProvider: ProviderConfig = { ...provider };
			if (merged.length > 0) {
				nextProvider.models = merged;
				// 显式挑选静态模型列表时关闭自动全量发现，防止未选模型继续出现在列表
				delete nextProvider.discovery;
			} else {
				delete nextProvider.models;
			}

			const nextData: ModelsFileConfig = {
				...data,
				providers: {
					...(data.providers ?? {}),
					[providerName]: nextProvider,
				},
			};
			await commitModels(
				ctx,
				modelsPath,
				nextData,
				providerName,
				hadDiscovery && merged.length > 0
					? `Synced "${providerName}": ${merged.length} model(s) saved (disabled auto-discovery).`
					: `Synced "${providerName}": ${merged.length} model(s) saved.`,
			);
			continue;
		}

		if (choice === actions[2]) {
			await manageProviderModels(pi, ctx, modelsPath, providerName);
			continue;
		}

		if (choice === actions[3]) {
			await editProviderConnection(ctx, modelsPath, providerName);
			continue;
		}

		if (choice === actions[4]) {
			await editProviderIcon(ctx, modelsPath, providerName);
			continue;
		}

		if (choice === actions[5]) {
			const available = (ctx.modelRegistry?.getAll?.("all") ?? [])
				.filter((m) => m.provider === providerName)
				.map((m) => m.id);
			const configured = (provider.models ?? []).map((m) => m.id);
			const modelIds = [...new Set([...available, ...configured])];
			if (modelIds.length === 0) {
				ctx.ui.notify(`Provider "${providerName}" has no selectable models yet.`, "warning");
				continue;
			}
			const pickedId = await ctx.ui.select(`Switch active model (${providerName})`, modelIds);
			if (!pickedId) continue;
			await switchActiveModel(pi, ctx, `${providerName}/${pickedId}`);
			continue;
		}

		if (choice === actions[6]) {
			const yaml = exportProvidersYaml({ [providerName]: provider }, data.providerIcons);
			await ctx.ui.editor(`Exported YAML (keys redacted) — ${providerName}`, yaml);
			continue;
		}

		if (choice === actions[7]) {
			const rawNewName = await ctx.ui.input("New provider ID", providerName);
			const newName = rawNewName?.trim();
			if (!newName || newName === providerName) continue;
			if (!isValidProviderName(newName)) {
				ctx.ui.notify("Invalid provider ID.", "warning");
				continue;
			}
			if (data.providers?.[newName]) {
				ctx.ui.notify(`Provider "${newName}" already exists.`, "warning");
				continue;
			}
			const nextProviders: Record<string, ProviderConfig> = {};
			for (const [k, v] of Object.entries(data.providers ?? {})) {
				nextProviders[k === providerName ? newName : k] = v;
			}
			const nextData = renameProviderIcon(
				{ ...data, providers: nextProviders },
				providerName,
				newName,
			);
			const ok = await commitModels(
				ctx,
				modelsPath,
				nextData,
				newName,
				`Renamed "${providerName}" to "${newName}".`,
			);
			if (ok) {
				providerName = newName;
			}
			continue;
		}

		if (choice === actions[8]) {
			const confirmed = await ctx.ui.confirm(
				"Delete provider?",
				`Delete "${providerName}" from models.yml? A backup will be saved first.`,
			);
			if (!confirmed) continue;
			const nextProviders = { ...(data.providers ?? {}) };
			delete nextProviders[providerName];
			const nextData = withProviderIcon(
				{ ...data, providers: nextProviders },
				providerName,
				undefined,
			);
			const ok = await commitModels(
				ctx,
				modelsPath,
				nextData,
				undefined,
				`Deleted provider "${providerName}".`,
			);
			if (ok) return;
		}
	}
}

// ===== 导入 Provider =====

async function runImportFlow(
	ctx: OmpCommandContext,
	modelsPath: string,
): Promise<void> {
	const raw = await ctx.ui.editor(
		"Paste provider YAML to import",
		"providers:\n  my-provider:\n    baseUrl: https://api.example.com/v1\n    api: openai-completions\n    authHeader: true\n",
	);
	if (!raw?.trim()) return;

	let entries;
	try {
		entries = parseImportedProvidersYaml(raw);
	} catch (err) {
		ctx.ui.notify(err instanceof Error ? err.message : String(err), "error");
		return;
	}

	const { data } = await readModelsFile(modelsPath);
	const nextProviders = { ...(data.providers ?? {}) };
	let nextData: ModelsFileConfig = { ...data, providers: nextProviders };
	const importedNames: string[] = [];

	for (const entry of entries) {
		let targetName = entry.name;
		while (nextProviders[targetName]) {
			const overwrite = await ctx.ui.confirm(
				"Provider exists",
				`Provider "${targetName}" already exists. Overwrite it?`,
			);
			if (overwrite) break;
			const renamed = await ctx.ui.input(
				`New name for "${targetName}" (cancel to skip)`,
				`${targetName}-imported`,
			);
			if (renamed === undefined) {
				targetName = "";
				break;
			}
			const candidate = renamed.trim();
			if (!candidate || !isValidProviderName(candidate)) {
				ctx.ui.notify("Invalid provider ID.", "warning");
				continue;
			}
			targetName = candidate;
		}
		if (!targetName) continue;

		const cfg = { ...entry.config };
		if (entry.needsApiKey) {
			const keyInput = await ctx.ui.input(
				`API Key for "${targetName}"`,
				"sk-… / $ENV_VAR / !command",
				{ secret: true },
			);
			if (keyInput === undefined) continue;
			const normalized = normalizeKeyInput(keyInput);
			if (normalized) {
				cfg.apiKey = normalized;
			}
		}

		nextProviders[targetName] = cfg;
		const resolvedIcon =
			entry.icon ??
			(!hasBuiltInTernLogo(targetName) ? inferProviderIcon(targetName, cfg) : undefined);
		if (resolvedIcon) {
			nextData = withProviderIcon(nextData, targetName, resolvedIcon);
		}
		importedNames.push(targetName);
	}

	if (importedNames.length === 0) {
		ctx.ui.notify("Import cancelled.", "info");
		return;
	}

	await commitModels(
		ctx,
		modelsPath,
		{ ...nextData, providers: nextProviders },
		importedNames[0],
		`Imported ${importedNames.length} provider(s): ${importedNames.join(", ")}.`,
	);
}

// ===== 主入口界面 =====

export async function runProviderManagerUI(
	pi: OmpExtensionApi,
	ctx: OmpCommandContext,
): Promise<void> {
	const modelsPath = resolveModelsPath({ ctx });

	while (true) {
		let data: ModelsFileConfig;
		try {
			const readRes = await readModelsFile(modelsPath);
			data = readRes.data;
		} catch (err) {
			ctx.ui.notify(
				`Failed to read ${modelsPath}: ${err instanceof Error ? err.message : String(err)}`,
				"error",
			);
			return;
		}

		const providers = data.providers ?? {};
		const names = Object.keys(providers);
		const loadedCounts = getLoadedModelCounts(ctx);

		const providerRows = names.map((name) =>
			formatProviderRow(name, providers[name]!, loadedCounts),
		);

		const pendingIcons = autoMatchProviderIcons(data);
		const unmatchedIconCount = Object.keys(pendingIcons.updated).length;

		const addAction = "+ Add provider…";
		const importAction = "Import provider (YAML)…";
		const autoMatchIconsAction =
			unmatchedIconCount > 0
				? `Auto-match Tern icons (${unmatchedIconCount} unmatched)`
				: undefined;
		const refreshAction = "Refresh model catalog";
		const closeAction = "Close";

		const options = [
			...providerRows,
			addAction,
			importAction,
			...(autoMatchIconsAction ? [autoMatchIconsAction] : []),
			refreshAction,
			closeAction,
		];

		const currentModel = ctx.models?.current?.() ?? ctx.model;
		const currentLabel = currentModel
			? `${currentModel.provider}/${currentModel.id}`
			: "none";

		const choice = await ctx.ui.select(
			`Custom Providers (${names.length}) — active: ${currentLabel}`,
			options,
			{
				helpText:
					names.length > 0
						? "Select a provider to edit, test, manage models, set icon, or delete"
						: "Add a custom provider or import YAML",
			},
		);

		if (choice === undefined || choice === closeAction) return;

		if (choice === addAction) {
			await runAddProviderWizard(pi, ctx, modelsPath);
			continue;
		}

		if (choice === importAction) {
			await runImportFlow(ctx, modelsPath);
			continue;
		}

		if (autoMatchIconsAction && choice === autoMatchIconsAction) {
			const summary = Object.entries(pendingIcons.updated)
				.map(([k, v]) => `${k} -> ${v}`)
				.join(", ");
			await commitModels(
				ctx,
				modelsPath,
				pendingIcons.nextData,
				undefined,
				`Matched ${unmatchedIconCount} Tern icon(s): ${summary}`,
			);
			continue;
		}

		if (choice === refreshAction) {
			ctx.ui.notify("Refreshing model catalog…", "info");
			try {
				await ctx.modelRegistry?.refresh?.("online", {
					refreshCommandCredentials: true,
				});
				const err = ctx.modelRegistry?.getError?.();
				if (err) {
					ctx.ui.notify(`Refresh warning: ${err}`, "warning");
				} else {
					const total = ctx.modelRegistry?.getAll?.("all")?.length ?? 0;
					ctx.ui.notify(`Model catalog refreshed (${total} models total).`, "info");
				}
			} catch (err) {
				ctx.ui.notify(
					`Refresh failed: ${err instanceof Error ? err.message : String(err)}`,
					"error",
				);
			}
			continue;
		}

		const idx = providerRows.indexOf(choice);
		if (idx >= 0 && names[idx]) {
			await manageSingleProvider(pi, ctx, modelsPath, names[idx]!);
		}
	}
}
