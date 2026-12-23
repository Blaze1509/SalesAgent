export const messageStatuses = ['submitting', 'pending', 'sent', 'delivered', 'read', 'failed', 'unknown'] as const;
export type MessageStatus = typeof messageStatuses[number];
export type ConnectionStatus = 'offline' | 'starting' | 'qr' | 'authenticating' | 'ready' | 'failed' | 'restricted';
export interface Connection {
  status: ConnectionStatus;
  qr?: string;
  detail?: string;
}
export interface AttachmentInfo {
  name: string;
  mime: string;
  size: number;
}
export interface MessageRecord {
  id: string;
  recipient: string;
  content: string;
  attachment: AttachmentInfo | null;
  submittedAt: string;
  messageId: string | null;
  status: MessageStatus;
  failureReason: string | null;
}
export const maxAttachmentBytes = 16 * 1024 * 1024;
export const maxMessageLength = 4000;
export const attachmentExtensions = '.jpg,.jpeg,.png,.webp,.gif,.mp4,.pdf,.docx,.xlsx,.pptx,.txt,.mp3,.ogg,.wav,.m4a';
