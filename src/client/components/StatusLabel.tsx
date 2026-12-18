import { AlertCircle, Check, CheckCheck, Clock, Loader2 } from 'lucide-react';
import type { InstanceHealthStatus, InstanceStatus, MessageStatus } from '../../shared/types.ts';

export function InstanceStatusText({ status }: { status: InstanceStatus }) {
  const map: Record<InstanceStatus, { label: string; color: string; dotColor?: string; pulse?: boolean }> = {
    connected: { label: 'Conectada', color: 'text-emerald-700 dark:text-emerald-400', dotColor: 'bg-emerald-500' },
    qr_ready: { label: 'Aguardando QR Code', color: 'text-amber-700 dark:text-amber-400', dotColor: 'bg-amber-500' },
    connecting: { label: 'Conectando', color: 'text-amber-700 dark:text-amber-400', dotColor: 'bg-amber-500', pulse: true },
    reconnecting: { label: 'Reconectando', color: 'text-amber-700 dark:text-amber-400', dotColor: 'bg-amber-500', pulse: true },
    disconnected: { label: 'Desconectada', color: 'text-slate-600 dark:text-slate-400', dotColor: 'bg-slate-400' },
    logged_out: { label: 'Sessão encerrada', color: 'text-red-700 dark:text-red-400', dotColor: 'bg-red-500' },
    error: { label: 'Falha de conexão', color: 'text-red-700 dark:text-red-400', dotColor: 'bg-red-500' },
  };
  const cfg = map[status];
  return (
    <span className={`inline-flex items-center gap-2 text-xs font-medium whitespace-nowrap ${cfg.color}`}>
      {cfg.dotColor && (
        <span className={`w-2 h-2 rounded-full ${cfg.dotColor} ${cfg.pulse ? 'animate-pulse' : ''}`} aria-hidden="true" />
      )}
      <span>{cfg.label}</span>
    </span>
  );
}

export function HealthStatusText({ health }: { health: InstanceHealthStatus }) {
  const map: Record<InstanceHealthStatus, { label: string; color: string }> = {
    healthy: { label: 'Saudável', color: 'text-emerald-700 dark:text-emerald-400' },
    pairing: { label: 'Pareamento', color: 'text-amber-700 dark:text-amber-400' },
    degraded: { label: 'Degradada', color: 'text-amber-700 dark:text-amber-400' },
    offline: { label: 'Inativa', color: 'text-slate-500 dark:text-slate-400' },
  };
  const cfg = map[health];
  return <span className={`text-xs font-medium whitespace-nowrap ${cfg.color}`}>{cfg.label}</span>;
}

export function MessageStatusTick({
  status,
  fromMe,
  showLabel = false,
}: {
  status: MessageStatus;
  fromMe: boolean;
  showLabel?: boolean;
}) {
  if (!fromMe && !showLabel) {
    return null;
  }

  const labelMap: Record<MessageStatus, string> = {
    queued: 'Na fila',
    sending: 'Enviando',
    sent: 'Enviada ao servidor',
    delivered: 'Entregue ao dispositivo',
    read: 'Lida pelo destinatário',
    failed: 'Falha no envio',
  };

  let icon = <Clock className="w-3.5 h-3.5 text-slate-400" />;
  if (status === 'sending') {
    icon = <Loader2 className="w-3.5 h-3.5 text-slate-400 animate-spin" />;
  } else if (status === 'sent') {
    icon = <Check className="w-3.5 h-3.5 text-slate-400" />;
  } else if (status === 'delivered') {
    icon = <CheckCheck className="w-3.5 h-3.5 text-slate-400 dark:text-slate-300" />;
  } else if (status === 'read') {
    icon = <CheckCheck className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400" />;
  } else if (status === 'failed') {
    icon = <AlertCircle className="w-3.5 h-3.5 text-red-500" />;
  }

  return (
    <span className="inline-flex items-center gap-1" title={labelMap[status]}>
      {icon}
      {showLabel && <span className="text-xs text-slate-600 dark:text-slate-300">{labelMap[status]}</span>}
    </span>
  );
}
