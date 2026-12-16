export interface CharacterLaunchIntent {
    charId: string;
    detailTab?: 'identity' | 'memory' | 'impression' | 'plates' | 'stats';
}

let pending: CharacterLaunchIntent | null = null;
const listeners = new Set<() => void>();

export const characterLaunch = {
    request(intent: CharacterLaunchIntent): void {
        pending = intent;
        listeners.forEach(listener => listener());
    },
    peek(): CharacterLaunchIntent | null {
        return pending;
    },
    consume(): CharacterLaunchIntent | null {
        const value = pending;
        pending = null;
        return value;
    },
    subscribe(listener: () => void): () => void {
        listeners.add(listener); return () => { listeners.delete(listener); };
    },
};
