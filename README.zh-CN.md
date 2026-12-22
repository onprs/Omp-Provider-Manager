# Omp-Provider-Manager

[English](./README.md) | 简体中文

用于管理 [omp (oh-my-pi)](https://github.com/can1357/oh-my-pi) 自定义 Provider 和模型的扩展，提供交互式 `/provider` 命令，并附带可选的 [Tern](https://github.com/stencil-hq/tern) 联动插件。

## 功能特性

- **交互式 `/provider` 管理**：在 `omp` 会话内直接新增、编辑、重命名和删除自定义 Provider。
- **内置常用模板**：预置 OpenAI 兼容、OpenAI Responses API、Anthropic 兼容、Google Gemini、DeepSeek、OpenRouter、Ollama、LM Studio 以及空白自定义模板。
- **连通性测试与模型同步**：检测端点可用性与响应延迟，通过支持关键词筛选的多选列表勾选或同步远端模型。
- **模型元数据与角色管理**：编辑上下文窗口、最大输出、输入模态、推理开关、Thinking 配置、价格、请求头和 `compat` 选项；一键切换当前会话模型或分配模型角色（`default`、`smol`、`slow`、`plan` 等）。
- **Tern 图标自动匹配**：为自定义 Provider 自动匹配品牌 Logo（写入 `models.yml` 根级 `providerIcons`），支持手动选择品牌 Logo、内置图标或本地图片，并在重命名或删除时自动同步。
- **安全写入与自动回滚**：每次写入前自动备份 `models.yml`，在类 Unix 系统上将权限收紧为 `0600`，写入后自动刷新模型目录，校验失败时自动回滚到备份。
- **脱敏导入导出**：导出配置时自动清除明文 API Key 与敏感请求头，导入他人分享的配置时按需引导补填密钥。
- **多种密钥格式**：支持直接填写明文 API Key、环境变量名（`$ENV_VAR` 或 `ENV_VAR`）以及 `!命令` 引用，并支持将现有的 `!命令` 密钥一键迁移为明文。
- **可选 Tern 联动**：
  - 命令面板支持一键打开 `/provider`、测试指定自定义 Provider、刷新模型目录以及切换 Carly 使用的模型（`carly.model`）。
  - 为 Carly 导出 `list_providers`、`test_provider`、`set_carly_model`、`refresh_models` 和 `open_manager` 工具，并注入自定义 Provider 摘要，密钥始终对 Carly 隐藏。

## 环境要求

- `omp`（oh-my-pi）
- 可选：`tern`（使用 Tern 联动插件时需要）

## 安装

### 1. 安装 `omp` 扩展

从 npm 安装：

```bash
omp install omp-provider-manager
```

或从 GitHub 安装：

```bash
omp install github:onprs/Omp-Provider-Manager
```

或从本地克隆链接：

```bash
git clone https://github.com/onprs/Omp-Provider-Manager.git
omp plugin link ./Omp-Provider-Manager
```

### 2. 安装 Tern 插件（可选）

从 GitHub 安装：

```bash
tern plugin install github.com/onprs/Omp-Provider-Manager/tern
```

或从本地克隆链接：

```bash
tern plugin link ./Omp-Provider-Manager/tern
```

## 使用方式

### 在 `omp` 中使用

打开交互式管理界面：

```text
/provider
```

快捷子命令：

| 命令 | 说明 |
| --- | --- |
| `/provider` | 打开交互式 Provider 管理界面 |
| `/provider list` | 列出所有自定义 Provider（密钥已脱敏） |
| `/provider show <名称>` | 查看单个 Provider 详情与模型列表 |
| `/provider test [名称]` | 测试单个或全部自定义 Provider 的连通性与远端模型数 |
| `/provider refresh [名称]` | 刷新模型目录与命令密钥缓存 |
| `/provider use <provider/模型>` | 切换当前会话使用的模型 |
| `/provider role <角色> <provider/模型>` | 设置 `config.yml` 中的模型角色 |
| `/provider icon <名称> <图标\|auto\|clear>` | 设置、自动匹配或重置单个 Provider 的 Tern 图标（或 `/provider icon auto` 批量匹配） |
| `/provider reset-meta [名称]` | 清除静态模型元数据覆写，恢复从 `omp` 内置目录自动继承 |
| `/provider remove <名称>` | 备份后删除指定 Provider |
| `/provider export [名称]` | 导出已脱敏的 Provider YAML |

### 在 Tern 中使用

打开命令面板可执行以下操作：

- **OMP Provider: Manage Providers…** — 新开 `omp` 标签页并直接进入 `/provider`。
- **OMP Provider: Test Provider…** — 选择一个自定义 Provider 并测试端点连通性。
- **OMP Provider: Set Carly Model…** — 从当前 `omp` 模型目录选择并设置 `carly.model`。
- **OMP Provider: Refresh Model Catalog** — 执行 `omp models refresh`。

向 Carly 提问时，可以直接让她列出自定义 Provider、测试某个 Provider 是否可用、刷新模型目录、切换她自己的模型，或打开管理界面。

## 配置说明

- Provider 配置保存在当前生效的 `models.yml` 中（默认 `~/.omp/agent/models.yml`，自动兼容 `--profile`、`OMP_PROFILE`、`PI_CODING_AGENT_DIR` 与 XDG 目录）。
- 每次写入前会在 `<agent-dir>/backups/models/` 下生成时间戳备份，默认保留最近 10 份。
- 重新写入 `models.yml` 时不会保留原有 YAML 注释。
- 输入 `$ENV_VAR`（例如 `$DEEPSEEK_API_KEY`）会自动存为环境变量引用 `DEEPSEEK_API_KEY`；以 `!` 开头的值按命令密钥保存；其余值以明文保存。

## 许可证

[MIT](./LICENSE)
