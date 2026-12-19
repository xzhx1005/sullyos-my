# 照相馆

选一个角色、写下想拍的照片，由主对话 API 写成一段画面描述（参考词），再交给聊天生图同一套接口出图。图直接存进该角色的相册，和聊天里存的图完全同一种记录。

入口：桌面「照相馆」。实现见 [`apps/PhotoStudioApp.tsx`](../apps/PhotoStudioApp.tsx)、[`utils/photoStudio.ts`](../utils/photoStudio.ts)。

## 一次生成经过哪几步

1. **拼人设**：角色的姓名、简介（`description`）、核心设定（`systemPrompt`）、所在世界（`worldview`）各截一段；勾了「画面里有我」再附上当前用户的资料（`resolveCharacterUser` 合并后的名字与简介，含角色专属的用户资料）。
2. **写参考词**：主对话 API 发一次 `stream:false` 的轻请求，返回一段画面描述。不装世界书、不召回记忆——这是取景，不是剧情生成。
3. **出图**：`generateChatImage`，画风提示词用「设置 → API 配置 → 生图」里的生图提示词；有参考图走 `/images/edits`，没有退 `/images/generations`。
4. **落库**：`persistGeneratedImage` 按内容哈希进 `blob_assets`，再 `DB.saveGalleryImage` 写一条 `charId = 所选角色` 的相册记录。

## 边界

- **不建自己的相册**：App 右上角「相册」直接打开相册 App 并直达当前角色的相册（`appShortcutLaunch` 带 `characterId`）。这些图就是普通相册图，收藏、图片池回收、优化资源存储、备份和媒体包全都自动适用。
- **不写回聊天、不进记忆、不触发主动消息**。
- **参考图规则沿用聊天生图**：只认角色人设里上传的那张 `imageGenReference`；用户的参考图来自档案里的 `imageGenReference`，没有就不带。两张都在时按 `image[]` 一起发。
- **参考词失败就直接报错**，不拿用户原文硬画——那等于白扣一次生图。
- **失败不自动重试**：生图超时、上游报错都只显示原因，由用户点「再试一次」。
- **生成中可以取消**，离开 App 也会中止请求，避免后台继续扣费。
- 需求原文上限 500 字，参考词上限 600 字；两者都不进日志。

## 生图没配好时

页面顶部提示「生图接口还没接入」或「对话 API 还没配好」，按钮变「去配置」，跳设置里的 API 配置面板。点了按钮再校验一次，配置不全不会发请求。

## 改动时要一起看

- 生图接口、参考图规则、超时与错误文案都在 [`chatImageGen.ts`](../utils/chatImageGen.ts)，改那边等于同时改聊天生图和照相馆。
- 相册里的图由相册 App 展示，删除、收藏、点评都在相册 App 里；照相馆不重复一套删除入口。
