import React, { useState } from 'react';
import TokenImg from '../os/TokenImg';
import type { Message } from '../../types';

/**
 * 送礼卡：自定义图片 + 标题 + 内容。
 *
 * 图片按 blobref 令牌存在 metadata.giftCard.image 里，和私聊其它卡片一样只在本机；
 * 没选图片时这张卡就是纯文字卡片，标题必填、正文可留空。
 * 点图片进全屏预览，卡片本身不做任何网络请求。
 */
export default function GiftCard({ m, isUser }: { m: Message; isUser: boolean }) {
    const gift = m.metadata?.giftCard || {};
    const image = typeof gift.image === 'string' ? gift.image.trim() : '';
    const title = typeof gift.title === 'string' && gift.title.trim() ? gift.title.trim() : '礼物';
    const content = typeof gift.content === 'string' ? gift.content.trim() : '';
    const [previewOpen, setPreviewOpen] = useState(false);

    return (
        <div className={`sully-chat-gift-card flex flex-col gap-1 ${isUser ? 'items-end' : 'items-start'}`}>
            <div className="sully-chat-gift-inner sully-chat-card-face w-60 overflow-hidden rounded-2xl border border-rose-100 bg-white shadow-sm">
                {image ? (
                    <button type="button" onClick={() => setPreviewOpen(true)} className="sully-chat-gift-image block w-full active:opacity-90" aria-label="查看礼物图片">
                        <TokenImg value={image} alt={title} className="block w-full object-cover" style={{ aspectRatio: '4 / 3' }} />
                    </button>
                ) : null}
                <div className="sully-chat-gift-body px-3.5 py-3">
                    <div className="sully-chat-gift-label text-[10px] font-bold tracking-wide text-rose-400">礼物</div>
                    <div className="sully-chat-gift-title mt-0.5 text-sm font-bold text-slate-800">{title}</div>
                    {content
                        ? <p className="sully-chat-gift-content mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-600">{content}</p>
                        : null}
                </div>
            </div>
            {previewOpen && image ? (
                <div className="sully-chat-gift-overlay fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-6 animate-fade-in"
                    onClick={e => { e.stopPropagation(); setPreviewOpen(false); }}>
                    <TokenImg value={image} alt={title} className="max-h-full max-w-full rounded-2xl object-contain shadow-2xl" />
                </div>
            ) : null}
        </div>
    );
}
