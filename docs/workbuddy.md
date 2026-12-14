# 在 WorkBuddy 中使用 NjuCLI

WorkBuddy 是腾讯推出的 AI 办公工作台桌面客户端，支持 MCP（Model Context Protocol）与 Skills 扩展。免费版提供对话功能，实测默认模型为 Fast（Deepseek-V4.1-Flash）。本文介绍如何在 WorkBuddy 中配置 NjuCLI 的 MCP 聚合工具与 Skills 套件。

## 前提条件

- 操作系统：Linux、macOS 或 Windows（本文步骤已在 WorkBuddy 5.6.2 英文版 Linux deb 环境完成验证）
- 基础依赖：Node.js 20+、Git、curl、Bash
- WorkBuddy 客户端正常运行

![WorkBuddy 主界面，左侧栏可见 “Experts · Skills · Connectors”](images/workbuddy/01-main.png)

图 1：WorkBuddy 主界面的左侧入口用于打开 Skills 与 MCP 配置。

## 1. 安装 NjuCLI

在运行 WorkBuddy 的本地计算机上打开终端，执行以下命令，一次安装 NjuCLI 并将包含 22 个业务模块的 Skills 套件注册到 WorkBuddy：

```bash
curl -fsSL https://raw.githubusercontent.com/MarcWebber/njucli/main/scripts/install.sh | NJUCLI_SKILLS_DIR=~/.workbuddy/skills bash
```

环境变量放在 `bash` 前面，指定 Skills 的注册目录。后续通过以下命令一起更新：

```bash
njucli upgrade
```

WorkBuddy 在本机直接调用命令，因此 `njucli` 必须存在于运行 WorkBuddy 的系统的 `PATH` 环境变量中。

## 2. 配置 MCP

### 编写配置文件

WorkBuddy 支持用户级与项目级两处 MCP 配置文件：

- 用户级：`~/.workbuddy/mcp.json`
- 项目级：`<项目目录>/.workbuddy/mcp.json`

在对应路径创建或编辑 `mcp.json`，写入以下内容：

```json
{
  "mcpServers": {
    "njucli": {
      "command": "njucli",
      "args": ["mcp"]
    }
  }
}
```

Windows 等系统找不到全局命令时，将 `"command"` 的值改为 `njucli` 可执行文件的绝对路径。

### 重启与信任确认

保存 `mcp.json` 后，完全退出 WorkBuddy 进程再重新启动客户端。

首次建立连接时，WorkBuddy 会弹出信任提示：

> This MCP server requires your trust before first connection

点击 **Trust** 继续。

### 在界面中确认状态

在 WorkBuddy 5.6.2 英文界面中按以下路径检查：

1. 点击左侧栏 **Experts · Skills · Connectors**。
2. 点击顶部 **Connectors** 标签。
3. 点击右上角 **Custom connectors**，打开 **MCP Server Management** 弹窗。

正常状态下 `njucli` 前显示绿点，并标注已启用的工具数量。当前 `njucli mcp` 按 21 个业务域读写聚合为 38 个工具（覆盖全部 329 项操作，内含 `njucli_help` 按需检索参数定义）。

![MCP Server Management 中的 njucli 工具管理界面](images/workbuddy/02-mcp-server-management.png)

图 2：MCP 管理窗口展示 njucli 的连接状态与工具开关；当前版本已将全量工具聚合为 38 个按域读写工具。

### 按需精简挂载域

全量挂载 `njucli mcp` 时工具总数已经控制在 38 个以内（低于 40 工具上限）。如日常只聚焦教务、云盘和表格等少数场景，可以在 `mcp.json` 中通过 `--domains` 指定需要挂载的业务域，进一步缩减握手上下文：

```json
{
  "mcpServers": {
    "njucli": {
      "command": "njucli",
      "args": ["mcp", "--domains", "ehall,box,table"]
    }
  }
}
```

其他版本的菜单名称和位置存在差异时（部分版本表述为“插件 → MCP”），以实际客户端界面为准。

## 3. 启用 Skills

第 1 步将完整套件注册到 `~/.workbuddy/skills/njucli/`，各业务保留自己的 `SKILL.md`，统一调用 `njucli` 并随 `njucli upgrade` 一起更新。该布局需要客户端递归发现子目录；已验证宿主清单见[安装与维护](installation.md)。

安装完成后，进入 **Experts · Skills · Connectors** → **Skills** → **Installed** → **All skills**，检查 **Custom** 分组是否列出 `njucli-*` 各业务 Skill，并按需启用。

![Skills 已安装列表与 njucli-* Skill 开关](images/workbuddy/03-skills-installed.png)

图 3：Custom 分组列出各业务 Skill，可按任务启用；每个 Skill 从自己的 `SKILL.md` 读取说明。

## 4. 试用

在 WorkBuddy 中点击新建任务（New Task），在输入框中输入查询请求：

```text
用 njucli 查一下南京大学软件学院的官网地址。
```

![在新任务输入框中输入提示](images/workbuddy/04-chat-prompt.png)

图 4：在新任务中输入具体查询需求，开始调用已安装的 NjuCLI。

WorkBuddy 会按套件中的机构名录说明调用 `njucli`，返回软件学院官网 `software.nju.edu.cn`，并提供学院简介入口、师资队伍页及数据来源。

![WorkBuddy 调用 njucli 后的回答](images/workbuddy/05-chat-result.png)

图 5：回答展示查询结果和来源，可据此核对本次任务是否完成。

## 5. 能力与边界

- **聚合工具**：MCP 提供 `njucli_help` 与 21 个业务域的 `<domain>_read` / `<domain>_write` 工具，与 CLI 共用业务方法、账号会话与结果回读。
- **高危确认门禁**：提交、取消、预约与删除等高危写操作仅在用户明确确认后执行，CLI 使用 `--yes`，MCP 传入 `confirmed: true`（或 `yes: true`）。
- **身份认证**：查询课表、成绩、邮件、云盘等需要登录的服务前，先在运行 WorkBuddy 的计算机终端执行 `njucli auth login` 保存统一认证凭据。
- **使用许可**：NjuCLI 采用个人使用许可证，机构或组织批量使用须另获书面授权。

## 6. 常见问题处理

### 命令查找排查
当 WorkBuddy 提示找不到 `njucli` 时，核对系统的 `PATH` 变量设置，或在 `mcp.json` 中把 `"command"` 改为绝对路径。

### 连接异常排查

1. 核对 `~/.workbuddy/mcp.json` 的 JSON 格式是否正确。
2. 彻底关闭 WorkBuddy 进程并重新启动客户端。
3. 首次连接弹出信任提示时点击 Trust 放行连接。

### Skills 列表刷新排查

1. 检查 `~/.workbuddy/skills/njucli/` 下各业务目录的 `SKILL.md` 读取权限。
2. 核对第 1 步传入的 `NJUCLI_SKILLS_DIR` 路径是否指向当前 WorkBuddy 的 Skills 目录。
3. 重启 WorkBuddy 客户端刷新扩展缓存。

---

相关文档：

- [AI 客户端接入](ai-plugin.md)
- [README](../README.md#一键安装)
