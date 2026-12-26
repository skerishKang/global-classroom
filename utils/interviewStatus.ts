import { ConnectionStatus } from '../types';

export function interviewState(status: ConnectionStatus, isMicOn: boolean) {
    if (status === ConnectionStatus.ERROR) return 'error';
    if (status === ConnectionStatus.CONNECTING) return 'connecting';
    if (status === ConnectionStatus.CONNECTED && isMicOn) return 'listening';
    return 'ready';
}
