# Omp-Provider-Manager

English | [简体中文](./README.zh-CN.md)

Manage custom providers and models for [omp (oh-my-pi)](https://github.com/can1357/oh-my-pi) through an interactive `/provider` command, paired with an optional companion plugin for [Tern](https://github.com/stencil-hq/tern).

## Features

- **Interactive `/provider` manager**: Add, edit, rename, and delete custom providers directly inside `omp`.
- **Built-in presets**: Quick templates for OpenAI-compatible relays, OpenAI Responses API, Anthropic-compatible endpoints, Google Gemini, DeepSeek, OpenRouter, Ollama, LM Studio, and custom setups.
- **Connection testing & model sync**: Probe remote endpoints for connectivity and latency, then select or sync models with a searchable checkbox picker.
- **Model metadata & roles**: Edit context windows, max output tokens, modalities, reasoning, thinking modes, pricing, headers, and `compat` flags; switch the active session model or assign model roles (`default`, `smol`, `slow`, `plan`, etc.).
- **Tern provider icons**: Automatically matches brand logos (`providerIcons` in `models.yml`) for custom providers, supports manual brand/icon/image selection, and keeps icons synced on rename or delete.
- **Safe config updates**: Every change backs up `models.yml` before writing, sets restrictive permissions (`0600`) on POSIX systems, and refreshes the model registry with automatic rollback on validation errors.
- **Redacted import / export**: Export provider YAML with API keys and sensitive headers automatically redacted, and import shared provider definitions with guided key entry.
- **Flexible key formats**: Supports literal API keys, environment variable names (`$ENV_VAR` or `ENV_VAR`), and `!command` secret lookups, with one-step migration from `!command` entries to literal keys.
- **Optional Tern integration**:
  - Command palette actions to open `/provider`, test any custom provider, refresh the model catalog, and pick Carly's model (`carly.model`).
  - Structured Carly tools (`list_providers`, `test_provider`, `set_carly_model`, `refresh_models`, `open_manager`) and provider summary context, keeping API keys hidden from Carly.

## Requirements

- `omp` (oh-my-pi)
- Optional: `tern` (for the Tern companion plugin)

## Installation

### 1. Install the `omp` extension

Install from npm:

```bash
omp install omp-provider-manager
```

Or install from GitHub:

```bash
omp install github:onprs/Omp-Provider-Manager
```

Or link from a local clone:

```bash
git clone https://github.com/onprs/Omp-Provider-Manager.git
omp plugin link ./Omp-Provider-Manager
```

### 2. Install the Tern plugin (optional)

Install from GitHub:

```bash
tern plugin install github.com/onprs/Omp-Provider-Manager/tern
```

Or link from a local clone:

```bash
tern plugin link ./Omp-Provider-Manager/tern
```

## Usage

### Inside `omp`

Open the interactive manager:

```text
/provider
```

Quick subcommands:

| Command | Action |
| --- | --- |
| `/provider` | Open the interactive provider manager |
| `/provider list` | List configured custom providers (keys redacted) |
| `/provider show <name>` | Show details and models for one provider |
| `/provider test [name]` | Test connectivity and count remote models for one or all providers |
| `/provider refresh [name]` | Refresh the model catalog and command-resolved credentials |
| `/provider use <provider/model>` | Switch the active model for the current session |
| `/provider role <role> <provider/model>` | Assign a model role in `config.yml` |
| `/provider icon <name> <icon\|auto\|clear>` | Set, auto-match, or reset a provider's Tern icon (or `/provider icon auto` for all) |
| `/provider reset-meta [name]` | Clear static model metadata overrides to inherit from `omp`'s built-in catalog |
| `/provider remove <name>` | Delete a provider after backing up `models.yml` |
| `/provider export [name]` | Export redacted provider YAML |

### Inside Tern

Open the command palette and run any of:

- **OMP Provider: Manage Providers…** — Opens an `omp` tab directly into `/provider`.
- **OMP Provider: Test Provider…** — Picks a custom provider and checks endpoint availability.
- **OMP Provider: Set Carly Model…** — Lists available `omp` models and updates `carly.model`.
- **OMP Provider: Refresh Model Catalog** — Runs `omp models refresh`.

When talking to Carly, you can ask her to list custom providers, test whether a provider endpoint is reachable, refresh the catalog, switch her model, or open the provider manager.

## Configuration Notes

- Providers are stored in your active `omp` `models.yml` (default `~/.omp/agent/models.yml`; respects `--profile`, `OMP_PROFILE`, `PI_CODING_AGENT_DIR`, and XDG paths).
- Backups are saved under `<agent-dir>/backups/models/` before each write, keeping the latest 10 snapshots.
- YAML comments in `models.yml` are omitted when the file is rewritten.
- API keys entered with a leading `$` (such as `$DEEPSEEK_API_KEY`) are stored as environment variable references (`DEEPSEEK_API_KEY`). Values starting with `!` are stored as command secrets. All other values are written as literal keys.

## License

[MIT](./LICENSE)
