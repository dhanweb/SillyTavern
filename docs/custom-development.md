# 自定义酒馆：断线恢复、网页登录和独立连接

实现基于 SillyTavern 1.19.0，维护分支 `release`。2026-11-01 已通过 GitHub Actions 构建并部署到生产，当前功能源码提交 `9c27cf64bcc9f912038330c76071293b103430c0`。

## 断线与登录

在服务器 `config/config.yaml` 中配置，单位为秒：

```yaml
basicAuthMode: true
accessLogin:
  enabled: true
  disconnectedTimeoutSeconds: 300
generationRecovery:
  enabled: true
  disconnectedTimeoutSeconds: 300
```

`accessLogin` 使用原有 `basicAuthUser` 的用户名密码。也保留 `perUserBasicAuth` 现有的用户校验逻辑。认证信息仅在服务器验证；浏览器 Cookie 保存随机会话标识，不保存密码。网页有标准 form、username 和 current-password 字段；兼容密码管理器的识别规范，真实手机 1Password 填充仍需用户验收。

保持连接的页面会持续发送心跳，因此正常使用不会到点退出。服务器超过登录断线等待时间收不到页面请求后，会话失效；旧 Cookie 重放也无法恢复。登录断线等待和生成断线等待相互独立。服务进程重启时，网页登录会话失效，需要重新登录。

恢复覆盖单角色、单候选的流式 Chat Completion 普通回复、重新生成、候选和继续回复（含带 `function tools` 的请求，例如 `actual_content`）。断线等待内继续接收模型的原始回复；完成缓存保留 24 小时，重连后沿原生解析和保存流程接回。工具调用仅在流完整结束（`state === 'complete'`）时执行，并在保存消息写入 `generation_recovery_done` 后确认消费缓存，确保不重复执行；超时或中断只保留已收到的部分。恢复不重新请求模型。群聊、非流式请求及自动重抽继续使用原生流程。

旧 `safari-generations` 缓存目录和 `safari_resume_*` 消息标记保持兼容读取；新增任务使用通用名称。聊天已被修改时不自动覆盖，并提供下载缓存回复的提示。

## API 连接与预设

预设绑定默认关闭。已有用户首次加载时进行一次解绑迁移；用户后续手动重新绑定的选择会保留。已有连接配置及预设文件不会删除。

API 面板新增 **从当前配置新增** 按钮，复制当前 API 类型、地址、模型、代理选择和密钥标识，分配独立配置 ID，默认排除生成预设和提示词模板。原有加号也按这个默认创建。编辑 B 并另存为 B 不会更新 A；显式覆盖所选配置前有带配置名的确认。

密钥继续通过酒馆原生密钥管理器保存。复制连接时保留当前密钥的标识，不复制或暴露明文密码，也不复制整个密钥库。需要更换密钥时，在新连接中选择或新增密钥，再明确更新新连接。

API 面板的 **切换连接时同时切换预设** 默认不勾选；开启后允许按旧配置中的预设切换。生成预设面板原有绑定按钮仍可手动开启。

## 验证

```powershell
npm ci --ignore-scripts
npm run test:custom
npm ci --ignore-scripts --prefix tests
npm run test:unit --prefix tests
```

本次结果：24 项自定义测试、411 项上游单元测试通过；变更文件 ESLint 和 git diff --check 通过。GitHub Actions 已在构建镜像内通过自定义测试、非 root 启动、HTTP、心跳、发布及按摘要重新拉取检查。

完整隔离酒馆测试使用 12 秒等待来缩短验收时间，且只调用本机模拟模型：

- 持续联系 16 秒后登录仍有效；断线 13 秒后需要重新登录。
- 完成的缓存可以在重新登录后取回；幂等创建仅调用一次模拟模型。
- 没有读取的生成超过 12 秒后取消上游并保留部分回复。
- 原生 CSRF 保护、保存后确认消费缓存保持有效。
- 实际浏览器：手机宽度 390px 无横向溢出、网页登录成功、完整前端初始化无错误。
- 实际浏览器：创建 A、B 两个不同 ID；切回 A 恢复 A 的地址模型；切换含 A 参数的预设仍保留 B 的连接。
- 持久化检查：A、B 各自保存自己的地址模型，均不含 preset 字段；默认解绑状态和迁移版本已保存。

`tests/custom/runtime-probe.mjs` 只针对 `127.0.0.1:18010` 的隔离测试实例；测试账号为 fixture-user，密码为 fixture-password。它自行启动 `127.0.0.1:18011` 模拟模型，不能指向生产运行。测试数据位于项目外 `../build-path/runtime-1-2/`，不会进入代码镜像。

## 首次上线顺序

1. 将验证后的源码提交推到 Fork，使用 GitHub Actions 构建并记录镜像摘要。当前可通过 GitHub 连接器提交，命令行 Git 负责拉取同步。
2. 检查线上运行任务，备份活动 Compose、旧 patched 代码与需要保护的数据。
3. 将酒馆镜像改为新摘要，移除 5 个 `./safari-resume/patched/...` 核心文件及模块挂载，使镜像源码生效。
4. 保留 config、data、plugins、extensions、backups 等持久数据挂载和共享网络；按用户要求设置运行账密，配置两个等待时间。
5. 只重建酒馆；检查网页登录、HTTPS、CSRF、断线恢复与 API 配置操作。Caddy 和 RustDesk 不重启。

回滚恢复本次备份的镜像及 Compose 挂载，只恢复代码配置；不拿旧数据快照覆盖发布后新聊天。

## 2026-11-01 首次生产部署记录

- 构建运行：https://github.com/dhanweb/SillyTavern/actions/runs/41282360941 ，全部镜像步骤成功。
- 固定镜像：`ghcr.io/dhanweb/sillytavern@sha256:4387e6f1d4f43d8ec29bef13d55e1947da23cc05cba0686d277d9bde730b6cb9`。
- 服务器 `/opt/sillytavern/compose.yaml` 已移除 5 个旧核心源码挂载，保留原有持久数据和共享网络。
- 回滚备份：`/opt/sillytavern/ops-backups/custom-image-20261101T065212Z`；含旧 Compose、镜像变量、配置、运行数据与旧源码。回滚时恢复代码配置，保留较新的聊天数据。
- 两个断线等待均为 300 秒；账密只在本地运行配置和服务器配置中，不在仓库或镜像中。
- 线上新账密 HTML 登录、HTTPS Secure Cookie、未登录 API 拒绝、原生 CSRF、恢复配置和 API 控件均验证通过；390px 实际页面按钮单行，无前端错误。
- 32 个已有角色、预设、密钥及聊天相关文件与发布前备份逐个比对，内容未变化、无缺失；Caddy 和 RustDesk 容器及启动时间不变。
- 本次线上检查没有发起付费模型生成；模型断线恢复行为此前由隔离模拟模型验证。真实手机 1Password 填充仍由用户验收。

## 初始化加载优化（2026-11-01）

- 快捷回复复用当前设置加载返回的 presets，作用域结束即释放，后续单独激活仍可读取最新数据。
- 扩展发现增加可选 `?include=bootstrap`，合并返回清单和内置公开 HTML。普通发现接口仍返回原数组；旧服务端可回退到逐个请求。
- 内置 HTML 跳过符号链接与隐藏目录，单文件上限 128 KiB、总量 512 KiB、深度 3。第三方扩展只合并原本公开的 manifest，不扫描它的其他文件。
- 模板缓存兼容相对/根相对路径，保留原来的净化、本地化和渲染。扩展脚本和 hooks 仍按原顺序执行，不禁用扩展，不删除预设。
- 背景、文件夹和占位图元数据并行读取；依然先应用背景文件列表，再应用文件夹数据与渲染。
- 同一隔离实例在 350 ms 延迟、上下行各 1,000,000 B/s 下：41.590 -> 32.785 秒，约缩短 21%。设置请求 2 -> 1；扩展独立 manifest 和内置 HTML 请求均为 0，浏览器无错误。此为本地 HTTP/1.1 测试，真实手机速度受网络和第三方扩展影响。
- 27 项自定义测试和 414 项单元测试通过；变更 JS 的 ESLint 与 diff 检查通过。初始化优化已在下述生产版本上线。

### 初始化优化生产发布记录

- 源码 `9c27cf64bcc9f912038330c76071293b103430c0`，构建 https://github.com/dhanweb/SillyTavern/actions/runs/41287363773 ，全部镜像步骤成功。
- 固定镜像 `ghcr.io/dhanweb/sillytavern@sha256:687d63cb35fc168e955c447dff5e90d69a2e3dda316a4248cd02fb5393a5a1c3`，发布前备份 `/opt/sillytavern/ops-backups/custom-image-20261101T080836Z`。
- 同浏览器线上刷新：发布前 32.237 秒，发布后 20.773 秒（本次测量缩短约 36%）；发布后第一次登录进入 25.179 秒。不同网络/设备与扩展可能有不同结果。
- 线上 settings 请求 1 次、独立 manifest 0 次、内置扩展 HTML 0 次；完整初始化无控制台错误，390px 下新增连接按钮单行且无溢出。
- HTTPS 登录、原生 CSRF、未登录访问限制、两个 300 秒配置和 bootstrap API 验证通过；40 个受保护数据文件与备份一致；Caddy/RustDesk 容器与启动时间保持不变。
