// omp models.yml 配置与扩展宿主接口类型定义

export type AuthMode = "apiKey" | "none" | "oauth";

export type ThinkingMode =
	| "effort"
	| "budget"
	| "google-level"
	| "anthropic-adaptive"
	| "anthropic-budget-effort";

export type ThinkingEffort =
	| "minimal"
	| "low"
	| "medium"
	| "high"
	| "xhigh"
	| "max"
	| "persistent";

export interface ThinkingConfig {
	mode: ThinkingMode;
	efforts: ThinkingEffort[];
	defaultLevel?: ThinkingEffort;
	effortMap?: Record<string, string | number>;
	supportsDisplay?: boolean;
	requiresEffort?: boolean;
	[key: string]: unknown;
}

export interface ModelCost {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
	[key: string]: unknown;
}

export interface DiscoveryConfig {
	type: string;
	timeoutMs?: number;
	injectV1?: boolean;
	advertisedReasoning?: boolean;
	[key: string]: unknown;
}

export interface ModelEntry {
	id: string;
	name?: string;
	api?: string;
	kind?: string;
	baseUrl?: string;
	reasoning?: boolean;
	thinking?: ThinkingConfig;
	input?: string[];
	cost?: ModelCost;
	contextWindow?: number;
	maxContextWindow?: number;
	maxTokens?: number;
	omitMaxOutputTokens?: boolean;
	headers?: Record<string, string>;
	compat?: Record<string, unknown>;
	supportsTools?: boolean;
	[key: string]: unknown;
}

export interface ProviderConfig {
	baseUrl?: string;
	api?: string;
	apiKey?: string;
	auth?: AuthMode;
	authHeader?: boolean;
	type?: string;
	headers?: Record<string, string>;
	disableStrictTools?: boolean;
	discovery?: DiscoveryConfig;
	modelOverrides?: Record<string, Record<string, unknown>>;
	models?: ModelEntry[];
	compat?: Record<string, unknown>;
	transport?: string;
	[key: string]: unknown;
}

export interface ModelsFileConfig {
	providers?: Record<string, ProviderConfig>;
	providerIcons?: Record<string, string>;
	fallbackImageCountBudget?: number | "off";
	[key: string]: unknown;
}

export type KeySourceKind =
	| "literal"
	| "env"
	| "command"
	| "none"
	| "oauth"
	| "missing";

export interface KeyClassification {
	kind: KeySourceKind;
	display: string;
	envName?: string;
	envSet?: boolean;
}

export interface KeyResolutionResult {
	ok: boolean;
	kind: KeySourceKind;
	value?: string;
	error?: string;
}

export interface ProbeModel {
	id: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
	input?: string[];
	reasoning?: boolean;
	cost?: ModelCost;
}

export interface ProbeResult {
	ok: boolean;
	status: number;
	latencyMs: number;
	endpoint: string;
	keyKind: KeySourceKind;
	models: ProbeModel[];
	error?: string;
}

export interface ProviderTemplate {
	id: string;
	label: string;
	description: string;
	defaultName: string;
	defaultBaseUrl: string;
	api: string;
	auth: AuthMode;
	authHeader?: boolean;
	type?: string;
	discovery?: DiscoveryConfig;
	compat?: Record<string, unknown>;
	defaultIcon?: string;
}

// ===== omp 扩展运行期类型（与 omp v19.8.9 对齐，无外部运行时包依赖）=====

export interface OmpModel {
	provider: string;
	id: string;
	name?: string;
	api?: string;
	kind?: string;
	contextWindow?: number;
	maxTokens?: number;
	input?: string[];
	reasoning?: boolean;
	thinking?: ThinkingConfig | string[];
	cost?: ModelCost;
	[key: string]: unknown;
}

export interface OmpModelRegistry {
	refresh?(
		mode?: "offline" | "online" | "online-if-uncached",
		options?: {
			refreshCommandCredentials?: boolean;
			keepSuppressedSelectors?: boolean;
		},
	): Promise<void>;
	refreshIfStale?(): Promise<void>;
	refreshProvider?(
		provider: string,
		mode?: "offline" | "online" | "online-if-uncached",
		options?: { refreshCommandCredentials?: boolean },
	): Promise<void>;
	getError?(): string | undefined;
	getAll?(kind?: string): OmpModel[];
	getAvailable?(kind?: string): OmpModel[];
	mirrorInputs?(): { modelsPath?: string; cacheDbPath?: string } | undefined;
	modelsDbPath?: string;
}

export interface OmpSelectOptions {
	initialIndex?: number;
	selectionMarker?: "checkbox" | "radio";
	checkedIndices?: number[];
	markableCount?: number;
	helpText?: string;
	inline?: boolean;
	signal?: AbortSignal;
}

export interface OmpInputOptions {
	secret?: boolean;
	timeout?: number;
	signal?: AbortSignal;
}

export interface OmpUIContext {
	select(
		title: string,
		options: string[],
		dialogOptions?: OmpSelectOptions,
	): Promise<string | undefined>;
	confirm(
		title: string,
		message: string,
		dialogOptions?: { signal?: AbortSignal },
	): Promise<boolean>;
	input(
		title: string,
		placeholder?: string,
		dialogOptions?: OmpInputOptions,
	): Promise<string | undefined>;
	editor(
		title: string,
		prefill?: string,
		dialogOptions?: { signal?: AbortSignal },
	): Promise<string | undefined>;
	notify(message: string, level?: "info" | "warning" | "error"): void;
}

export interface OmpModelsFacade {
	list(): OmpModel[];
	current(): OmpModel | undefined;
	resolve(spec: string): OmpModel | undefined;
}

export interface OmpCommandContext {
	cwd: string;
	mode: string;
	hasUI: boolean;
	ui: OmpUIContext;
	model?: OmpModel;
	models?: OmpModelsFacade;
	modelRegistry?: OmpModelRegistry;
	waitForIdle?(): Promise<void>;
}

export interface OmpCompletionItem {
	label: string;
	value: string;
	description?: string;
}

export interface OmpExtensionApi {
	setLabel?(label: string): void;
	registerCommand(
		name: string,
		spec: {
			description: string;
			getArgumentCompletions?: (prefix: string) => OmpCompletionItem[] | null;
			handler: (args: string, ctx: OmpCommandContext) => Promise<void> | void;
		},
	): void;
	setModel(model: OmpModel): Promise<boolean>;
	pi?: {
		settings?: {
			setModelRole?(role: string, selector: string | undefined): void;
		};
	};
}
