import React from 'react';
import { useOS } from '../context/OSContext';
import ApiCallLogModal from '../components/settings/ApiCallLogModal';

/**
 * 「调用记录」独立 App。
 *
 * 内容与原先「设置 → API 配置 → API 调用记录」页签完全相同：直接复用
 * ApiCallLogModal 的 embedded 形态，数据、分页、清空、本次发送统计都不另写一份。
 */
const ApiCallLogApp: React.FC = () => {
    const { closeApp } = useOS();

    return (
        <div className="h-full w-full bg-slate-50 flex flex-col font-light">
            <div
                className="bg-white/70 backdrop-blur-md border-b border-white/40 shrink-0 sticky top-0 z-10"
                style={{ paddingTop: 'var(--chrome-top)' }}
            >
                <div className="flex items-center px-4 py-3">
                    <div className="flex items-center gap-2 w-full">
                        <button
                            onClick={closeApp}
                            className="p-2 -ml-2 rounded-full hover:bg-black/5 active:scale-90 transition-transform"
                            aria-label="返回"
                        >
                            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className="w-6 h-6 text-slate-600">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
                            </svg>
                        </button>
                        <h1 className="text-xl font-medium text-slate-700 tracking-wide">调用记录</h1>
                    </div>
                </div>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-4">
                <ApiCallLogModal embedded isOpen onClose={closeApp} />
            </div>
        </div>
    );
};

export default ApiCallLogApp;
