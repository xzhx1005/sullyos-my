# 启动时的版本来源提醒

> 自用版已停用：`hooks/useDeploymentNotice.ts` 现在直接返回「不拦截」，开机不再弹来源提醒，也不再挡住开机流程与其它启动提示。下面是原设计，留作参考。

`PhoneShell` 在开机动画与数据加载完成后、锁屏与其他启动提示之前展示一次来源提醒。检查未完成或公告未确认时，其他启动提示与空闲预加载等待；浏览器与 Android 返回不能确认公告。确认后继续原有流程，不改变锁屏状态。

## 来源判断

`utils/deploymentSource.ts` 将来源分成 `official`、`unofficial`、`unknown`，不请求网络，不上传地址、签名或用户数据。

- 网页官方域名精确匹配：`qegj567-cloud.github.io`、`sully-os-nu.vercel.app`、`friedsully.com`。不放行整个平台或任意子域名。
- 其他公开域名展示「当前使用的糯米机版本是非官方／二改版本」。
- `localhost`、`.localhost`、`.local`、无点主机名、IP 地址、文件或无法解析的地址展示「无法确认当前使用的糯米机是否为官方版本」。
- 安卓安装包已下线：非 iOS 的原生壳一律判为无法确认，不使用 WebView 的 `localhost` 或分支名判断。
- 原生 iOS 读取 App 内的本地插件 `AppIdentity.getInfo`（`ios/App/App/AppIdentityPlugin.swift`，由 `MainViewController` 注册），核对包名 `com.friedsully.os` 与实际签名的团队编号。团队编号取自钥匙串默认访问组的前缀：默认访问组来自签名里的 `application-identifier` 权限，格式是「团队编号.包名」，重新签名后跟着变；Info.plist 里的值是构建时写死的，不能用来认签名。包名不对或团队编号不在登记名单里为非官方；模拟器、未签名、读取失败、团队编号格式不对或超过 3 秒未返回为无法确认。
- iOS 官方团队编号名单（`OFFICIAL_IOS_TEAM_IDS`）目前为空，登记之前所有 iOS 包都判为非官方：照常展示来源提醒，不上报使用统计，不能使用官方中转。

每次启动只识别一次（`getDeploymentSource()`），来源提醒和[使用统计](./analytics.md#只有官方安装包上报)共用这一次结果，原生身份不重复读取。使用统计只在原生安装包被判为官方时上报。

官方 APK 的身份依据已随安卓构建一并移除，识别名单现在只有 iOS 的包名与团队编号。

## 确认与显示

公告实际挂载时才开始 10 秒倒计时，使用单调时钟，不受修改设备日期影响。按钮禁用与点击处理各自检查时限；没有关闭按钮，背景、Escape 与返回都不标记已读。文案中的版本来源、全部聊天记录、API 密钥及恶意代码风险以红色加粗突出；未知来源的免责句仅指非官方版本，避免把未核实的安装包直接定性为二改。

只有点击可用的「确定」才写入 `sullyos_deployment_notice_v1_accepted=1`。它是当前浏览器／站点的记录，不加入个人备份；未确认就退出，下次重新展示并倒计时。清除站点数据、换浏览器或换站点后重新提示。存储不可写时仍允许继续，只在当前页面会话记住确认。

测试：`pnpm vitest run utils/deploymentSource.test.ts utils/deploymentNoticeUI.test.ts`。
