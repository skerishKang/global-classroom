import { ConversationItem } from '../types';
import { localDateStamp, localTimeStamp } from './localDate';

/**
 * Downloads a text transcript of the conversation locally.
 */
export const downloadTranscriptLocally = (history: ConversationItem[]) => {
    const now = new Date();
    const today = localDateStamp(now);
    let contentString = `Global Classroom - Translation Notes\nDate: ${today}\n\n`;

    history.forEach(item => {
        contentString += `[${new Date(item.timestamp).toLocaleTimeString()}]\n`;
        contentString += `Original: ${item.original}\n`;
        contentString += `Translated: ${item.translated}\n`;
        contentString += `----------------------------------------\n`;
    });

    const blob = new Blob([contentString], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `GlobalClassroom_Transcript_${localTimeStamp(now)}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    return { success: true, local: true };
};

/**
 * Downloads a JSON backup of the conversation locally.
 */
export const downloadBackupLocally = (history: ConversationItem[]) => {
    const now = new Date();
    const backupData = {
        date: now.toISOString(),
        app: "Global Classroom",
        history: history.map(({ audioBase64, ...rest }) => rest)
    };

    const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `GlobalClassroom_Backup_${localTimeStamp(now)}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    return { success: true, local: true };
};
