/**
 * 小小窝（3D 小屋）已下线，捏人器的隔离预览页不再带小世界的 3D 场景与资源包安装。
 * 这里只保留当时用到的几个符号，避免预览页直接引用已删除的模块。
 */
import React from 'react';

/** 原 Home3DView：小世界预览入口，现在只说明已下线。 */
export default function Home3DView() {
    return <div role="status" style={{ padding: 16, fontSize: 13, opacity: 0.7 }}>3D 小屋已下线，捏人器可继续使用 2D 预览。</div>;
}

/** 原资源包缩略图，直接按普通图片显示。 */
export function PackImage(props: React.ImgHTMLAttributes<HTMLImageElement>) {
    return <img {...props} />;
}

/** 资源包随 3D 小屋一起下线，这里一律视为已安装。 */
export function useResourcePackInstalled(_key: string) {
    return true;
}

export function confirmResourcePack(_key: string, _signal?: AbortSignal) {
    return Promise.resolve(true);
}
