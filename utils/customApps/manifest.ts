// manifest.json 的校验。规则见 docs/custom-apps.md「App 包」。
import { CUSTOM_APP_API_VERSION } from './limits';
import { CUSTOM_APP_PERMISSIONS, type CustomAppManifest, type CustomAppModelPurpose, type CustomAppPermission, type CustomAppWritePurpose, type CustomAppWriteTarget } from './types';

export type ManifestValidation = { ok: true; manifest: CustomAppManifest } | { ok: false; error: string };

const ID_PATTERN = /^[a-z0-9][a-z0-9.-]{2,63}$/;
const PURPOSE_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const MAX_MODEL_PURPOSES = 10;
// 安装页和授权胶囊原样显示这些文字：换行、控制字符和改变文字方向的字符都能伪造版面。
const LAYOUT_BREAKING_CHARS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

class ManifestError extends Error {}

/** 按字符数（不是 UTF-16 码元）量长度，中文和表情各算一个字。 */
const charCount = (text: string) => [...text].length;

/** 报错里引用包作者写的值时截短并转义，免得把奇怪的字符原样显示出来。 */
const quote = (value: unknown) => (typeof value === 'string' ? JSON.stringify(charCount(value) > 40 ? `${[...value].slice(0, 40).join('')}…` : value) : '非文字的一项');

function readText(value: unknown, label: string, min: number, max: number, singleLine: boolean): string {
  if (typeof value !== 'string') throw new ManifestError(`${label}要写成文字`);
  const text = value.trim();
  const length = charCount(text);
  if (length < min || length > max) throw new ManifestError(min > 0 ? `${label}要填 ${min}–${max} 个字` : `${label}最多 ${max} 个字`);
  if (singleLine && LAYOUT_BREAKING_CHARS.test(text)) throw new ManifestError(`${label}里不能有换行或控制字符`);
  return text;
}

function readPermissions(value: unknown): CustomAppPermission[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ManifestError('权限（permissions）要写成列表');
  const permissions = new Set<CustomAppPermission>();
  for (const item of value) {
    if (!(CUSTOM_APP_PERMISSIONS as readonly unknown[]).includes(item)) throw new ManifestError(`权限（permissions）里有不认识的一项：${quote(item)}`);
    permissions.add(item as CustomAppPermission);
  }
  return [...permissions];
}

function readRequiredPermissions(value: unknown, permissions: CustomAppPermission[]): CustomAppPermission[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ManifestError('必需的权限（requiredPermissions）要写成列表');
  const required = new Set<CustomAppPermission>();
  for (const item of value) {
    if (!(permissions as unknown[]).includes(item)) throw new ManifestError(`必需的权限（requiredPermissions）里的每一项都要先写进 permissions：${quote(item)}`);
    // 调模型、语音、音频和写入都要用户当场确认或受次数限制，不能在启动时一次给掉
    if (item === 'model' || item === 'speech' || item === 'audio' || item === 'write') {
      throw new ManifestError(`${item} 不能标成必需的权限`);
    }
    required.add(item as CustomAppPermission);
  }
  // 聊天和记忆是按角色给的，标成必需的意思是「挑角色时连它一起给」，所以得有挑角色这一项
  if ((required.has('chat.read') || required.has('memory.recall')) && !permissions.includes('characters')) {
    throw new ManifestError('把读聊天（chat.read）或召回记忆（memory.recall）标成必需，就要同时申请挑角色（characters）权限');
  }
  return [...required];
}

function readModelPurposes(value: unknown): CustomAppModelPurpose[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ManifestError('调模型的用途（modelPurposes）要写成列表');
  if (value.length > MAX_MODEL_PURPOSES) throw new ManifestError(`调模型的用途（modelPurposes）最多登记 ${MAX_MODEL_PURPOSES} 条`);
  const seenIds = new Set<string>();
  return value.map((item: unknown, index): CustomAppModelPurpose => {
    const at = `第 ${index + 1} 条调模型的用途`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new ManifestError(`${at}要写成 { id, label, trigger } 的形式`);
    const { id, label, trigger, kind } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !PURPOSE_ID_PATTERN.test(id)) throw new ManifestError(`${at}的 id 只能用 1–32 位小写字母、数字和横线`);
    if (seenIds.has(id)) throw new ManifestError(`调模型的用途 id「${id}」重复了`);
    seenIds.add(id);
    if (trigger !== 'user' && trigger !== 'auto') throw new ManifestError(`${at}的 trigger 只能填 user 或 auto`);
    if (kind !== undefined && kind !== 'chat' && kind !== 'speech') throw new ManifestError(`${at}的 kind 只能填 chat 或 speech`);
    return { id, label: readText(label, `${at}的说明（label）`, 1, 40, true), trigger, ...(kind === 'speech' ? { kind: 'speech' as const } : {}) };
  });
}

function readWritePurposes(value: unknown): CustomAppWritePurpose[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ManifestError('写入的用途（writePurposes）要写成列表');
  if (value.length > MAX_MODEL_PURPOSES) throw new ManifestError(`写入的用途（writePurposes）最多登记 ${MAX_MODEL_PURPOSES} 条`);
  const seenIds = new Set<string>();
  return value.map((item: unknown, index): CustomAppWritePurpose => {
    const at = `第 ${index + 1} 条写入用途`;
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new ManifestError(`${at}要写成 { id, label, target, trigger } 的形式`);
    const { id, label, target, trigger, as, openButton } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !PURPOSE_ID_PATTERN.test(id)) throw new ManifestError(`${at}的 id 只能用 1–32 位小写字母、数字和横线`);
    if (seenIds.has(id)) throw new ManifestError(`写入用途 id「${id}」重复了`);
    seenIds.add(id);
    if (trigger !== 'user' && trigger !== 'auto') throw new ManifestError(`${at}的 trigger 只能填 user 或 auto`);
    if (target !== 'memory.daily' && target !== 'chat.html') throw new ManifestError(`${at}的 target 只能填 memory.daily 或 chat.html`);
    const text = readText(label, `${at}的说明（label）`, 1, 40, true);
    if (target === 'chat.html') {
      if (as !== 'user' && as !== 'character') throw new ManifestError(`${at}写进私聊时 as 只能填 user 或 character`);
      if (openButton !== undefined && typeof openButton !== 'boolean') throw new ManifestError(`${at}的 openButton 只能填 true 或 false`);
      return { id, label: text, target: target as CustomAppWriteTarget, as, trigger, ...(openButton === true ? { openButton: true as const } : {}) };
    }
    if (as !== undefined) throw new ManifestError(`${at}写日度记忆时不能填 as`);
    if (openButton !== undefined) throw new ManifestError(`${at}只有 chat.html 能填 openButton`);
    return { id, label: text, target: 'memory.daily', trigger };
  });
}

function buildManifest(raw: unknown): CustomAppManifest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new ManifestError('manifest.json 的内容要是一个对象');
  const source = raw as Record<string, unknown>;
  if (typeof source.id !== 'string' || !ID_PATTERN.test(source.id)) {
    throw new ManifestError('包的标识（id）只能用 3–64 位小写字母、数字、点和横线，并以字母或数字开头');
  }
  const name = readText(source.name, '名字（name）', 1, 30, true);
  const version = readText(source.version, '版本（version）', 1, 20, true);
  const author = readText(source.author, '作者（author）', 1, 40, true);
  const description = source.description === undefined ? '' : readText(source.description, '简介（description）', 0, 300, false);
  const { api } = source;
  if (typeof api !== 'number' || !Number.isInteger(api) || api < 1) throw new ManifestError('接口版本（api）要填不小于 1 的整数');
  if (api > CUSTOM_APP_API_VERSION) throw new ManifestError('这个 App 需要更新版本的应用才能安装');
  const permissions = readPermissions(source.permissions);
  const requiredPermissions = readRequiredPermissions(source.requiredPermissions, permissions);
  const modelPurposes = readModelPurposes(source.modelPurposes);
  const writePurposes = readWritePurposes(source.writePurposes);
  const usesApi2 = permissions.some((item) => item === 'speech' || item === 'audio' || item === 'write')
    || modelPurposes.some((item) => item.kind === 'speech')
    || writePurposes.length > 0;
  if (api < 2 && usesApi2) throw new ManifestError('用到的接口需要把接口版本（api）填成 2');
  const chatPurposes = modelPurposes.filter((item) => item.kind !== 'speech');
  const speechPurposes = modelPurposes.filter((item) => item.kind === 'speech');
  const wantsModel = permissions.includes('model');
  const wantsSpeech = permissions.includes('speech');
  const wantsWrite = permissions.includes('write');
  if (wantsModel && chatPurposes.length === 0) throw new ManifestError('申请了调模型（model）权限，就要在 modelPurposes 里登记至少一条用途');
  if (!wantsModel && chatPurposes.length > 0) throw new ManifestError('登记了调模型的用途，却没有申请调模型（model）权限');
  if (wantsSpeech && speechPurposes.length === 0) throw new ManifestError('申请了语音合成（speech）权限，就要在 modelPurposes 里登记至少一条 kind 为 speech 的用途');
  if (!wantsSpeech && speechPurposes.length > 0) throw new ManifestError('登记了语音合成的用途，却没有申请语音合成（speech）权限');
  if (wantsWrite && writePurposes.length === 0) throw new ManifestError('申请了写入（write）权限，就要在 writePurposes 里登记至少一条用途');
  if (!wantsWrite && writePurposes.length > 0) throw new ManifestError('登记了写入用途，却没有申请写入（write）权限');
  return {
    id: source.id, name, version, author, description, api, permissions, requiredPermissions, modelPurposes,
    ...(writePurposes.length > 0 ? { writePurposes } : {}),
  };
}

/** 校验 manifest.json 解析出的值，返回只含契约字段的干净对象；未知字段丢掉。 */
export function validateManifest(raw: unknown): ManifestValidation {
  try {
    return { ok: true, manifest: buildManifest(raw) };
  } catch (error) {
    if (error instanceof ManifestError) return { ok: false, error: error.message };
    throw error;
  }
}
