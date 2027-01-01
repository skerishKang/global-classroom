/**
 * #194 — a guest who asks to sign in from the live-sharing window should land
 * back with the room number already typed. Kept in this tab only, read once.
 */
export const PENDING_ROOM_KEY = 'gc_live_pending_room';

export function rememberPendingRoom(roomId: string): void {
    try {
        if (!/^[0-9]{6}$/.test(roomId)) return;
        sessionStorage.setItem(PENDING_ROOM_KEY, roomId);
    } catch {
        // Storage may be unavailable; the sign-in itself still works.
    }
}

export function takePendingRoom(): string | null {
    try {
        const value = sessionStorage.getItem(PENDING_ROOM_KEY);
        if (value === null) return null;
        sessionStorage.removeItem(PENDING_ROOM_KEY);
        return /^[0-9]{6}$/.test(value) ? value : null;
    } catch {
        return null;
    }
}
