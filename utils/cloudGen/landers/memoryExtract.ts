/**
 * 记忆提取的代跑落地（MVP）。
 *
 * 落地函数里不能等向量请求，所以只把模型正文存进「待处理」（cloudGen/pending，按角色一份）；
 * 解析、向量化、写库、推水位、自动归档在 extractionCloud.settlePendingExtraction 里做，
 * 下一次提取开始前先处理它。没处理成的留着下次再试，模型的钱不用再付一次。
 */

import { clearCloudGenPending } from '../pending';
import { markCloudExtractionBackoff, stashExtractionResult } from '../../memoryPalace/extractionCloud';
import type { CloudGenLander } from '../types';

export const lander: CloudGenLander = {
  async land(response, record, info) {
    if (!record) return 'discarded';
    const content = response.choices[0]?.message.content ?? '';
    stashExtractionResult(content, response.choices[0]?.finish_reason ?? undefined, record, info);
    return 'landed';
  },

  async onFailed(record) {
    // 失败后半小时内自动提取直接走本机，别每轮回复都重新交一次。
    clearCloudGenPending('memory-extract', record.charId);
    markCloudExtractionBackoff(record.charId);
  },
};
