export type UserRole = 'admin' | 'operator' | 'viewer';

export type InstanceStatus =
  | 'disconnected'
  | 'connecting'
  | 'qr_ready'
  | 'connected'
  | 'reconnecting'
  | 'error'
  | 'logged_out';

export type InstanceHealthStatus = 'healthy' | 'degraded' | 'offline' | 'pairing';

export type MessageStatus =
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed';

export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'document'
  | 'sticker'
  | 'system';

export interface UserDTO {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface InstanceDTO {
  id: string;
  name: string;
  ownerUserId: string;
  phoneNumber: string | null;
  jid: string | null;
  lid: string | null;
  status: InstanceStatus;
  healthStatus: InstanceHealthStatus;
  qrCodeDataUrl: string | null;
  pairingCode: string | null;
  lastError: string | null;
  reconnectAttempts: number;
  connectedAt: string | null;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContactDTO {
  id: string;
  instanceId: string;
  canonicalJid: string;
  pnJid: string | null;
  lidJid: string | null;
  phoneNumber: string | null;
  name: string | null;
  pushName: string | null;
  isGroup: boolean;
  profilePicUrl: string | null;
  tags: string[];
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationDTO {
  id: string;
  instanceId: string;
  instanceName?: string;
  contactId: string | null;
  remoteJid: string;
  title: string;
  phoneNumber: string | null;
  isGroup: boolean;
  unreadCount: number;
  lastMessageId: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MessageTransitionDTO {
  id: string;
  messageId: string;
  instanceId: string;
  providerMessageId: string | null;
  recipientJid: string;
  fromStatus: MessageStatus | null;
  toStatus: MessageStatus;
  sourceEvent: string;
  evidenceJson: string | null;
  failureReason: string | null;
  occurredAt: string;
}

export interface MessageDTO {
  id: string;
  instanceId: string;
  conversationId: string;
  providerMessageId: string | null;
  remoteJid: string;
  recipientJid: string;
  fromMe: boolean;
  senderJid: string | null;
  messageType: MessageType;
  body: string | null;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  mediaSize: number | null;
  status: MessageStatus;
  failureReason: string | null;
  timestampMs: number;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogDTO {
  id: string;
  actorUserId: string | null;
  actorEmail: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface SystemLogDTO {
  id: string;
  level: string;
  domain: string;
  instanceId: string | null;
  message: string;
  meta: Record<string, unknown> | null;
  createdAt: string;
}

export interface DashboardMetricsDTO {
  instancesTotal: number;
  instancesConnected: number;
  instancesDisconnected: number;
  instancesReconnecting: number;
  activeConversations: number;
  messagesSent: number;
  messagesDelivered: number;
  messagesRead: number;
  messagesReceived: number;
  messagesFailed: number;
  contactsTotal: number;
  healthyInstances: number;
  degradedInstances: number;
  recentVolume: Array<{
    date: string;
    sent: number;
    received: number;
    failed: number;
  }>;
}

export interface DiagnosticsDTO {
  uptimeSec: number;
  nodeVersion: string;
  memoryRssMb: number;
  memoryHeapUsedMb: number;
  databaseSizeBytes: number;
  sessionsCount: number;
  mediaFilesCount: number;
  activeSocketsCount: number;
  wsClientsCount: number;
  alerts: Array<{
    id: string;
    severity: 'warning' | 'critical';
    instanceId: string | null;
    title: string;
    detail: string;
    createdAt: string;
  }>;
}

export type WSEventPayload =
  | { type: 'ws:ready'; userId: string }
  | { type: 'instance:updated'; instance: InstanceDTO }
  | { type: 'instance:qr'; instanceId: string; qrCodeDataUrl: string }
  | { type: 'message:upsert'; message: MessageDTO; conversation: ConversationDTO }
  | {
      type: 'message:status';
      messageId: string;
      conversationId: string;
      instanceId: string;
      status: MessageStatus;
      failureReason: string | null;
      transition: MessageTransitionDTO;
    }
  | { type: 'conversation:updated'; conversation: ConversationDTO }
  | { type: 'log:entry'; log: SystemLogDTO };
