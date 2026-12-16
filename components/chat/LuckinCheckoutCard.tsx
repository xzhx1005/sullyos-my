import React, { useMemo } from 'react';
import { luckinItemEmoji } from '../../utils/luckinEmoji';

/**
 * 瑞幸结账卡 —— 仅作历史消息的只读渲染。
 *
 * 「瑞一杯」点单功能已下线（入口、小程序、MCP 调用均已移除）。聊天里旧的
 * luckin_card kind='checkout' 消息仍要可读，所以这里只把当时存进消息 metadata
 * 的 previewOrder 结果原样展示出来，不再做改量重算、不再下单、不再出支付二维码。
 */

interface Line {
    skuCode: string;
    name: string;
    spec?: string;
    image?: string;
    unitPrice?: number;
    qty: number;
}

const fmtMoney = (v: any): string => {
    if (v == null) return '';
    const n = typeof v === 'string' ? parseFloat(v) : v;
    if (!isFinite(n)) return String(v);
    return `¥${n.toFixed(2)}`;
};

const buildLines = (args: any, preview: any): Line[] => {
    const info = Array.isArray(preview?.productInfoList) ? preview.productInfoList : null;
    if (info && info.length) {
        return info.map((p: any) => ({
            skuCode: p.skuCode,
            name: p.name || '瑞幸商品',
            spec: p.additionDesc || undefined,
            image: p.breviaryPicUrl || p.bigPicUrl || undefined,
            unitPrice: typeof p.estimatePrice === 'number' ? p.estimatePrice : (typeof p.estimatePrice === 'string' ? parseFloat(p.estimatePrice) : undefined),
            qty: typeof p.amount === 'number' ? p.amount : 1,
        }));
    }
    const pl = Array.isArray(args?.productList) ? args.productList : [];
    return pl.map((p: any) => ({
        skuCode: p.skuCode,
        name: p.skuCode || '瑞幸商品',
        qty: typeof p.amount === 'number' ? p.amount : 1,
    }));
};

const LuckinCheckoutCard: React.FC<{
    deptId?: number | string;
    args: any;
    preview: any;
}> = ({ deptId, args, preview }) => {
    const lines = useMemo(() => buildLines(args, preview), [args, preview]);

    const original = preview?.totalInitialPrice;
    const privilege = preview?.privilegeMoney;
    const finalPrice = preview?.discountPrice;
    const localTotal = lines.reduce((s, l) => s + (l.unitPrice || 0) * l.qty, 0);

    return (
        <div className="sully-chat-card-face w-72 rounded-2xl overflow-hidden border border-[#E6DFCF] shadow-sm bg-gradient-to-br from-[#FAF7F0] to-[#F3EFE6]">
            <div className="flex items-center gap-2 px-3 py-2 bg-gradient-to-r from-[#0B1F3A] to-[#1E4D8C]">
                <span className="text-lg">🦌</span>
                <div className="flex-1 min-w-0">
                    <div className="text-[11px] font-bold text-white">瑞幸 · 结账</div>
                    <div className="text-[9px] text-white/70">历史记录（点单功能已下线，仅展示当时内容）</div>
                </div>
            </div>

            <div className="p-3 space-y-2">
                {(() => {
                    const shop = preview?.shopInfo;
                    const shopName = shop?.deptName || (deptId != null ? `门店 ${deptId}` : undefined);
                    if (!shopName) return null;
                    return (
                        <div className="bg-white/80 rounded-lg border border-[#EFE9DC] p-2 flex items-start gap-1.5">
                            <span className="text-[13px] shrink-0">🏪</span>
                            <div className="min-w-0">
                                <div className="text-[12px] font-bold text-[#0B1F3A] truncate">{shopName} <span className="text-[9px] font-normal text-slate-400">到店自提</span></div>
                                {shop?.address && <div className="text-[10px] text-slate-500 line-clamp-2 leading-snug">{shop.address}</div>}
                            </div>
                        </div>
                    );
                })()}

                <div className="bg-white/80 rounded-lg overflow-hidden border border-[#EFE9DC]">
                    {lines.map((l) => (
                        <div key={l.skuCode} className="flex items-center gap-2 p-2 border-b border-[#F4EFE4] last:border-b-0">
                            <div className="w-10 h-10 rounded-md bg-[#FAF7F0] overflow-hidden shrink-0 flex items-center justify-center">
                                {l.image ? <img src={l.image} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" onError={(e: any) => { e.target.style.display = 'none'; }} /> : <span className="text-lg">{luckinItemEmoji(l.name)}</span>}
                            </div>
                            <div className="flex-1 min-w-0">
                                <div className="font-bold text-[12px] text-slate-800 truncate">{l.name}</div>
                                {l.spec && <div className="text-[9px] text-slate-400 truncate">{l.spec}</div>}
                                {l.unitPrice != null && <div className="text-[10px] text-[#16386F]">{fmtMoney(l.unitPrice)}</div>}
                            </div>
                            <div className="text-[12px] font-bold text-[#16386F] shrink-0">×{l.qty}</div>
                        </div>
                    ))}
                </div>

                <div className="space-y-1 text-[12px] text-slate-700">
                    {original != null && <div className="flex justify-between text-[10px] text-slate-400"><span>商品总价（面价）</span><span>{fmtMoney(original)}</span></div>}
                    {privilege != null && Number(privilege) > 0 && <div className="flex justify-between text-emerald-600"><span>已优惠</span><span>-{fmtMoney(privilege)}</span></div>}
                    {Array.isArray(preview?.couponCodeList) && preview.couponCodeList.length > 0 && <div className="flex justify-between text-[11px] text-[#16386F]"><span>已自动用券</span><span>{preview.couponCodeList.length} 张</span></div>}
                    <div className="flex justify-between border-t border-[#EFE9DC] pt-1">
                        <span className="text-slate-500">实付</span>
                        <span className="font-bold text-[15px] text-[#0B1F3A]">{fmtMoney(finalPrice != null ? finalPrice : localTotal)}</span>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default LuckinCheckoutCard;
