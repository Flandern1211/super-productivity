# Super Productivity 18.21.2 — 自定义构建

本仓库是 [Super Productivity](https://github.com/super-productivity/super-productivity) **v18.21.2 的完整源码**，外加两项本地定制功能。

- 上游基线：`2316047be6a29ca2ee9169da849ddb6c0e2a0ae3`（v18.21.2）
- 相对上游的改动：`custom-changes-vs-upstream-18.21.2.patch`（19 个文件）
- 许可：沿用上游 MIT（见 `LICENSE`），版权归原作者所有

## 定制功能 1：看板父任务的子任务展开与跨列拖拽

开启了「仅父任务」的看板面板里，父任务卡片右侧的子任务计数变成可点击按钮，展开后可在卡片下方直接拖动子任务：

- 子任务仍然是父任务的子任务（不会被拆成顶级任务）
- 拖到其它列会按目标列重写标签（如「进行中」= `KANBAN_IN_PROGRESS`），拖回原列会去掉该标签
- 「进行中」这类列里会显示子任务卡片，并在卡片上方标出父任务名
- 待办列里被拖走的子任务仍留在父任务下，并显示当前所在列
- 已完成的子任务置灰、不可拖拽
- 实现要点：嵌套在列拖拽区里的 `CdkDropList` 会把 `CDK_DROP_LIST_GROUP` 覆盖成 `undefined`，
  因此子任务列表需要用 `cdkDropListConnectedTo` 显式连接其它列

涉及文件：`src/app/features/boards/board-panel/*`、`src/app/features/boards/board/board.component.html`、`src/app/features/planner/planner-task/*`。

## 定制功能 2：标题栏图钉「始终置顶」

桌面端标题栏右侧、窗口控制按钮左边新增图钉按钮：

- 点击置顶 / 再点取消，图标在激活时变为主题色
- 状态存在 localStorage（`SUP_IS_ALWAYS_ON_TOP`），重启后自动恢复
- 主进程新增 `SET_ALWAYS_ON_TOP` IPC，preload 暴露 `window.ea.setAlwaysOnTop()`

涉及文件：`electron/main-window.ts`、`electron/preload.ts`、`electron/electronAPI.d.ts`、`electron/shared-with-frontend/ipc-events.const.ts`、`src/app/core-ui/main-header/*`、`src/app/core/persistence/storage-keys.const.ts`、`src/app/t.const.ts`、`src/assets/i18n/{en,zh}.json`。

## 构建

```bash
npm ci
npx ng build --configuration production      # 前端 -> .tmp/angular-dist
npm run electron:build                        # 主进程 -> electron/*.js
```

把 `.tmp/angular-dist` 与编译后的 `electron/*.js` 打进 `resources/app.asar` 即可得到带上述功能的桌面端。

## 已验证

- 看板面板单测 33 项通过；生产构建通过
- Playwright 驱动真实 Electron 窗口验证：子任务拖入/拖回列、标签增删、置顶开关与重启恢复

## Google Calendar 开发插件的 OAuth 凭据

上游把 Google OAuth 的 desktop / android / ios client id 与 client secret 直接提交在公开仓库里
（`packages/plugin-dev/google-calendar-provider/src/plugin.ts`，上游注释里也写明「不要轮换或撤销」）。
但 GitHub 的账号级 push protection 会把这些值当敏感信息拦截，导致本仓库无法推送完整源码。

因此本仓库把这 4 个值替换为占位符：

| 变量 | 本仓库取值 |
| --- | --- |
| `CLIENT_ID` | `YOUR_GOOGLE_DESKTOP_CLIENT_ID` |
| `CLIENT_SECRET` | `YOUR_GOOGLE_DESKTOP_CLIENT_SECRET` |
| `MOBILE_CLIENT_ID` | `YOUR_GOOGLE_ANDROID_CLIENT_ID` |
| `IOS_CLIENT_ID` | `YOUR_GOOGLE_IOS_CLIENT_ID` |

影响范围仅限这个**开发用**插件的 Google 登录：要用它请填入你自己的 Google OAuth 客户端；
桌面端正式构建与已安装的 app 不受此影响（它们用的是上游原始值）。
原始值仍可在上游仓库 `packages/plugin-dev/google-calendar-provider/src/plugin.ts` 中找到。

> 注：上面的 `custom-changes-vs-upstream-18.21.2.patch` 只包含两项定制功能涉及的 19 个文件，
> 不包含这个占位符替换（否则补丁里的“删除行”仍会带上上游原始值，触发 push protection）。
