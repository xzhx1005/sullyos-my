import type { DecorationPreset } from '../../utils/chatDecoration';
import css from './cake-rabbit.css?raw';

// 原稿输入栏：底色 #FFFFFF，发送键 #FFD8E6，文字与图标 #48343B。语音条沿用同一组配色。
const voice = {
    voiceBarBg: '#fff4f8',
    voiceBarActiveBg: '#ffd8e6',
    voiceBarBtnColor: '#ffd8e6',
    voiceBarWaveColor: '#48343b',
    voiceBarTextColor: '#48343b',
};

const cakeRabbit: DecorationPreset = {
    format: 'sullyos-chat-decoration',
    version: 1,
    name: '草莓蛋糕兔',
    parts: {
        layout: {
            chatAvatarMode: 'grouped', chatAvatarShape: 'rounded', chatAvatarSize: 'medium',
            chatAvatarVisibility: 'both', chatAvatarPlacement: 'beside', chatAvatarAlign: 'top',
            chatAvatarOffsetY: 0, chatSnapToEdge: false, chatBubbleIndent: 0,
            chatBubbleFontSize: 0, chatBubbleLineHeight: 0,
            chatBubbleStyle: 'flat', chatMessageSpacing: 'default',
            chatShowTimestamp: 'always', chatTimestampPosition: 'below',
            chatHeaderStyle: 'default', chatChromeStyle: 'soft', chatHeaderAlign: 'left',
            chatHeaderDensity: 'default', chatHideHeaderBuffs: false, chatStatusStyle: 'dot',
            chatInputStyle: 'rounded', chatSendButtonStyle: 'circle', chatModuleAlign: 'center',
        },
        bubbles: {
            id: 'cake-rabbit', name: '草莓蛋糕兔', type: 'custom',
            ai: { ...voice, textColor: '#48343b', backgroundColor: '#ffffff', borderRadius: 0, opacity: 1, tailMode: 'none' },
            user: { ...voice, textColor: '#48343b', backgroundColor: '#ffd8e6', borderRadius: 0, opacity: 1, tailMode: 'none' },
        },
        background: { image: null, style: 'plain' },
        psyche: { styleId: 'minimal' },
        css,
    },
};

export default cakeRabbit;
