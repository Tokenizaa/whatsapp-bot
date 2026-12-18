import { useState, type FormEvent } from 'react';
import { QrCode, PlugZap, Power, LogOut, Trash2, ScrollText, Plus, X } from 'lucide-react';
import type { InstanceDTO, SystemLogDTO, UserDTO } from '../../shared/types.ts';
import { api } from '../api.ts';
import { HealthStatusText, InstanceStatusText } from '../components/StatusLabel.tsx';

interface InstancesViewProps {
  instances: InstanceDTO[];
  currentUser: UserDTO;
  onRefresh: () => Promise<void>;
}

export function InstancesView({ instances, currentUser, onRefresh }: InstancesViewProps) {
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [qrInstanceId, setQrInstanceId] = useState<string | null>(null);
  const [logsInstanceId, setLogsInstanceId] = useState<string | null>(null);
  const [instanceLogs, setInstanceLogs] = useState<SystemLogDTO[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const canOperate = currentUser.role !== 'viewer';
  const qrInstance = instances.find((i) => i.id === qrInstanceId) ?? null;

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.request<{ instance: InstanceDTO }>('/api/instances', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim() }),
      });
      setNewName('');
      await onRefresh();
      setQrInstanceId(res.instance.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar instância.');
    } finally {
      setCreating(false);
    }
  };

  const handleConnect = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.request(`/api/instances/${id}/connect`, { method: 'POST' });
      setQrInstanceId(id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao conectar instância.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (id: string, logoutDevice: boolean) => {
    setBusyId(id);
    setError(null);
    try {
      await api.request(`/api/instances/${id}/disconnect`, {
        method: 'POST',
        body: JSON.stringify({ logoutDevice }),
      });
      if (qrInstanceId === id) {
        setQrInstanceId(null);
      }
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao desconectar instância.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (inst: InstanceDTO) => {
    setBusyId(inst.id);
    setError(null);
    try {
      await api.request(`/api/instances/${inst.id}`, { method: 'DELETE' });
      if (qrInstanceId === inst.id) setQrInstanceId(null);
      if (logsInstanceId === inst.id) setLogsInstanceId(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao excluir instância.');
    } finally {
      setBusyId(null);
    }
  };

  const openLogs = async (id: string) => {
    setLogsInstanceId(id);
    setLoadingLogs(true);
    try {
      const res = await api.request<{ logs: SystemLogDTO[] }>(`/api/operations/logs?instanceId=${encodeURIComponent(id)}`);
      setInstanceLogs(res.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao consultar logs.');
    } finally {
      setLoadingLogs(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Create Instance Bar */}
      {canOperate && (
        <form
          onSubmit={handleCreate}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Nome da nova instância WhatsApp (ex.: Atendimento Comercial)"
            minLength={2}
            maxLength={60}
            required
            className="flex-1 px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-600/30 focus:border-emerald-600"
          />
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{creating ? 'Criando...' : 'Nova instância'}</span>
          </button>
        </form>
      )}

      {error && (
        <div role="alert" className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {/* QR Pairing Panel */}
      {qrInstance && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Pareamento WhatsApp · {qrInstance.name}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Abra o WhatsApp no aparelho, toque em Dispositivos conectados e escaneie o QR Code abaixo.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setQrInstanceId(null)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Fechar painel QR"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="mt-5 flex flex-col sm:flex-row items-center gap-6">
            <div className="w-60 h-60 rounded-lg border border-slate-200 dark:border-slate-700 bg-white flex items-center justify-center p-3 shrink-0">
              {qrInstance.qrCodeDataUrl ? (
                <img
                  src={qrInstance.qrCodeDataUrl}
                  alt={`QR Code da instância ${qrInstance.name}`}
                  className="w-full h-full object-contain"
                />
              ) : qrInstance.status === 'connected' ? (
                <div className="text-center text-emerald-700 text-xs font-medium px-4">
                  Dispositivo autenticado e conectado ({qrInstance.phoneNumber || qrInstance.jid}).
                </div>
              ) : (
                <div className="text-center text-slate-500 text-xs px-4">
                  {qrInstance.status === 'connecting'
                    ? 'Iniciando handshake Baileys e gerando QR Code...'
                    : 'Clique em "Conectar" para gerar um novo QR Code.'}
                </div>
              )}
            </div>

            <div className="space-y-3 text-xs text-slate-600 dark:text-slate-400">
              <div>
                Estado atual: <InstanceStatusText status={qrInstance.status} />
              </div>
              {qrInstance.jid && (
                <div className="font-mono">JID: {qrInstance.jid}</div>
              )}
              {qrInstance.lid && (
                <div className="font-mono">LID: {qrInstance.lid}</div>
              )}
              {qrInstance.lastError && (
                <div className="text-red-600 dark:text-red-400">{qrInstance.lastError}</div>
              )}
              {canOperate && qrInstance.status !== 'connected' && (
                <button
                  type="button"
                  onClick={() => handleConnect(qrInstance.id)}
                  disabled={busyId === qrInstance.id}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer"
                >
                  {busyId === qrInstance.id ? 'Conectando...' : 'Gerar novo QR / Conectar'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Instances Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
        {instances.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm text-slate-600 dark:text-slate-400">Nenhuma instância criada neste workspace.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-5 font-medium">Nome</th>
                  <th className="py-3 px-4 font-medium">Identidade WhatsApp</th>
                  <th className="py-3 px-4 font-medium">Estado</th>
                  <th className="py-3 px-4 font-medium">Saúde</th>
                  <th className="py-3 px-4 font-medium text-right">Reconexões</th>
                  <th className="py-3 px-5 font-medium text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
                {instances.map((inst) => (
                  <tr key={inst.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="py-3.5 px-5">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{inst.name}</div>
                      {inst.lastError && (
                        <div className="text-xs text-red-600 dark:text-red-400 mt-0.5 max-w-xs truncate" title={inst.lastError}>
                          {inst.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600 dark:text-slate-400">
                      <div>{inst.phoneNumber || '—'}</div>
                      {inst.jid && <div className="text-[11px] text-slate-400 truncate max-w-[190px]">{inst.jid}</div>}
                    </td>
                    <td className="py-3.5 px-4">
                      <InstanceStatusText status={inst.status} />
                    </td>
                    <td className="py-3.5 px-4">
                      <HealthStatusText health={inst.healthStatus} />
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                      {inst.reconnectAttempts}
                    </td>
                    <td className="py-3.5 px-5">
                      <div className="flex items-center justify-end gap-1.5">
                        {canOperate && inst.status !== 'connected' && (
                          <button
                            type="button"
                            onClick={() => handleConnect(inst.id)}
                            disabled={busyId === inst.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 whitespace-nowrap cursor-pointer"
                            title="Conectar e exibir QR Code"
                          >
                            {inst.status === 'qr_ready' ? <QrCode className="w-3.5 h-3.5" /> : <PlugZap className="w-3.5 h-3.5" />}
                            <span>{inst.status === 'qr_ready' ? 'Ver QR' : 'Conectar'}</span>
                          </button>
                        )}
                        {canOperate && (inst.status === 'connected' || inst.status === 'reconnecting' || inst.status === 'qr_ready' || inst.status === 'connecting') && (
                          <button
                            type="button"
                            onClick={() => handleDisconnect(inst.id, false)}
                            disabled={busyId === inst.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 whitespace-nowrap cursor-pointer"
                            title="Desconectar mantendo credenciais"
                          >
                            <Power className="w-3.5 h-3.5" />
                            <span>Desconectar</span>
                          </button>
                        )}
                        {canOperate && inst.status === 'connected' && (
                          <button
                            type="button"
                            onClick={() => handleDisconnect(inst.id, true)}
                            disabled={busyId === inst.id}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-amber-50 dark:hover:bg-amber-950/40 text-amber-700 dark:text-amber-400 whitespace-nowrap cursor-pointer"
                            title="Desvincular aparelho e limpar sessão"
                          >
                            <LogOut className="w-3.5 h-3.5" />
                            <span>Logout</span>
                          </button>
                        )}
                        {canOperate && (
                          <button
                            type="button"
                            onClick={() => openLogs(inst.id)}
                            className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
                            title="Consultar logs da instância"
                            aria-label="Consultar logs da instância"
                          >
                            <ScrollText className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canOperate && (
                          <button
                            type="button"
                            onClick={() => handleDelete(inst)}
                            disabled={busyId === inst.id}
                            className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-600 dark:text-red-400 cursor-pointer"
                            title="Excluir instância"
                            aria-label="Excluir instância"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Instance Logs Drawer/Panel */}
      {logsInstanceId && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Logs da instância · {instances.find((i) => i.id === logsInstanceId)?.name}
            </h3>
            <button
              type="button"
              onClick={() => setLogsInstanceId(null)}
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 font-mono text-xs">
            {loadingLogs ? (
              <div className="p-5 text-slate-500">Carregando logs...</div>
            ) : instanceLogs.length === 0 ? (
              <div className="p-5 text-slate-500">Nenhum evento registrado para esta instância.</div>
            ) : (
              instanceLogs.map((l) => (
                <div key={l.id} className="px-5 py-2.5 flex items-start gap-3">
                  <span className="text-slate-400 tabular-nums shrink-0">{l.createdAt.slice(11, 19)}</span>
                  <span className={`uppercase font-semibold shrink-0 ${l.level === 'error' ? 'text-red-500' : l.level === 'warn' ? 'text-amber-500' : 'text-emerald-600 dark:text-emerald-400'}`}>
                    {l.level}
                  </span>
                  <span className="text-slate-700 dark:text-slate-300">{l.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
